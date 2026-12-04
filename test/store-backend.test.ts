import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServerMessage } from "../src/core/protocol";
import { createLocalServer, type Engine, type EngineContext, type EngineFactory } from "../src/store/backend";
import { NOT_READY_MESSAGE, placeholderEngine } from "../src/store/engines";
import { APP_NAMES, memoryStorage, saveSettings, setupMessage, type AppName } from "../src/store/settings";
import { currentStatus } from "../src/store/status";
import { fitPx, textWidth } from "../src/core/text";
import { clipPx } from "../src/core/text";
import { LIST_AT, LIST_ROWS } from "../src/sky/render";

const KEY = { aircraft: { provider: "fr24" as const, key: "k-12345678" } };
const tick = () => new Promise((r) => setTimeout(r, 0));

/** A fake engine: records what it got, and says hello when it starts. */
function harness(app: AppName = "sky", initial?: object) {
  const storage = memoryStorage();
  const messages: ServerMessage[] = [];
  const connected: boolean[] = [];
  const engines: { ctx: EngineContext<any>; got: unknown[]; binary: Uint8Array[]; stopped: boolean }[] = [];
  const factory: EngineFactory<any> = (ctx) => {
    const e = { ctx, got: [] as unknown[], binary: [] as Uint8Array[], stopped: false };
    engines.push(e);
    const engine: Engine = { onMessage: (m) => void e.got.push(m), onBinary: (d) => void e.binary.push(d), stop: () => void (e.stopped = true) };
    return engine;
  };
  const load = vi.fn(async () => factory);
  const open = async () => {
    if (initial) await saveSettings(storage, app, initial as never);
    const server = createLocalServer((m) => messages.push(m), (c) => connected.push(c), app, { storage: async () => storage, load: load as never, fetch: (async () => new Response("")) as typeof fetch, now: () => 1 });
    await vi.waitFor(() => expect(connected.length).toBeGreaterThan(0));
    return server;
  };
  return { storage, messages, connected, engines, load, open };
}

afterEach(() => vi.restoreAllMocks());

describe("the local server of the store build", () => {
  it("not ready: reports not connected and sends the set-up message; no engine is loaded", async () => {
    const h = harness();
    const server = await h.open();
    expect(h.connected).toEqual([false]);
    expect(h.messages).toEqual([{ type: "error", message: "Open Sky on your phone to finish set-up." }]);
    expect(h.load).not.toHaveBeenCalled();
    expect(server.isOpen()).toBe(false);
    expect(currentStatus("sky")).toEqual({ kind: "setup", text: "Needs set-up: flight data key" });
    server.close();
  });

  it("starts the engine when the set-up screen saves ready settings", async () => {
    const h = harness();
    const server = await h.open();
    await saveSettings(h.storage, "sky", KEY);
    await vi.waitFor(() => expect(h.engines).toHaveLength(1));
    await vi.waitFor(() => expect(h.connected).toEqual([false, true]));
    expect(h.engines[0]!.ctx.settings).toEqual(KEY);
    expect(server.isOpen()).toBe(true);
    server.close();
  });

  it("starts at once when the settings are ready, and hands over messages and audio", async () => {
    const h = harness("sky", KEY);
    const server = await h.open();
    expect(h.connected).toEqual([true]);
    server.send({ type: "position", lat: 1, lon: 2 });
    server.sendBinary(new Uint8Array([1, 2]));
    expect(h.engines[0]!.got).toEqual([{ type: "position", lat: 1, lon: 2 }]);
    expect(h.engines[0]!.binary).toEqual([new Uint8Array([1, 2])]);
    h.engines[0]!.ctx.emit({ type: "status", text: "hi" });
    expect(h.messages).toEqual([{ type: "status", text: "hi" }]);
    server.close();
  });

  it("restarts the engine when the settings change, and the old engine can no longer speak", async () => {
    const h = harness("sky", KEY);
    const server = await h.open();
    await saveSettings(h.storage, "sky", { aircraft: { provider: "airlabs", key: "other-key-1" } });
    await vi.waitFor(() => expect(h.engines).toHaveLength(2));
    expect(h.engines[0]!.stopped).toBe(true);
    expect(h.engines[1]!.ctx.settings.aircraft.provider).toBe("airlabs");
    h.engines[0]!.ctx.emit({ type: "status", text: "stale" });
    h.engines[1]!.ctx.emit({ type: "status", text: "fresh" });
    expect(h.messages).toEqual([{ type: "status", text: "fresh" }]);
    server.close();
  });

  it("goes back to the set-up message when the key is removed", async () => {
    const h = harness("sky", KEY);
    const server = await h.open();
    await saveSettings(h.storage, "sky", {});
    await vi.waitFor(() => expect(h.connected).toEqual([true, false]));
    expect(h.engines[0]!.stopped).toBe(true);
    expect(h.messages.at(-1)).toEqual({ type: "error", message: setupMessage("sky") });
    expect(server.isOpen()).toBe(false);
    server.close();
  });

  it("close() stops the engine and ignores later saves", async () => {
    const h = harness("sky", KEY);
    const server = await h.open();
    server.close();
    expect(h.engines[0]!.stopped).toBe(true);
    expect(server.isOpen()).toBe(false);
    await saveSettings(h.storage, "sky", { aircraft: { provider: "airlabs", key: "other-key-1" } });
    await tick();
    expect(h.engines).toHaveLength(1);
    server.send({ type: "position", lat: 1, lon: 2 });
    expect(h.engines[0]!.got).toEqual([]);
  });

  it("a start that finishes after close() creates no engine", async () => {
    const h = harness("sky", KEY);
    await saveSettings(h.storage, "sky", KEY);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = vi.fn(async () => (await gate, (() => ({ onMessage() {}, stop() {} })) as EngineFactory<any>));
    const server = createLocalServer(() => {}, () => {}, "sky", { storage: async () => h.storage, load: slow as never });
    await vi.waitFor(() => expect(slow).toHaveBeenCalled());
    server.close();
    release();
    await tick();
    expect(server.isOpen()).toBe(false);
  });

  it("clears an engine error when the feed is fine again", async () => {
    const h = harness("sky", KEY);
    await h.open();
    const emit = h.engines[0]!.ctx.emit;
    const osint = (error: string | null): ServerMessage => ({ type: "osint", data: { connected: true, error, at: 1, me: null, items: [], aircraft: [], vehicles: [] } });
    emit({ type: "error", message: "Flight data key was refused." });
    emit(osint("Flight data key was refused."));
    expect(h.connected).toEqual([true]);
    emit(osint(null));
    expect(h.connected).toEqual([true, true]);
    // Only once per error.
    emit(osint(null));
    expect(h.connected).toEqual([true, true]);
  });

  it("reports an engine that does not load, in words", async () => {
    const h = harness("sky", KEY);
    h.load.mockRejectedValueOnce(new Error("chunk failed"));
    await h.open();
    expect(h.connected).toEqual([false]);
    expect(h.messages[0]).toEqual({ type: "error", message: "Sky could not start: chunk failed" });
  });

  it("refuses an app it does not know", async () => {
    const messages: ServerMessage[] = [];
    const connected: boolean[] = [];
    createLocalServer((m) => messages.push(m), (c) => connected.push(c), undefined);
    await tick();
    expect(connected).toEqual([false]);
    expect(messages[0]).toMatchObject({ type: "error" });
  });
});

