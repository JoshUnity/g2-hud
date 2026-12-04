import { OsEventTypeList, StartUpPageCreateResult, type EvenHubEvent } from "@evenrealities/even_hub_sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { drawHeader } from "../src/core/board";
import type { Cell } from "../src/core/hud";
import { ICON, ORDER } from "../src/sky/icon";
import { Header, HintRow, LIGHT, SLOTS, createLensApp, type GestureResult, type LensAppSpec } from "../src/phosphor";

type Sent = { kind: string; arg: unknown };

/** A bridge that records every call, in order, and can deliver events. */
function fakeBridge(options: { failText?: number } = {}) {
  const sent: Sent[] = [];
  const listeners = new Set<(e: EvenHubEvent) => void>();
  let textFailures = options.failText ?? 0;
  const bridge = {
    createStartUpPageContainer: vi.fn(async (arg: unknown) => (sent.push({ kind: "create", arg }), StartUpPageCreateResult.success)),
    rebuildPageContainer: vi.fn(async (arg: unknown) => (sent.push({ kind: "rebuild", arg }), true)),
    textContainerUpgrade: vi.fn(async (arg: unknown) => {
      sent.push({ kind: "text", arg });
      if (textFailures > 0) {
        textFailures--;
        return false;
      }
      return true;
    }),
    updateImageRawData: vi.fn(async (arg: unknown) => (sent.push({ kind: "image", arg }), 0)),
    shutDownPageContainer: vi.fn(async (mode: number) => (sent.push({ kind: "shutdown", arg: mode }), true)),
    onEvenHubEvent: (fn: (e: EvenHubEvent) => void) => (listeners.add(fn), () => listeners.delete(fn)),
  };
  const emit = (eventType: OsEventTypeList | null): void => {
    // A tap (CLICK_EVENT, 0) comes with no eventType at all.
    const event = (eventType === null ? { textEvent: {} } : { sysEvent: { eventType } }) as EvenHubEvent;
    for (const l of [...listeners]) l(event);
  };
  return { bridge, sent, listeners, emit };
}

type Slot = "status" | "body" | "hint";
const SPEC_SLOTS = { status: SLOTS.status, body: SLOTS.body, hint: SLOTS.hint };

function spec(fake: ReturnType<typeof fakeBridge>, over: Partial<LensAppSpec<Slot>> = {}): LensAppSpec<Slot> {
  return {
    name: "Probe",
    icon: ICON,
    order: ORDER,
    slots: SPEC_SLOTS,
    capture: "body",
    texts: (): Record<Slot, Cell> => ({ status: { content: "Probe", color: LIGHT.near }, body: { content: "", color: LIGHT.primary }, hint: HintRow([["Double tap", "exit"]]) }),
    render: (c) => void Header(c, { icon: ICON, clock: "18:16" }),
    fps: () => 0,
    bridge: async () => fake.bridge as never,
    ...over,
  };
}

const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

