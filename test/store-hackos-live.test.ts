import { ImageRawDataUpdateResult, OsEventTypeList, StartUpPageCreateResult, type EvenHubEvent } from "@evenrealities/even_hub_sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetPageStorage } from "../src/store/storage";
import { fakeFetch, ok } from "./storekit";

/**
 * The real HackOS page in the store build: no mocked connection. A fake bridge (storage, glasses, microphone) and a
 * fake fetch stand in for the Even app and the services; the page, the local server and the engine are real.
 */
afterEach(() => {
  vi.doUnmock("@evenrealities/even_hub_sdk");
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.resetModules();
  resetPageStorage();
});

const SETTINGS = { chat: { provider: "openrouter", key: "OR-KEY", model: "anthropic/claude-sonnet-5.5" }, speech: { provider: "groq", key: "G-KEY" } };
const answer = (text: string): string =>
  [{ choices: [{ delta: { content: text } }] }, { choices: [], usage: { completion_tokens: 4 } }].map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";

type Spec = { textObject: { containerName: string; content: string }[] };

async function boot(options: { settings?: object; store?: boolean } = {}) {
  vi.resetModules();
  resetPageStorage();
  if (options.store ?? true) vi.stubEnv("VITE_STORE", "1");
  vi.stubGlobal("location", { search: "?k=key&intro=0&load=off", protocol: "http:", host: "localhost" });
  vi.stubGlobal("document", { getElementById: () => null, addEventListener: () => {}, hidden: false });
  vi.stubGlobal("window", { addEventListener: () => {} });
  const service = fakeFetch((url) => {
    if (url.includes("/audio/transcriptions")) return ok({ text: "What is the capital of France?" });
    if (url.startsWith("https://openrouter.ai/")) return new Response(answer("Paris."), { status: 200 });
    return new Response("no", { status: 404 });
  });
  vi.stubGlobal("fetch", service);

  const storage = new Map<string, string>();
  if (options.settings) storage.set("g2hud.settings.hackos", JSON.stringify(options.settings));
  const created: Spec[] = [];
  const upgrades: { containerName: string; content: string }[] = [];
  const shutDown = vi.fn(async () => true);
  const audio = vi.fn(async () => true);
  let handler: ((e: EvenHubEvent) => void) | null = null;
  const bridge = {
    getLocalStorage: async (k: string) => storage.get(k) ?? "",
    setLocalStorage: async (k: string, v: string) => (storage.set(k, v), true),
    createStartUpPageContainer: async (spec: Spec) => (created.push(spec), StartUpPageCreateResult.success),
    textContainerUpgrade: async (u: { containerName: string; content: string }) => (upgrades.push(u), true),
    updateImageRawData: async () => ImageRawDataUpdateResult.success,
    audioControl: audio,
    onEvenHubEvent: (h: (e: EvenHubEvent) => void) => ((handler = h), () => {}),
    shutDownPageContainer: shutDown,
  };
  vi.doMock("@evenrealities/even_hub_sdk", async (importOriginal) => ({ ...(await importOriginal<typeof import("@evenrealities/even_hub_sdk")>()), waitForEvenAppBridge: async () => bridge }));
  await import("../src/hackos/main");
  await vi.waitFor(() => expect(created).toHaveLength(1));
  const text = (name: string) => [...upgrades].reverse().find((u) => u.containerName === name)?.content ?? created[0]!.textObject.find((t) => t.containerName === name)?.content;
  const send = (eventType: OsEventTypeList) => handler!({ sysEvent: { eventType } } as EvenHubEvent);
  // With settings, the engine's first view (idle, empty) is on the lens when the status reads "HackOS".
  if (options.settings) await vi.waitFor(() => expect(text("status")).toBe("HackOS"));
  const pcm = () => {
    const samples = new Int16Array(16_000);
    samples.forEach((_, i) => (samples[i] = i % 2 ? 6000 : -6000));
    return new Uint8Array(samples.buffer);
  };
  const speak = async () => {
    send(OsEventTypeList.LONG_PRESS_EVENT);
    await vi.waitFor(() => expect(audio).toHaveBeenCalledWith(true, expect.anything()));
    // The press reaches the engine after the microphone opened.
    await new Promise((r) => setTimeout(r, 20));
    handler!({ audioEvent: { audioPcm: pcm(), speakerRole: 0 } } as unknown as EvenHubEvent);
    send(OsEventTypeList.LONG_PRESS_RELEASE_EVENT);
  };
  return { text, service, shutDown, send, speak, storage };
}

