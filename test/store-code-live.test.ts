import { ImageRawDataUpdateResult, OsEventTypeList, StartUpPageCreateResult, type EvenHubEvent } from "@evenrealities/even_hub_sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetPageStorage } from "../src/store/storage";
import { SETTINGS, say, use, world, type WorldOptions } from "./codeworld";

/**
 * The real Code page in the store build: no mocked connection. A fake bridge (storage, glasses) and a fake Claude and
 * GitHub stand in for the Even app and the services; the page, the local server and the engine are real.
 */
afterEach(() => {
  vi.doUnmock("@evenrealities/even_hub_sdk");
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  resetPageStorage();
});

const FILES = { "a.txt": "one\n", "src/b.ts": "two\n" };

async function boot(options: { settings?: object | null; claude?: WorldOptions["claude"] } = {}) {
  vi.resetModules();
  resetPageStorage();
  vi.stubEnv("VITE_STORE", "1");
  vi.stubGlobal("location", { search: "?k=key&intro=0&load=off", protocol: "http:", host: "localhost" });
  // The phone page's prompt box is the way to type an instruction: a form with an input.
  const submit: { fn: ((e: { preventDefault(): void }) => void) | null } = { fn: null };
  const input = { value: "" };
  const elements: Record<string, object> = { ask: { addEventListener: (_t: string, fn: typeof submit.fn) => (submit.fn = fn) }, prompt: input };
  vi.stubGlobal("window", { addEventListener: () => undefined });
  vi.stubGlobal("document", { getElementById: (id: string) => elements[id] ?? null, hidden: false });
  const w = world({ files: FILES, claude: options.claude ?? [] });
  vi.stubGlobal("fetch", w.fetch);

  const storage = new Map<string, string>();
  const settings = options.settings === undefined ? SETTINGS : options.settings;
  if (settings) storage.set("g2hud.settings.code", JSON.stringify(settings));
  const created: { textObject: { containerName: string; content: string }[] }[] = [];
  const upgrades: { containerName: string; content: string }[] = [];
  const shutDown = vi.fn(async () => true);
  let handler: ((e: EvenHubEvent) => void) | null = null;
  const bridge = {
    getLocalStorage: async (k: string) => storage.get(k) ?? "",
    setLocalStorage: async (k: string, v: string) => (storage.set(k, v), true),
    createStartUpPageContainer: async (spec: (typeof created)[number]) => (created.push(spec), StartUpPageCreateResult.success),
    // A rebuild (the tab menu changed) carries the text of every container.
    rebuildPageContainer: async (spec: (typeof created)[number]) => (upgrades.push(...spec.textObject.map((t) => ({ containerName: t.containerName, content: t.content }))), true),
    textContainerUpgrade: async (u: { containerName: string; content: string }) => (upgrades.push(u), true),
    updateImageRawData: async () => ImageRawDataUpdateResult.success,
    audioControl: async () => true,
    onEvenHubEvent: (h: (e: EvenHubEvent) => void) => ((handler = h), () => {}),
    shutDownPageContainer: shutDown,
  };
  vi.doMock("@evenrealities/even_hub_sdk", async (importOriginal) => ({ ...(await importOriginal<typeof import("@evenrealities/even_hub_sdk")>()), waitForEvenAppBridge: async () => bridge }));
  await import("../src/code/main");
  await vi.waitFor(() => expect(created).toHaveLength(1));
  const text = (name: string) => [...upgrades].reverse().find((u) => u.containerName === name)?.content ?? created[0]!.textObject.find((t) => t.containerName === name)?.content ?? "";
  const send = (eventType: OsEventTypeList) => handler!({ sysEvent: { eventType } } as EvenHubEvent);
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const sendPrompt = async (words: string): Promise<void> => {
    input.value = words;
    submit.fn!({ preventDefault: () => undefined });
  };
  return { w, text, send, wait, shutDown, sendPrompt };
}