describe("placeholder engines", () => {
  // HackOS and Answers have their real engines (test/store-hackos*.test.ts, test/store-answers*.test.ts).
  it.each(["code"] as const)("%s opens with the not-ready message", async (app) => {
    const h = harness(app, undefined);
    // Ready settings for each placeholder app, so the engine really starts.
    const ready = {
      answers: { claudeKey: "k", speech: { provider: "groq", key: "k" } },
      hackos: { chat: { provider: "groq", key: "k", model: "m" }, speech: { provider: "groq", key: "k" } },
      code: { claudeKey: "k", speech: { provider: "groq", key: "k" }, github: { token: "t", repo: "a/b", branch: "main" } },
    }[app];
    await saveSettings(h.storage, app, ready as never);
    const messages: ServerMessage[] = [];
    // Every app has a real engine now: the placeholder is loaded by hand, as an app that has none yet would get it.
    const server = createLocalServer((m) => messages.push(m), () => {}, app, { storage: async () => h.storage, load: async () => placeholderEngine as never });
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    expect(messages[0]).toEqual({ type: "error", message: NOT_READY_MESSAGE });
    server.close();
  });

  it("the placeholder is an engine that does nothing", () => {
    const emitted: ServerMessage[] = [];
    const engine = placeholderEngine({ settings: {}, emit: (m) => void emitted.push(m), fetch, now: Date.now });
    engine.onMessage({ type: "reset" });
    engine.stop();
    expect(emitted).toHaveLength(1);
  });
});

describe("messages fit the lens", () => {
  it.each(APP_NAMES)("the %s set-up message is not cut on a lens row or on the Sky list", (app) => {
    const message = setupMessage(app);
    // Around and the others: one row of 440 px.
    expect(fitPx(message, 440)).toBe(message);
    // Sky: wrapped by pixels to 3 lines of the list, no ellipsis.
    const lines = clipPx(message, LIST_AT.width, LIST_ROWS).split("\n");
    expect(lines.join(" ")).toBe(message);
    expect(lines.every((l) => textWidth(l) <= LIST_AT.width)).toBe(true);
  });

  it("the other messages fit too", () => {
    for (const message of [NOT_READY_MESSAGE, "Flight data key was refused. Check it on your phone.", "Flight data credits are used up."]) {
      const lines = clipPx(message, LIST_AT.width, LIST_ROWS).split("\n");
      expect(lines.join(" ")).toBe(message);
    }
    expect(fitPx(NOT_READY_MESSAGE, 440)).toBe(NOT_READY_MESSAGE);
  });
});