describe("createLensApp", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.doUnmock("../src/core/net");
    vi.resetModules();
  });

  it("plays the intro, then opens one page: 4 tiles behind, the text slots in front, one capture", async () => {
    const fake = fakeBridge();
    const app = createLensApp(spec(fake));
    expect(await app.ready).toBe(true);
    // The intro made the start-up page (one image, one name text); the app's page replaced it.
    expect(fake.sent[0]?.kind).toBe("create");
    const splash = fake.sent[0]?.arg as { containerTotalNum: number };
    expect(splash.containerTotalNum).toBe(2);
    const rebuild = fake.sent.find((s) => s.kind === "rebuild")?.arg as {
      containerTotalNum: number;
      imageObject: { containerID: number; zOrderIndex: number; width: number; height: number }[];
      textObject: { containerID: number; containerName: string; zOrderIndex: number; isEventCapture: number; content: string }[];
    };
    expect(rebuild.containerTotalNum).toBe(7);
    expect(rebuild.imageObject.map((i) => [i.containerID, i.zOrderIndex, i.width, i.height])).toEqual([
      [1, 1, 288, 144], [2, 2, 288, 144], [3, 3, 288, 144], [4, 4, 288, 144],
    ]);
    expect(rebuild.textObject.map((t) => [t.containerName, t.zOrderIndex, t.isEventCapture])).toEqual([
      ["status", 10, 0], ["body", 11, 1], ["hint", 12, 0],
    ]);
    expect(rebuild.textObject[0]?.content).toBe("Probe");
    // The tiles carry the header drawn by `render`.
    await vi.waitFor(() => expect(fake.sent.filter((s) => s.kind === "image" && (s.arg as { containerID: number }).containerID === 1).length).toBeGreaterThan(0));
    app.stop();
  }, 10_000);

  it("with ?intro=0 it creates the page itself, and draws the lens through the display curve", async () => {
    vi.stubGlobal("location", { search: "?intro=0" });
    const fake = fakeBridge();
    const app = createLensApp(spec(fake));
    expect(await app.ready).toBe(true);
    const created = fake.sent.filter((s) => s.kind === "create");
    expect(created).toHaveLength(1);
    expect((created[0]?.arg as { containerTotalNum: number }).containerTotalNum).toBe(7);
    expect(fake.sent.some((s) => s.kind === "rebuild")).toBe(false);
    await vi.waitFor(() => expect(fake.sent.some((s) => s.kind === "image")).toBe(true));
    const tile = fake.sent.find((s) => s.kind === "image" && (s.arg as { containerID: number }).containerID === 1)?.arg as { imageData: Uint8Array };
    const want = new (await import("../src/core/pixels")).Canvas(576, 288, true);
    drawHeader(want, ICON, "18:16");
    // The hairline at y 30 is lit in the tile (calibrated, so not 0).
    expect(tile.imageData[30 * 288 + 100]).toBeGreaterThan(0);
    expect(want.pixels[30 * 576 + 100]).toBeGreaterThan(0);
    app.stop();
  });

  it("routes gestures, refreshes the text after each, and sends only what changed", async () => {
    vi.stubGlobal("location", { search: "?intro=0" });
    const fake = fakeBridge();
    let count = 0;
    const calls: string[] = [];
    const app = createLensApp(
      spec(fake, {
        texts: () => ({ status: { content: `Probe  ·  ${count}`, color: LIGHT.near }, body: { content: "", color: LIGHT.primary }, hint: { content: "", color: 1 } }),
        gestures: {
          tap: () => (count++, calls.push("tap"), "handled"),
          hold: () => void calls.push("hold"),
          release: () => void calls.push("release"),
          swipeUp: () => void calls.push("up"),
          swipeDown: () => void calls.push("down"),
        },
        onForeground: () => calls.push("foreground"),
        onBackground: () => calls.push("background"),
      }),
    );
    await app.ready;
    await settle();
    const textsBefore = fake.sent.filter((s) => s.kind === "text").length;
    expect(textsBefore).toBe(0);
    fake.emit(null);
    fake.emit(OsEventTypeList.LONG_PRESS_EVENT);
    fake.emit(OsEventTypeList.LONG_PRESS_RELEASE_EVENT);
    fake.emit(OsEventTypeList.SCROLL_TOP_EVENT);
    fake.emit(OsEventTypeList.SCROLL_BOTTOM_EVENT);
    fake.emit(OsEventTypeList.FOREGROUND_ENTER_EVENT);
    fake.emit(OsEventTypeList.FOREGROUND_EXIT_EVENT);
    expect(calls).toEqual(["tap", "hold", "release", "up", "down", "foreground", "background"]);
    await settle();
    const texts = fake.sent.filter((s) => s.kind === "text").map((s) => (s.arg as { containerName: string; content: string }));
    expect(texts).toHaveLength(1);
    expect(texts[0]).toMatchObject({ containerName: "status", content: "Probe  ·  1" });
    expect(fake.bridge.shutDownPageContainer).not.toHaveBeenCalled();
    app.stop();
  });

  it("a failed text send is sent again on the next check", async () => {
    vi.stubGlobal("location", { search: "?intro=0" });
    const fake = fakeBridge({ failText: 1 });
    let n = 0;
    const app = createLensApp(spec(fake, { tickMs: 30, texts: () => ({ status: { content: `S${n}`, color: 3 }, body: { content: "", color: 4 }, hint: { content: "", color: 1 } }) }));
    await app.ready;
    n = 1;
    app.refresh();
    await vi.waitFor(() => expect(fake.sent.filter((s) => s.kind === "text").length).toBe(2));
    await settle(100);
    expect(fake.sent.filter((s) => s.kind === "text").map((s) => (s.arg as { content: string }).content)).toEqual(["S1", "S1"]);
    app.stop();
  });

  describe("the store exit rule", () => {
    const cases: [string, (() => GestureResult) | undefined, boolean][] = [
      ["no handler", undefined, true],
      ["a handler with nothing to undo", () => undefined, true],
      ['a handler that returns "exit"', () => "exit", true],
      ['a handler that returns "handled"', () => "handled", false],
    ];
    for (const [label, handler, exits] of cases) {
      it(`double tap with ${label} ${exits ? "opens the exit dialog (mode 1)" : "stays"}`, async () => {
        vi.stubGlobal("location", { search: "?intro=0" });
        const fake = fakeBridge();
        const app = createLensApp(spec(fake, { gestures: handler ? { doubleTap: handler } : {} }));
        await app.ready;
        fake.emit(OsEventTypeList.DOUBLE_CLICK_EVENT);
        if (exits) expect(fake.bridge.shutDownPageContainer).toHaveBeenCalledWith(1);
        else expect(fake.bridge.shutDownPageContainer).not.toHaveBeenCalled();
        app.stop();
      });
    }

    it('any gesture that returns "exit" opens the dialog', async () => {
      vi.stubGlobal("location", { search: "?intro=0" });
      const fake = fakeBridge();
      const app = createLensApp(spec(fake, { gestures: { swipeDown: () => "exit" } }));
      await app.ready;
      fake.emit(OsEventTypeList.SCROLL_BOTTOM_EVENT);
      expect(fake.bridge.shutDownPageContainer).toHaveBeenCalledWith(1);
      app.stop();
    });
  });

  it("a system exit stops everything: no listener, no send, the server closed, onStop once", async () => {
    vi.stubGlobal("location", { search: "?intro=0" });
    const close = vi.fn();
    const send = vi.fn();
    let connectedApp: string | undefined;
    vi.doMock("../src/core/net", () => ({
      connectServer: (_m: unknown, _c: unknown, app: string) => ((connectedApp = app), { send, sendBinary: () => {}, isOpen: () => true, close }),
    }));
    const { createLensApp: create } = await import("../src/phosphor/app");
    const fake = fakeBridge();
    const onStop = vi.fn();
    const app = create(spec(fake, { fps: () => 10, server: { app: "probe", onMessage: () => {} }, onStop }));
    await app.ready;
    expect(connectedApp).toBe("probe");
    app.send({ type: "reset" });
    expect(send).toHaveBeenCalledWith({ type: "reset" });
    await vi.waitFor(() => expect(fake.sent.some((s) => s.kind === "image")).toBe(true));
    fake.emit(OsEventTypeList.SYSTEM_EXIT_EVENT);
    expect(app.stopped()).toBe(true);
    expect(fake.listeners.size).toBe(0);
    expect(close).toHaveBeenCalledTimes(1);
    expect(onStop).toHaveBeenCalledTimes(1);
    await settle(150);
    const at = fake.sent.length;
    app.refresh();
    fake.emit(null);
    await settle(300);
    expect(fake.sent.slice(at)).toEqual([]);
    app.stop();
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("an exit during the intro ends it at once and never opens the app's page", async () => {
    const fake = fakeBridge();
    const app = createLensApp(spec(fake));
    await vi.waitFor(() => expect(fake.sent.some((s) => s.kind === "create")).toBe(true));
    await settle(100);
    fake.emit(OsEventTypeList.SYSTEM_EXIT_EVENT);
    expect(await app.ready).toBe(false);
    expect(app.stopped()).toBe(true);
    expect(fake.sent.some((s) => s.kind === "rebuild")).toBe(false);
  });

  it("refuses slots that break a page rule", () => {
    const fake = fakeBridge();
    expect(() => createLensApp(spec(fake, { slots: { ...SPEC_SLOTS, hint: { ...SLOTS.hint, id: 2 } } }))).toThrow(/lens tiles/);
    expect(() => createLensApp(spec(fake, { slots: { ...SPEC_SLOTS, hint: { ...SLOTS.hint, id: SLOTS.status.id } } }))).toThrow(/unique/);
  });
});
