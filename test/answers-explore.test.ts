import { describe, expect, it } from "vitest";
import { lensCanvas } from "../src/core/board";
import type { RecallGraph } from "../src/core/protocol";
import { LINE, textWidth } from "../src/core/text";
import { SARAH, boardEnv, boardVault } from "../src/answers/demo";
import { DETAIL_WAIT_S, IDLE_S, detailPages, detailTimedOut, entrance, exploreData, exploreStep, face, moving, openExplore, yawAt } from "../src/answers/explore";
import { drawLens, lensFps } from "../src/answers/lens";
import { TEXT_BOXES } from "../src/answers/pages";
import { acceptCue, cueRoom, exploreDetail, exploreGesture, exploreWaited, initialState, screen, stepCue, type HudState, type Screen } from "../src/answers/view";
import { replay } from "./answerskit-explore";

/** Recall · Explore: its data, its clock and gestures, and the no-overlap rule in every state. */

const NOW = 1_700_000_000_000;
const vault = boardVault();

const graph = (connections: RecallGraph["connections"], extra: Partial<RecallGraph> = {}): RecallGraph => ({ id: "p", facts: ["Lead"], connections, total: connections.length, ...extra });
const link = (id: string, kind: RecallGraph["connections"][number]["kind"], strength = 10): RecallGraph["connections"][number] => ({ id, kind, title: `Note ${id}`, strength, about: [`About ${id}`] });

/** The recall view of Sarah on the lens, with or without her graph. */
function recallState(g?: RecallGraph): HudState {
  let state: HudState = { ...initialState(), mode: "listening", vault };
  state = { ...state, cue: acceptCue(null, { ...SARAH, facts: [...SARAH.facts], ...(g ? { graph: g } : {}) }, NOW) };
  return { ...state, cue: stepCue(state, NOW).cue };
}

describe("explore data", () => {
  it("shows the first 12 links of all six kinds in the server's order, counts by kind, and maps cross links by id", () => {
    const connections = [link("a", "meeting"), link("b", "chat"), link("c", "note"), ...Array.from({ length: 13 }, (_, i) => link(`x${i}`, i % 2 ? "daily" : "person"))];
    const d = exploreData("Sarah Chen", graph(connections, { links: [["a", "x0"], ["a", "b"], ["x12", "x1"], ["x0", "x0"]] }));
    expect(d.links.map((l) => l.id)).toEqual(["a", "b", "c", ...Array.from({ length: 9 }, (_, i) => `x${i}`)]);
    expect(d.links.map((l) => l.kind).slice(0, 3)).toEqual(["meeting", "chat", "note"]);
    // Counted from the whole list when the server sends no counts.
    expect(d.counts).toEqual({ meeting: 1, project: 0, person: 7, chat: 1, daily: 6, note: 1 });
    expect(d.cross).toEqual([[0, 3], [0, 1]]);
    expect(exploreData("S", graph([link("a", "meeting")], { counts: { meeting: 4, chat: 2 } })).counts).toEqual({ meeting: 4, project: 0, person: 0, chat: 2, daily: 0, note: 0 });
  });

  it("places a link by the server's weight, else by strength as a share of 100", () => {
    const d = exploreData("S", graph([{ ...link("a", "chat", 3), weight: 1 }, { ...link("b", "note", 30), weight: 0.25 }]));
    expect(d.links.map((l) => l.strength)).toEqual([1, 0.25]);
  });

  it("reads strength as a share of 100, so a stronger link sits closer to the person", () => {
    const d = exploreData("S", graph([link("a", "meeting", 95), link("b", "meeting", 20), link("c", "meeting", 400)]));
    expect(d.links.map((l) => l.strength)).toEqual([0.95, 0.2, 1]);
    const r = d.points.map((p) => Math.hypot(...p));
    expect(r[0]).toBeCloseTo(0.62 + 0.38 * 0.05, 9);
    expect(r[1]).toBeCloseTo(0.62 + 0.38 * 0.8, 9);
    expect(r[2]).toBeCloseTo(0.62, 9);
  });

  it("pages Detail: bullets, a line in lower case hangs under the one before, 5 lines a page, at most 6 pages", () => {
    expect(detailPages(["Wants the deck by 20 Nov, before", "the board meets.", "Asked for two options."])).toEqual(["• Wants the deck by 20 Nov, before\n   the board meets.\n• Asked for two options."]);
    const pages = detailPages(Array.from({ length: 40 }, (_, i) => `Line ${i}`));
    expect(pages).toHaveLength(6);
    expect(pages[0]!.split("\n")).toHaveLength(5);
  });
});