describe("Code in the store build", () => {
  it("tells a first-time user what to do, and a double tap then opens the exit dialog", async () => {
    const page = await boot({ settings: null });
    await vi.waitFor(() => expect(`${page.text("prompt")} ${page.text("body")}`.replace(/\s+/g, " ")).toContain("Open Code on your phone to finish set-up."));
    // Nothing was requested: there is no key.
    expect(page.w.calls).toHaveLength(0);
    page.send(OsEventTypeList.DOUBLE_CLICK_EVENT);
    expect(page.shutDown).toHaveBeenCalledWith(1);
    page.send(OsEventTypeList.SYSTEM_EXIT_EVENT);
  });

  it("a double tap on a fresh tab at rest opens the system exit dialog (mode 1)", async () => {
    const page = await boot();
    await vi.waitFor(() => expect(page.text("status")).toContain("widgets"));
    page.send(OsEventTypeList.DOUBLE_CLICK_EVENT);
    expect(page.shutDown).toHaveBeenCalledTimes(1);
    expect(page.shutDown).toHaveBeenCalledWith(1);
    page.send(OsEventTypeList.SYSTEM_EXIT_EVENT);
  });

  /** Shows the approval card, scrolls to its last page, waits for the glasses to have shown it, then taps. */
  async function tapAllow(page: Awaited<ReturnType<typeof boot>>) {
    await vi.waitFor(() => expect(page.text("call")).toContain("Delete a.txt"), { timeout: 4000 });
    for (let i = 0; i < 6; i++) {
      page.send(OsEventTypeList.SCROLL_BOTTOM_EVENT);
      await page.wait(60);
    }
    await page.wait(1100);
    page.send(OsEventTypeList.CLICK_EVENT);
  }

  it("shows the approval on the lens, then the result after a tap", async () => {
    const page = await boot({ claude: [use("delete_file", { path: "a.txt" }), say("All gone.")] });
    await vi.waitFor(() => expect(page.text("status")).toContain("widgets"));
    await page.sendPrompt("remove a.txt");
    await tapAllow(page);
    await vi.waitFor(() => expect(page.text("body")).toContain("All gone."), { timeout: 4000 });
    expect(page.w.commits).toHaveLength(1);
    expect(page.w.commits[0]).toMatchObject({ op: "delete", path: "a.txt" });
    expect(page.w.commits[0]!.branch).toMatch(/^hud\/remove-a-txt-[0-9a-f]{6}$/);
    expect(page.shutDown).not.toHaveBeenCalled();
    page.send(OsEventTypeList.SYSTEM_EXIT_EVENT);
  }, 15_000);

  it("a double tap on an approval denies it and does not exit", async () => {
    const page = await boot({ claude: [use("delete_file", { path: "a.txt" }), say("Not deleted.")] });
    await vi.waitFor(() => expect(page.text("status")).toContain("widgets"));
    await page.sendPrompt("remove a.txt");
    await vi.waitFor(() => expect(page.text("call")).toContain("Delete a.txt"), { timeout: 4000 });
    page.send(OsEventTypeList.DOUBLE_CLICK_EVENT);
    await vi.waitFor(() => expect(page.text("body")).toContain("Not deleted."), { timeout: 4000 });
    expect(page.shutDown).not.toHaveBeenCalled();
    expect(page.w.commits).toEqual([]);
    // Claude was told it was denied.
    expect(JSON.stringify(page.w.claudeBodies.at(-1)!.messages.at(-1))).toMatch(/denied/);
    page.send(OsEventTypeList.SYSTEM_EXIT_EVENT);
  });

  it("the sideload build still goes to the server (no engine in the page)", async () => {
    vi.resetModules();
    vi.stubGlobal("location", { search: "?k=key&intro=0&load=off", protocol: "http:", host: "localhost" });
    vi.stubGlobal("window", { addEventListener: () => undefined });
    vi.stubGlobal("document", { getElementById: () => null });
    const names: (string | undefined)[] = [];
    vi.doMock("../src/core/net", () => ({
      MISSING_KEY_MESSAGE: "No pairing key.",
      connectServer: (_m: unknown, _c: unknown, name?: string) => (names.push(name), { send: () => {}, sendBinary: () => {}, isOpen: () => false, close: () => {} }),
    }));
    const created: unknown[] = [];
    const shutDown = vi.fn(async () => true);
    let handler: ((e: EvenHubEvent) => void) | null = null;
    const bridge = {
      createStartUpPageContainer: async (s: unknown) => (created.push(s), StartUpPageCreateResult.success),
      rebuildPageContainer: async () => true,
      textContainerUpgrade: async () => true,
      updateImageRawData: async () => ImageRawDataUpdateResult.success,
      audioControl: async () => true,
      onEvenHubEvent: (h: (e: EvenHubEvent) => void) => ((handler = h), () => {}),
      shutDownPageContainer: shutDown,
    };
    vi.doMock("@evenrealities/even_hub_sdk", async (importOriginal) => ({ ...(await importOriginal<typeof import("@evenrealities/even_hub_sdk")>()), waitForEvenAppBridge: async () => bridge }));
    await import("../src/code/main");
    await vi.waitFor(() => expect(created).toHaveLength(1));
    expect(names).toEqual(["code"]);
    handler!({ sysEvent: { eventType: OsEventTypeList.SYSTEM_EXIT_EVENT } } as EvenHubEvent);
    vi.doUnmock("../src/core/net");
  });
});
