import { AudioSpeakerRole, ImageRawDataUpdateResult, OsEventTypeList, StartUpPageCreateResult, type EvenHubEvent } from "@evenrealities/even_hub_sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetPageStorage } from "../src/store/storage";
import { SETTINGS, frame, sse } from "./answerskit";
import { services, type Services } from "./answerskit";

/**
 * The real Answers page in the store build: no mocked connection. A fake bridge (storage, microphone, glasses) and a
 * fake fetch stand in for the Even app and the services; the page, the local server and the engine are real.
 */
afterEach(() => {
  vi.doUnmock("@evenrealities/even_hub_sdk");
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  resetPageStorage();
});

type Spec = { textObject: { containerName: string; content: string }[] };

async function boot(options: { settings?: object; over?: Services } = {}) {
  vi.resetModules();
  resetPageStorage();
  vi.stubEnv("VITE_STORE", "1");
  vi.stubGlobal("location", { search: "?k=key&intro=0&load=off", protocol: "http:", host: "localhost" });
  vi.stubGlobal("document", { getElementById: () => null, hidden: false });
  const svc = services(options.over ?? {});
  vi.stubGlobal("fetch", svc.fetch);

  const storage = new Map<string, string>();
  if (options.settings) storage.set("g2hud.settings.answers", JSON.stringify(options.settings));
  const created: Spec[] = [];
  const upgrades: { containerName: string; content: string }[] = [];
  const mic: boolean[] = [];
  const shutDown = vi.fn(async () => true);
  let handler: ((e: EvenHubEvent) => void) | null = null;
  const bridge = {
    getLocalStorage: async (k: string) => storage.get(k) ?? "",
    setLocalStorage: async (k: string, v: string) => (storage.set(k, v), true),
    createStartUpPageContainer: async (spec: Spec) => (created.push(spec), StartUpPageCreateResult.success),
    textContainerUpgrade: async (u: { containerName: string; content: string }) => (upgrades.push(u), true),
    updateImageRawData: async () => ImageRawDataUpdateResult.success,
    audioControl: async (on: boolean) => (mic.push(on), true),
    onEvenHubEvent: (h: (e: EvenHubEvent) => void) => ((handler = h), () => {}),
    shutDownPageContainer: shutDown,
  };
  vi.doMock("@evenrealities/even_hub_sdk", async (importOriginal) => ({ ...(await importOriginal<typeof import("@evenrealities/even_hub_sdk")>()), waitForEvenAppBridge: async () => bridge }));
  await import("../src/answers/main");
  await vi.waitFor(() => expect(created).toHaveLength(1));
  const text = (name: string) => [...upgrades].reverse().find((u) => u.containerName === name)?.content ?? created[0]!.textObject.find((t) => t.containerName === name)?.content;
  const sys = (eventType: OsEventTypeList) => handler!({ sysEvent: { eventType } } as EvenHubEvent);
  /** One utterance from the glasses microphone: half a second of speech, then silence. */
  const speak = (role = AudioSpeakerRole.Other) => {
    for (let i = 0; i < 14; i++) handler!({ audioEvent: { audioPcm: frame(i < 6), speakerRole: role } } as unknown as EvenHubEvent);
  };
  return { ...svc, text, sys, speak, shutDown, mic, storage };
}

const READY = { ...SETTINGS };
/** The microphone is on and the engine has said "Listening…". */
const ready = async (page: Awaited<ReturnType<typeof boot>>) => {
  await vi.waitFor(() => expect(page.mic).toContain(true));
  await vi.waitFor(() => expect(page.text("status")).toBe("Listening"));
};