describe("explore clock and gestures", () => {
  const g = graph([link("a", "meeting"), link("b", "project"), link("c", "person")]);

  it("turns at 0.12 rad/s, and stops 20 s after the last gesture; a gesture that changes nothing keeps it turning without a jump", () => {
    const ex = openExplore("S", g, 0, 5);
    expect(yawAt(ex.motion, 7)).toBeCloseTo(face(ex.data, 0) + 0.12 * 7, 12);
    expect(moving(ex, 5 + IDLE_S - 0.1)).toBe(true);
    expect(moving(ex, 5 + IDLE_S + 0.1)).toBe(false);
    expect(yawAt(ex.motion, 60)).toBe(yawAt(ex.motion, 5 + IDLE_S));
    // Swipe up on the first link at 40 s: the turn goes on from where it stopped.
    const on = exploreStep(ex, "up", 40).explore!;
    expect(on.sel).toBe(0);
    expect(yawAt(on.motion, 40)).toBeCloseTo(yawAt(ex.motion, 40), 12);
    expect(moving(on, 50)).toBe(true);
  });

  it("steps with a 600 ms ease the short way round, then holds still; stays on the first and the last link", () => {
    let ex = openExplore("S", g, 0, 0);
    ex = exploreStep(ex, "down", 2).explore!;
    expect(ex.sel).toBe(1);
    expect(moving(ex, 2.5)).toBe(true);
    expect(moving(ex, 2.7)).toBe(false);
    const held = yawAt(ex.motion, 2.7);
    expect(Math.abs(Math.atan2(Math.sin(held - face(ex.data, 1)), Math.cos(held - face(ex.data, 1))))).toBeLessThan(1e-3);
    expect(yawAt(ex.motion, 30)).toBe(held);
    ex = exploreStep(exploreStep(ex, "down", 3).explore!, "down", 3).explore!;
    expect(ex.sel).toBe(2);
    expect(exploreStep(openExplore("S", g, 0, 0), "up", 2).explore!.sel).toBe(0);
  });

  it("plays the entrance for 900 ms; any gesture ends it at once; with no links there is none", () => {
    const ex = openExplore("S", g, 0, 0);
    expect(entrance(ex, 0.45)).toBeCloseTo(0.5, 9);
    expect(entrance(ex, 0.9)).toBe(1);
    const skipped = exploreStep(ex, "down", 0.2).explore!;
    expect(entrance(skipped, 0.2)).toBe(1);
    expect(skipped.sel).toBe(1);
    expect(entrance(openExplore("S", graph([]), 0, 0), 0)).toBe(1);
  });

  it("only the recall view with a graph takes the swipe; swipe up there does nothing; tap and double tap stay as today", () => {
    expect(exploreGesture(recallState(), "down", 0, NOW)).toBeNull();
    const state = recallState(g);
    expect(exploreGesture(state, "tap", 0, NOW)).toBeNull();
    expect(exploreGesture(state, "double", 0, NOW)).toBeNull();
    expect(exploreGesture(state, "up", 0, NOW)).toEqual({ state: {}, send: [] });
    const opened = exploreGesture(state, "down", 0, NOW)!;
    expect(opened.state.cue).toBeNull();
    expect(opened.send).toEqual([{ type: "recall_shown", name: "Sarah Chen" }]);
    expect(opened.state.explore?.focus).toBe(0);
    // Without the recall view on the lens (an answer is up): no Explore.
    expect(exploreGesture({ ...state, mode: "answer", answer: "x" }, "down", 0, NOW)).toBeNull();
  });

  it("holds new cues while Explore is open, and the screen stays Explore while an answer arrives", () => {
    const open = { ...recallState(g), ...exploreGesture(recallState(g), "down", 0, NOW)!.state } as HudState;
    expect(cueRoom(open, NOW, false)).toBe(false);
    const waiting = { ...open, cue: acceptCue(null, { name: "Tom Baker", facts: ["x"] }, NOW) };
    expect(stepCue(waiting, NOW + 1000).cue?.shownAt).toBeNull();
    const answering: HudState = { ...open, mode: "answer", question: "Q", answer: "A", answeredAt: NOW };
    expect(screen(answering, new Date(NOW), boardEnv(1)).status.content).toBe("Explore");
    expect(screen({ ...answering, explore: null }, new Date(NOW), boardEnv(1)).status.content).toBe("Answer");
  });

  it("Detail: tap sends recall_open, waits at most 5 s, and back returns to the same selection", () => {
    const open = { ...recallState(g), ...exploreGesture(recallState(g), "down", 0, NOW)!.state } as HudState;
    const tapped = exploreGesture(open, "tap", 2, NOW)!;
    expect(tapped.send).toEqual([{ type: "recall_open", name: "Sarah Chen", id: "a" }]);
    expect(tapped.waitFor).toBe(2);
    const loading = { ...open, ...tapped.state } as HudState;
    expect(screen(loading, new Date(NOW), boardEnv(2)).status.content).toBe("Explore  ·  Loading…");
    expect(exploreWaited(loading, 2, 2 + DETAIL_WAIT_S)?.toast).toEqual({ text: "Links failed  ·  Sarah Chen", ms: 6000 });
    expect(detailTimedOut(loading.explore!, 1, 7)).toBeNull();
    const shown = { ...loading, ...exploreDetail(loading, { name: "Sarah Chen", id: "a", lines: ["One."] }, 2.5)!.state } as HudState;
    expect(exploreWaited(shown, 2, 7)).toBeNull();
    // A detail for another link is ignored.
    expect(exploreDetail(loading, { name: "Sarah Chen", id: "b", lines: ["x"] }, 2.5)!.state.explore).toBe(loading.explore);
    const back = exploreGesture(shown, "tap", 3, NOW)!.state.explore!;
    expect([back.detail, back.sel]).toEqual([null, 0]);
  });

  it("asks for frames only while the graph turns, eases or enters", () => {
    const fps = (state: HudState, t: number): number => lensFps(screen(state, new Date(NOW), boardEnv(t)).lens, { icon: false, meter: false });
    expect(fps(replay("explore", 3.3), 3.3)).toBe(2);
    expect(fps(replay("explore-step", 3.3), 3.3)).toBe(0);
    expect(fps(replay("explore-step", 2.4), 2.4)).toBe(2);
    expect(fps(replay("explore-detail", 3.3), 3.3)).toBe(0);
    expect(fps(replay("explore-empty", 3.3), 3.3)).toBe(0);
  });
});