describe("HackOS in the store build", () => {
  it("shows the answer on the lens after a spoken question, calling the chat service with the user's key", async () => {
    const page = await boot({ settings: SETTINGS });
    await page.speak();
    await vi.waitFor(() => expect(page.text("body")).toContain("Paris."), { timeout: 4000 });
    expect(page.text("prompt")).toContain("What is the capital of France?");
    const chat = page.service.calls.find((c) => c.url.startsWith("https://openrouter.ai/"))!;
    expect(chat.headers.authorization).toBe("Bearer OR-KEY");
    expect(page.service.calls.some((c) => c.url === "https://api.groq.com/openai/v1/audio/transcriptions")).toBe(true);
    page.send(OsEventTypeList.SYSTEM_EXIT_EVENT);
  });

  it("tells a first-time user what to do, never a black screen, and calls nothing", async () => {
    const page = await boot();
    await vi.waitFor(() => expect(page.text("body")!.split("\n").join(" ")).toBe("Open HackOS on your phone to finish set-up."));
    expect(page.service.calls).toHaveLength(0);
    page.send(OsEventTypeList.SYSTEM_EXIT_EVENT);
  });

  it("a double tap at rest with an empty conversation opens the system exit dialog (mode 1)", async () => {
    const page = await boot({ settings: SETTINGS });
    expect(page.text("status")).toBe("HackOS");
    page.send(OsEventTypeList.DOUBLE_CLICK_EVENT);
    expect(page.shutDown).toHaveBeenCalledTimes(1);
    expect(page.shutDown).toHaveBeenCalledWith(1);
    page.send(OsEventTypeList.SYSTEM_EXIT_EVENT);
  });

  it("a double tap with a conversation starts a new chat and does not exit; the next one exits", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const page = await boot({ settings: SETTINGS });
    await page.speak();
    await vi.waitFor(() => expect(page.text("body")).toContain("Paris."), { timeout: 4000 });
    // Just after an answer ended, a double tap is still meant as "stop": move past the grace time.
    vi.setSystemTime(Date.now() + 5000);
    page.send(OsEventTypeList.DOUBLE_CLICK_EVENT);
    expect(page.shutDown).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(page.text("body")).not.toContain("Paris."));
    expect(page.text("prompt")).not.toContain("capital");
    page.send(OsEventTypeList.DOUBLE_CLICK_EVENT);
    expect(page.shutDown).toHaveBeenCalledWith(1);
    page.send(OsEventTypeList.SYSTEM_EXIT_EVENT);
  });
});

describe("the sideload build is unchanged", () => {
  it("still goes to the server, and a double tap at rest opens the exit dialog", async () => {
    const names: (string | undefined)[] = [];
    let feed: ((m: unknown) => void) | null = null;
    const sent: unknown[] = [];
    vi.resetModules();
    vi.stubGlobal("location", { search: "?k=key&intro=0&load=off", protocol: "http:", host: "localhost" });
    vi.stubGlobal("document", { getElementById: () => null, addEventListener: () => {} });
    vi.stubGlobal("window", { addEventListener: () => {} });
    vi.doMock("../src/core/net", () => ({
      MISSING_KEY_MESSAGE: "No pairing key.",
      connectServer: (m: (message: unknown) => void, _c: unknown, name?: string) => (names.push(name), (feed = m), { send: (x: unknown) => sent.push(x), sendBinary: () => {}, isOpen: () => true, close: () => {} }),
    }));
    const created: unknown[] = [];
    const shutDown = vi.fn(async () => true);
    let handler: ((e: EvenHubEvent) => void) | null = null;
    const bridge = {
      createStartUpPageContainer: async (s: unknown) => (created.push(s), StartUpPageCreateResult.success),
      textContainerUpgrade: async () => true,
      updateImageRawData: async () => ImageRawDataUpdateResult.success,
      audioControl: async () => true,
      onEvenHubEvent: (h: (e: EvenHubEvent) => void) => ((handler = h), () => {}),
      shutDownPageContainer: shutDown,
    };
    vi.doMock("@evenrealities/even_hub_sdk", async (importOriginal) => ({ ...(await importOriginal<typeof import("@evenrealities/even_hub_sdk")>()), waitForEvenAppBridge: async () => bridge }));
    await import("../src/hackos/main");
    await vi.waitFor(() => expect(created).toHaveLength(1));
    expect(names).toEqual(["hackos"]);
    feed!({ type: "hack", data: { state: "idle", model: "m", prompt: "", answer: "", stats: "", error: "", startedAt: null, history: [] } });
    handler!({ sysEvent: { eventType: OsEventTypeList.DOUBLE_CLICK_EVENT } } as EvenHubEvent);
    expect(shutDown).toHaveBeenCalledWith(1);
    expect(sent).toEqual([]);
    // With a conversation on show, the server still gets hack_new.
    feed!({ type: "hack", data: { state: "done", model: "m", prompt: "q", answer: "a", stats: "", error: "", startedAt: null, history: [{ prompt: "q", answer: "a" }] } });
    handler!({ sysEvent: { eventType: OsEventTypeList.DOUBLE_CLICK_EVENT } } as EvenHubEvent);
    expect(sent).toEqual([{ type: "hack_new" }]);
    expect(shutDown).toHaveBeenCalledTimes(1);
    handler!({ sysEvent: { eventType: OsEventTypeList.SYSTEM_EXIT_EVENT } } as EvenHubEvent);
  });
});