describe("Answers in the store build", () => {
  it("shows an answer on the lens that came from the page's own engine", async () => {
    const page = await boot({ settings: READY, over: { speech: ["How is it priced?"], claude: () => sse(["- It is priced ", "per seat."]) } });
    await ready(page);
    page.speak();
    await vi.waitFor(() => expect(page.text("body")).toContain("It is priced per seat."));
    expect(page.text("question")).toBe("“How is it priced?”");
    expect(page.text("status")).toBe("Answer");
    // The call went from the page to the services: no server, no WebSocket.
    expect(page.questions()[0]!.headers["x-api-key"]).toBe("sk-ant-good");
    expect(page.speechCalls()).toHaveLength(1);
  });

  it("shows the first-run message when nothing is set up", async () => {
    const page = await boot();
    await vi.waitFor(() => expect(page.text("body")).toContain("Open Answers on your phone to finish set-up."));
    expect(page.text("status")).toBe("Check setup");
    expect(page.calls).toHaveLength(0);
  });

  it("opens the system exit dialog on a double tap at rest", async () => {
    const page = await boot({ settings: READY });
    await ready(page);
    page.sys(OsEventTypeList.DOUBLE_CLICK_EVENT);
    expect(page.shutDown).toHaveBeenCalledWith(1);
  });

  it("clears an answer on a double tap and does not exit; the next double tap does", async () => {
    const page = await boot({ settings: READY, over: { speech: ["How is it priced?"], claude: () => sse(["- It is priced per seat."]) } });
    await ready(page);
    page.speak();
    await vi.waitFor(() => expect(page.text("body")).toContain("priced per seat"));
    page.sys(OsEventTypeList.DOUBLE_CLICK_EVENT);
    expect(page.shutDown).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(page.text("status")).toBe("Listening"));
    expect(page.text("body")).not.toContain("priced per seat");
    page.sys(OsEventTypeList.DOUBLE_CLICK_EVENT);
    expect(page.shutDown).toHaveBeenCalledWith(1);
  });

  it("clears an answer that is still streaming on a double tap", async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => void (release = resolve));
    const enc = new TextEncoder();
    const page = await boot({
      settings: READY,
      over: {
        speech: ["How is it priced?"],
        claude: () =>
          new Response(
            new ReadableStream<Uint8Array>({
              async start(c) {
                c.enqueue(enc.encode(`data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "- Started " } })}\n\n`));
                await hold;
                c.enqueue(enc.encode(`data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "and went on." } })}\n\n`));
                c.close();
              },
            }),
          ),
      },
    });
    await ready(page);
    page.speak();
    await vi.waitFor(() => expect(page.text("body")).toContain("Started"));
    page.sys(OsEventTypeList.DOUBLE_CLICK_EVENT);
    release();
    expect(page.shutDown).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(page.text("status")).toBe("Listening"));
    await new Promise((r) => setTimeout(r, 30));
    expect(page.text("body")).not.toContain("went on");
  });

  it("clears an error on a double tap", async () => {
    const page = await boot({ settings: READY, over: { speech: [new Response("no", { status: 401 })] } });
    await ready(page);
    page.speak();
    await vi.waitFor(() => expect(page.text("body")).toContain("Speech key was refused"));
    page.sys(OsEventTypeList.DOUBLE_CLICK_EVENT);
    expect(page.shutDown).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(page.text("body")).not.toContain("Speech key was refused"));
  });
});

describe("the sideload build is unchanged", () => {
  it("still goes to the server, and a double tap at rest opens the exit dialog", async () => {
    const names: (string | undefined)[] = [];
    vi.resetModules();
    vi.stubGlobal("location", { search: "?k=key&intro=0&load=off", protocol: "http:", host: "localhost" });
    vi.stubGlobal("document", { getElementById: () => null });
    vi.doMock("../src/core/net", () => ({
      MISSING_KEY_MESSAGE: "No pairing key.",
      connectServer: (_m: unknown, _c: unknown, name?: string) => (names.push(name), { send: () => {}, sendBinary: () => {}, isOpen: () => false, close: () => {} }),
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
    await import("../src/answers/main");
    await vi.waitFor(() => expect(created).toHaveLength(1));
    expect(names).toEqual(["answers"]);
    handler!({ sysEvent: { eventType: OsEventTypeList.DOUBLE_CLICK_EVENT } } as EvenHubEvent);
    expect(shutDown).toHaveBeenCalledWith(1);
    handler!({ sysEvent: { eventType: OsEventTypeList.SYSTEM_EXIT_EVENT } } as EvenHubEvent);
    vi.doUnmock("../src/core/net");
  });
});