describe("explore: no raster pixel under a glasses-text line", () => {
  function overlaps(s: Screen, t: number): string[] {
    const canvas = lensCanvas();
    drawLens(canvas, s.lens, t);
    const cells = { status: s.status, question: s.question, body: s.body, hint: s.hint, card1: s.card[0], card2: s.card[1], card3: s.card[2], card4: s.card[3] };
    const out: string[] = [];
    for (const box of TEXT_BOXES) {
      cells[box.name as keyof typeof cells].content.split("\n").forEach((line, i) => {
        if (line.trim() === "") return;
        const y0 = box.y + LINE * i;
        const x1 = Math.min(576, box.x + textWidth(line));
        let n = 0;
        for (let y = y0; y < Math.min(288, y0 + LINE); y++) for (let x = box.x; x < x1; x++) if ((canvas.pixels[y * 576 + x] ?? 0) > 0) n++;
        if (n) out.push(`${box.name} line ${i} "${line}": ${n}`);
      });
    }
    return out;
  }

  const SCENES = ["explore", "explore-enter", "explore-step", "explore-detail", "explore-one", "explore-long", "explore-empty", "explore-kinds"];
  for (const name of SCENES) {
    it(`${name}, through its entrance and steps`, () => {
      for (let t = -1; t <= 8; t += 0.15) {
        const at = Math.round(t * 100) / 100;
        expect(overlaps(screen(replay(name, at), new Date(NOW + at * 1000), boardEnv(at)), at), `${name} at ${at}`).toEqual([]);
      }
    });
  }

  it("Detail while its lines load", () => {
    const state = replay("explore", 1);
    const loading = { ...state, ...exploreGesture(state, "tap", 1, NOW)!.state } as HudState;
    const s = screen(loading, new Date(NOW), boardEnv(1.2));
    expect(s.status.content).toBe("Explore  ·  Loading…");
    expect(overlaps(s, 1.2)).toEqual([]);
  });
});
