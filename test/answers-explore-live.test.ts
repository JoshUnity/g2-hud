import { ImageRawDataUpdateResult, OsEventTypeList, StartUpPageCreateResult, type EvenHubEvent } from "@evenrealities/even_hub_sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { lensCanvas } from "../src/core/board";
import { calibrate } from "../src/core/calibrate";
import type { ClientMessage, RecallGraph, ServerMessage } from "../src/core/protocol";
import { clockText } from "../src/core/text";
import { detailArrived, exploreStep, openExplore } from "../src/answers/explore";
import { drawLens } from "../src/answers/lens";
import { buildVault } from "../src/answers/vault";
import { idleEnv, initialState, screen, type HudState } from "../src/answers/view";

/**
 * Recall · Explore on the live path: the real page with no demo scene, fed a real `recall` message with the person's
 * `graph` and real glasses events. Swipe down opens Explore, a tap sends `recall_open`, `recall_detail` renders,
 * an answer that comes meanwhile waits until Explore closes, and the exit rule holds.
 */
afterEach(() => {
  vi.doUnmock("@evenrealities/even_hub_sdk");
  vi.doUnmock("../src/core/net");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

const VAULT_MESSAGE = {
  type: "vault_graph" as const,
  nodes: [
    { id: 11, title: "Sarah Chen", kind: "person" as const },
    { id: 12, title: "Pricing plan", kind: "topic" as const },
    { id: 13, title: "Northwind", kind: "topic" as const },
    { id: 14, title: "Atlas migration", kind: "topic" as const },
  ],
  links: [[11, 12], [11, 13], [11, 14]] as [number, number][],
  total: { notes: 87, people: 6 },
};

/** The graph as the server sends it (server/persongraph.ts): no per-kind counts and no cross links. */
const GRAPH: RecallGraph = {
  id: "a1b2c3",
  facts: ["Head of procurement, Northwind"],
  connections: [
    { id: "d4e5f6", kind: "meeting", title: "Pricing plan", date: 1_762_905_600_000, when: "12 Nov", strength: 9, about: ["Wants the deck by 20 Nov."] },
    { id: "a7b8c9", kind: "project", title: "Northwind renewal", when: "10 Nov", strength: 6, about: ["Leads the buying team."] },
    { id: "f0e1d2", kind: "chat", title: "Chat about pricing", strength: 4, about: ["Asked about the price."] },
    { id: "c3b4a5", kind: "person", title: "Tom Baker", strength: 3, about: ["Her deputy."] },
  ],
  total: 4,
};
const CARD = { lead: "Head of procurement, Northwind", met: 4, seen: "12 Nov", last: "12 Nov  ·  Pricing plan", open: "Send the deck" };
const FACTS = ["12 Nov  ·  Pricing plan", "Open: Send the deck", "Head of procurement"];

async function bootLive() {
  vi.resetModules();
  vi.stubGlobal("location", { search: "?k=key&intro=0&load=off", protocol: "http:", host: "localhost" });
  vi.stubGlobal("document", { getElementById: () => null, createElement: () => ({ textContent: "", className: "" }), body: { prepend: () => {} } });
  // The page's clock is ours: the lens clock and the pipe both read it.
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  let onMessage: ((m: ServerMessage) => void) | null = null;
  const sent: ClientMessage[] = [];
  vi.doMock("../src/core/net", () => ({
    connectServer: (m: (m: ServerMessage) => void, c: (open: boolean) => void) => {
      onMessage = m;
      queueMicrotask(() => c(true));
      return { send: (message: ClientMessage) => sent.push(message), sendBinary: () => {}, isOpen: () => true, close: () => {} };
    },
  }));
  const texts = new Map<string, string>();
  const tiles = new Map<number, Uint8Array>();
  let handler: ((event: EvenHubEvent) => void) | null = null;
  const exits: number[] = [];
  const bridge = {
    createStartUpPageContainer: async (spec: { textObject?: { containerName: string; content: string }[] }) => {
      for (const t of spec.textObject ?? []) texts.set(t.containerName, t.content);
      return StartUpPageCreateResult.success;
    },
    textContainerUpgrade: async (u: { containerName: string; content: string }) => {
      texts.set(u.containerName, u.content);
      return true;
    },
    updateImageRawData: async (u: { containerID: number; imageData: number[] | Uint8Array }) => {
      tiles.set(u.containerID, Uint8Array.from(u.imageData as ArrayLike<number>));
      return ImageRawDataUpdateResult.success;
    },
    audioControl: async () => true,
    shutDownPageContainer: async (mode: number) => (exits.push(mode), true),
    onEvenHubEvent: (h: (e: EvenHubEvent) => void) => {
      handler = h;
      return () => {};
    },
  };
  vi.doMock("@evenrealities/even_hub_sdk", async (importOriginal) => {
    const real = await importOriginal<typeof import("@evenrealities/even_hub_sdk")>();
    return { ...real, waitForEvenAppBridge: async () => bridge };
  });
  await import("../src/answers/main");
  await vi.waitFor(() => expect(onMessage).not.toBeNull());
  await vi.waitFor(() => expect(tiles.size).toBe(4));
  await vi.waitFor(() => expect(handler).not.toBeNull());
  const event = (eventType?: OsEventTypeList): void => handler!({ sysEvent: eventType === undefined ? {} : { eventType } } as EvenHubEvent);
  return {
    texts,
    tiles,
    sent,
    exits,
    send: (m: ServerMessage) => onMessage!(m),
    setNow: (ms: number) => (now = ms),
    tap: () => event(),
    double: () => event(OsEventTypeList.DOUBLE_CLICK_EVENT),
    down: () => event(OsEventTypeList.SCROLL_BOTTOM_EVENT),
  };
}

/** The four tiles put back into one 576 x 288 picture. */
function lens(tiles: Map<number, Uint8Array>): Uint8Array {
  const out = new Uint8Array(576 * 288);
  const at: Record<number, [number, number]> = { 1: [0, 0], 2: [288, 0], 3: [0, 144], 4: [288, 144] };
  for (const [id, [x0, y0]] of Object.entries(at).map(([k, v]) => [Number(k), v] as const)) {
    const tile = tiles.get(id) ?? new Uint8Array(288 * 144);
    for (let y = 0; y < 144; y++) out.set(tile.subarray(y * 288, y * 288 + 288), (y0 + y) * 576 + x0);
  }
  return out;
}

const differing = (a: Uint8Array, b: Uint8Array): number => a.reduce((n, v, i) => n + (v === b[i] ? 0 : 1), 0);

describe("Answers, Recall · Explore on the live path", () => {
  it("opens from a real recall message, sends recall_open, renders recall_detail, holds an answer, and keeps the exit rule", async () => {
    const app = await bootLive();
    app.send({ type: "status", text: "Listening…" });
    app.send(VAULT_MESSAGE);
    app.send({ type: "recall", name: "Sarah Chen", facts: FACTS, id: 11, card: CARD, graph: GRAPH });
    await vi.waitFor(() => expect(app.texts.get("card1")).toBe("Head of procurement"));
    expect(app.texts.get("status")).toBe("Recall  ·  Swipe to explore");

    // Swipe down at lens time 1 s: Explore opens with the first link on the card; the cue counts as seen.
    app.setNow(1000);
    app.down();
    await vi.waitFor(() => expect(app.texts.get("status")).toBe("Explore"));
    expect(["card1", "card2", "card3", "card4", "question", "body", "hint"].map((n) => app.texts.get(n))).toEqual(["Pricing plan", "Wants the deck by 20 Nov.", "", "", "", "", ""]);
    expect(app.sent).toContainEqual({ type: "recall_shown", name: "Sarah Chen" });
    // After the 900 ms entrance the hint shows.
    app.setNow(2000);
    await vi.waitFor(() => expect(app.texts.get("hint")).toBe("Swipe next  ·  Tap open  ·  Double tap close"), { timeout: 3000 });

    // Swipe to the next link, then tap: Detail asks the server for its lines and waits.
    app.setNow(2500);
    app.down();
    await vi.waitFor(() => expect(app.texts.get("card1")).toBe("Northwind renewal"));
    app.setNow(3500);
    app.tap();
    await vi.waitFor(() => expect(app.texts.get("status")).toBe("Explore  ·  Loading…"));
    expect(app.sent).toContainEqual({ type: "recall_open", name: "Sarah Chen", id: "a7b8c9" });
    expect(app.texts.get("question")).toBe("Northwind renewal");
    const detail = { type: "recall_detail" as const, name: "Sarah Chen", id: "a7b8c9", title: "Northwind renewal", lines: ["Leads the buying team.", "Wants a pilot before the renewal."] };
    app.send(detail);
    await vi.waitFor(() => expect(app.texts.get("body")).toBe("• Leads the buying team.\n• Wants a pilot before the renewal."));
    expect([app.texts.get("status"), app.texts.get("hint"), app.texts.get("card1")]).toEqual(["Explore", "Tap back", ""]);

    // The tiles are the renderer's frame for the same input: the still orb, its yaw held at the tap.
    app.setNow(4000);
    const vault = buildVault(VAULT_MESSAGE);
    let ex = openExplore("Sarah Chen", GRAPH, 0, 1);
    ex = exploreStep(ex, "down", 2.5).explore!;
    ex = exploreStep(ex, "tap", 3.5).explore!;
    ex = detailArrived(ex, detail, 3.5).explore;
    const state: HudState = { ...initialState(), mode: "listening", vault, explore: ex };
    const at = new Date();
    const s = screen(state, at, { ...idleEnv(at), t: 4, clock: clockText(at) });
    expect(s.body.content).toBe(app.texts.get("body"));
    const canvas = lensCanvas();
    drawLens(canvas, s.lens, 4);
    await vi.waitFor(() => expect(differing(lens(app.tiles), calibrate(canvas.pixels))).toBe(0), { timeout: 4000 });

    // A double tap in Detail goes back one level, never to the exit dialog.
    app.double();
    await vi.waitFor(() => expect(app.texts.get("hint")).toBe("Swipe next  ·  Tap open  ·  Double tap close"));
    expect(app.texts.get("card1")).toBe("Northwind renewal");
    expect(app.exits).toEqual([]);

    // An answer that comes during Explore waits.
    app.send({ type: "thinking", id: 1 });
    app.send({ type: "answer_start", id: 1, question: "When is the renewal?", notes: [] });
    app.send({ type: "answer_delta", id: 1, text: "- The renewal is due in March." });
    app.send({ type: "answer_done", id: 1 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect([app.texts.get("status"), app.texts.get("body")]).toEqual(["Explore", ""]);

    // Double tap at the top level closes Explore: the answer shows. The next double tap clears it, and the one after opens the exit dialog.
    app.double();
    await vi.waitFor(() => expect(app.texts.get("status")).toBe("Answer"));
    expect(app.texts.get("body")).toBe("• The renewal is due in March.");
    expect(app.exits).toEqual([]);
    app.double();
    await vi.waitFor(() => expect(app.texts.get("status")).toBe("Listening"));
    expect(app.exits).toEqual([]);
    app.double();
    expect(app.exits).toEqual([1]);
  });

  it("closes Detail with the failure toast when recall_detail has no lines", async () => {
    const app = await bootLive();
    app.send({ type: "status", text: "Listening…" });
    app.send(VAULT_MESSAGE);
    app.send({ type: "recall", name: "Sarah Chen", facts: FACTS, id: 11, card: CARD, graph: GRAPH });
    await vi.waitFor(() => expect(app.texts.get("status")).toBe("Recall  ·  Swipe to explore"));
    app.setNow(1000);
    app.down();
    app.tap();
    await vi.waitFor(() => expect(app.texts.get("status")).toBe("Explore  ·  Loading…"));
    expect(app.sent).toContainEqual({ type: "recall_open", name: "Sarah Chen", id: "d4e5f6" });
    app.send({ type: "recall_detail", name: "Sarah Chen", id: "d4e5f6", lines: [] });
    await vi.waitFor(() => expect(app.texts.get("status")).toBe("Links failed  ·  Sarah Chen"));
    expect([app.texts.get("question"), app.texts.get("card1")]).toEqual(["", "Pricing plan"]);
  });

  it("opens Explore from the cue's two text lines when there is no vault graph, and draws the ego graph", async () => {
    const app = await bootLive();
    app.send({ type: "status", text: "Listening…" });
    app.send({ type: "recall", name: "Sarah Chen", facts: FACTS, card: CARD, graph: GRAPH });
    // No vault graph: the cue takes the question place, as before.
    await vi.waitFor(() => expect(app.texts.get("question")).toContain("SARAH CHEN"));
    expect(app.texts.get("status")).toBe("Listening");
    app.setNow(1000);
    app.down();
    await vi.waitFor(() => expect(app.texts.get("status")).toBe("Explore"));
    expect([app.texts.get("question"), app.texts.get("card1")]).toEqual(["", "Pricing plan"]);
    app.setNow(3000);
    await vi.waitFor(() => expect(app.texts.get("hint")).toBe("Swipe next  ·  Tap open  ·  Double tap close"), { timeout: 3000 });
    // The tiles are the renderer's frame for the same input: the ego graph needs no vault graph.
    const state: HudState = { ...initialState(), mode: "listening", explore: openExplore("Sarah Chen", GRAPH, null, 1) };
    const at = new Date();
    const s = screen(state, at, { ...idleEnv(at), t: 3, clock: clockText(at) });
    const canvas = lensCanvas();
    drawLens(canvas, s.lens, 3);
    await vi.waitFor(() => expect(differing(lens(app.tiles), calibrate(canvas.pixels))).toBe(0), { timeout: 4000 });
  });

  it("holds a cue that comes while thinking, shows the Recall view when listening returns, and opens Explore from it", async () => {
    const app = await bootLive();
    app.send({ type: "status", text: "Listening…" });
    app.send(VAULT_MESSAGE);
    app.send({ type: "thinking", id: 1 });
    app.send({ type: "recall", name: "Sarah Chen", facts: FACTS, id: 11, card: CARD, graph: GRAPH });
    await vi.waitFor(() => expect(app.texts.get("status")).toBe("Thinking"));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(app.texts.get("card1")).toBe("");
    app.send({ type: "answer_none", id: 1 });
    await vi.waitFor(() => expect(app.texts.get("status")).toBe("Recall  ·  Swipe to explore"));
    expect(app.texts.get("card1")).toBe("Head of procurement");
    app.setNow(1000);
    app.down();
    await vi.waitFor(() => expect(app.texts.get("status")).toBe("Explore"));
    expect(app.texts.get("card1")).toBe("Pricing plan");
  });
});
