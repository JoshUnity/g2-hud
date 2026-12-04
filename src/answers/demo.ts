import { meterLevels } from "../core/board";
import type { RecallGraph, ServerMessage } from "../core/protocol";
import { clockText } from "../core/text";
import type { Gesture, Kind } from "./explore";
import { boardColumns } from "./ribbon";
import { buildVault, type Vault, type VaultMessage, type VaultNode } from "./vault";
import type { Env, HudCue, HudState } from "./view";

/**
 * Fixed scenes without the server or microphone, for design work:
 * open http://localhost:5173/apps/answers/?demo=answer in the simulator (add &intro=0 to skip the intro).
 * Scenes: idle, speaking, thinking, answer, long, sources, paused, saved, error, recall, cue, profile, and Recall · Explore:
 * explore, explore-enter, explore-step, explore-detail, explore-one, explore-long, explore-empty, explore-kinds.
 * The content is the board's (`test/board/hud.cjs`): its vault, its names, its answer and its numbers.
 */

/** The board's random generator (mulberry32), with its own state. */
function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The board's `VG`: 40 nodes and their links, made by the board's own generator (same seed, same code). */
export function boardVault(): Vault {
  const r = rng(7);
  const points: [number, number, number][] = [[0.08, 0.04, -0.12], [0.5, 0.34, -0.3], [-0.2, 0.55, 0.15], [0.3, -0.45, -0.38]];
  const links: [number, number][] = [[0, 1], [0, 2], [0, 3]];
  const centres: [number, number, number][] = [[0.62, 0.2, 0.32], [-0.62, 0.3, -0.2], [0, -0.62, 0.46], [-0.22, 0.1, -0.72], [0.3, 0.72, -0.1]];
  for (let i = 4; i < 40; i++) {
    const c = centres[i % 5] ?? [0, 0, 0];
    points.push([c[0] + (r() - 0.5) * 0.72, c[1] + (r() - 0.5) * 0.72, c[2] + (r() - 0.5) * 0.72]);
  }
  for (let i = 4; i < points.length; i++) {
    let best = 0;
    let bd = 9;
    for (let j = 0; j < i; j++) {
      const a = points[i] ?? [0, 0, 0];
      const b = points[j] ?? [0, 0, 0];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      if (d < bd) {
        bd = d;
        best = j;
      }
    }
    links.push([i, best]);
    if (r() < 0.4) links.push([i, Math.floor(r() * i)]);
  }
  const titles = ["Sarah Chen", "Pricing plan", "Northwind", "Atlas migration"];
  const nodes: VaultNode[] = points.map((_, i) => ({ id: i, title: titles[i] ?? `Note ${i}`, kind: i === 0 || i === 2 ? "person" : "topic" }));
  return { nodes, graph: { points, links }, people: nodes.filter((n) => n.kind === "person").length, total: { notes: 214, people: 11 } };
}

export const SARAH: Pick<HudCue, "name" | "facts" | "id" | "card"> = {
  name: "Sarah Chen",
  id: 0,
  facts: ["12 Nov  ·  Pricing plan with Sarah", "Open: Send the deck", "Head of procurement, Northwind."],
  card: { lead: "Head of procurement, Northwind", met: 4, seen: "12 Nov", last: "12 Nov  ·  Pricing plan", open: "Send the deck" },
};

/** The card the server makes for a looked-up person (server/lookup.ts, `profileCue`). */
export const WEB_PROFILE: typeof SARAH = {
  name: "Sarah Chen",
  id: 0,
  facts: ["Head of procurement, Northwind", "14 Mar 1988  ·  age 38", "Pisces  ·  Earth Dragon  ·  Life path 7"],
  card: { lead: "Head of procurement, Northwind", seen: "1 DEC", last: "14 Mar 1988  ·  age 38", open: "Pisces  ·  Earth Dragon  ·  Life path 7", labels: { seen: "WEB", last: "BORN", open: "SIGNS" } },
};

const ANSWER = "- Mostly the route planner app at Acme Freight.\n- This week: faster stock lookups from depot records.\n- Happy to show you a demo later.";
const QUESTION = "So what are you working on these days?";

/** The time of day on the board's clock: the lens draws it with the same code as a real time. */
const BOARD_TIME = new Date(2026, 10, 25, 18, 16);

/** The board's values for the changing parts, at time `t`: its clock, its meter, its ribbon. */
export function boardEnv(t: number): Env {
  return { t, clock: clockText(BOARD_TIME), meter: meterLevels(t), columns: boardColumns(t), open: null, entrance: 1, since: 0, level: 0 };
}

/** A scene's input: raw state (question, answer, notes), and flags that ask the page to feed messages (the recall cue, the saved status) the way the server does. */
export function scene(name: string, now: number): { state: Partial<HudState>; voice: boolean; vault: boolean; cue: boolean; cueData?: typeof SARAH; saved?: boolean; script?: DemoScript } {
  const base = { voice: false, vault: true, cue: false };
  const script = EXPLORE_SCRIPTS[name];
  if (script) return { ...base, state: { mode: "listening" }, script };
  switch (name) {
    // The store build: the vault is the engine's own graph (laid out by the page), not the board's.
    case "store-answer": {
      const first = STORE_ANSWERS[0]!;
      return { ...base, vault: false, state: { mode: "answer", answeredAt: now, question: first.question, answer: first.answer, notes: [], vault: buildVault(STORE_GRAPH) } };
    }
    case "store-notes": {
      const last = STORE_ANSWERS[1]!;
      return { ...base, vault: false, state: { mode: "answer", answeredAt: now, question: last.question, answer: last.answer, notes: [...(last.notes ?? [])], vault: buildVault(STORE_GRAPH) } };
    }
    case "store-recall":
      return { ...base, vault: false, cue: true, cueData: STORE_CUE, state: { mode: "listening", vault: buildVault(STORE_GRAPH) } };
    case "speaking":
      return { ...base, state: { mode: "listening" }, voice: true };
    case "thinking":
      return { ...base, state: { mode: "thinking", question: "What would it cost to run this for the whole team?" } };
    case "paused":
      return { ...base, state: { mode: "paused" } };
    case "answer":
      return { ...base, state: { mode: "answer", answeredAt: now, question: QUESTION, answer: ANSWER } };
    case "sources":
      // The board's answer: three notes of the board's vault, so the orb is lit at nodes 0, 1 and 3.
      return {
        ...base,
        state: { mode: "answer", answeredAt: now, question: QUESTION, answer: ANSWER, notes: ["Sarah Chen", "Pricing plan", "Atlas migration"] },
      };
    case "long":
      return {
        ...base,
        state: {
          mode: "answer",
          answeredAt: now,
          question: "Can you walk me through what happens when a depot closes in the middle of a delivery shift?",
          answer:
            "- Open stops move to the nearest depot that still has the parts in stock.\n- Drivers get the new route on their phone in a minute.\n- Stops it cannot reach today move to tomorrow.\n- Dispatch sees every change on the live map.\n- Customers get a text with their new delivery window before noon.\n- I can show you a replay of last week's closure.",
          follow: false,
          page: 0,
        },
      };
    case "saved":
      return { ...base, state: { mode: "listening" }, saved: true };
    case "error":
      return { ...base, state: { mode: "error", error: "Speech-to-text is not running. Start everything with npm run dev." } };
    case "recall":
      return { ...base, state: { mode: "listening" }, cue: true };
    case "profile":
      // A web profile from "look up <name>": the recall view with the web labels.
      return { ...base, state: { mode: "listening" }, cue: true, cueData: WEB_PROFILE };
    case "cue":
      // No graph: the cue has no node, so it shows as two lines in the question place.
      return { vault: false, voice: false, cue: true, state: { mode: "listening" } };
    default:
      return { ...base, state: { mode: "listening" } };
  }
}

/** A made-up voice, for the "speaking" scene: 4 s of speech with syllables, then a pause. */
export function fakeLevel(ms: number): number {
  if (ms % 6000 > 4200) return 0;
  return 0.35 + 0.65 * Math.abs(Math.sin(ms / 130)) * (0.6 + 0.4 * Math.sin(ms / 700));
}

/**
 * Scenes of the store build (`store-answer`, `store-recall`, `store-notes`): the messages the in-page Answers engine
 * (src/store/answers.ts) sends with a notes repository on GitHub, recorded from the real engine with pretend services
 * (test/answerskit.ts): the vault graph, a recall cue, and two answers (the second one names the notes behind it).
 * The people, projects and meetings are made up.
 */
const STORE_GRAPH: VaultMessage = {
  nodes: [
    { id: 0, title: "Daniel Reyes", kind: "person" },
    { id: 1, title: "Maya Okafor", kind: "person" },
    { id: 2, title: "Priya Nair", kind: "person" },
    { id: 3, title: "Tom Becker", kind: "person" },
    { id: 4, title: "Cargo bike site", kind: "topic" },
    { id: 5, title: "Harbor app", kind: "topic" },
    { id: 6, title: "Menu redesign", kind: "topic" },
    { id: 7, title: "Menu review", kind: "meeting" },
    { id: 8, title: "Harbor kickoff", kind: "meeting" },
    { id: 9, title: "Bike site call", kind: "meeting" },
  ],
  links: [[0, 7], [1, 7], [2, 8], [3, 9], [4, 9], [5, 8], [6, 7]],
  total: { notes: 10, people: 4 },
};

const STORE_CUE: typeof SARAH = {
  name: "Maya Okafor",
  facts: ["12 Nov  ·  Menu review", "Open: Send the final menu files", "Head of operations, Brightside Coffee."],
  id: 1,
  card: { lead: "Head of operations, Brightside Coffee.", met: 1, seen: "12 Nov", last: "12 Nov  ·  Menu review", open: "Send the final menu files" },
};

const STORE_ANSWERS: { question: string; answer: string; notes?: string[] }[] = [
  {
    question: "What is a good size for a small team workshop?",
    answer: "- Six to eight people works best.\n- Everyone gets time to talk.\n- Split into pairs for the exercises.",
  },
  {
    question: "Did Maya Okafor approve the menu layout?",
    answer: "- Yes, Maya approved the menu layout on 12 Nov.\n- Launch is planned for 12 March.\n- You still owe her the final menu files.",
    notes: ["Menu review", "Maya Okafor"],
  },
];

// ---- Recall · Explore --------------------------------------------------------------------------------------------

/**
 * A demo input at board time `at` (seconds): a protocol message as the server sends it, or a gesture as the glasses
 * send it. The page feeds both through its one live path.
 */
export type DemoInput = { at: number; message?: ServerMessage; gesture?: Gesture };
/**
 * A scene played as input. The lens clock runs `lead` seconds behind the page, so the set-up (a cue, the swipe that
 * opens Explore) happens before board time 0. `inputs(from, to)`: the inputs with from < at <= to, in order.
 */
export type DemoScript = { lead: number; inputs: (from: number, to: number) => DemoInput[] };

type Row = [id: string, kind: Kind, when: string, title: string, about: string, strength: number];
/** The board's sample links of Sarah Chen (`XP`): strength is the board's share times 100, as the server counts it. */
const XP_ROWS: Row[] = [
  ["c0", "meeting", "12 Nov", "Pricing plan", "Wants the deck by 20 Nov.", 95],
  ["c1", "project", "10 Nov", "Northwind renewal", "Leads the buying team.", 90],
  ["c2", "project", "3 Nov", "Atlas migration", "Signs off the budget.", 80],
  ["c3", "meeting", "28 Oct", "Atlas kickoff", "Wants a weekly status email.", 75],
  ["c4", "person", "21 Oct", "Tom Baker", "Her deputy. Runs contracts.", 70],
  ["c5", "daily", "15 Oct", "Tuesday 15 Oct", "Moves to Berlin in May.", 50],
  ["c6", "meeting", "2 Oct", "Quarterly review", "Pushed back on the price rise.", 60],
  ["c7", "person", "30 Sep", "Priya Shah", "Introduced us at the summit.", 45],
  ["c8", "daily", "18 Sep", "Wednesday 18 Sep", "Sent her the case study.", 30],
  ["c9", "project", "9 Sep", "Supplier portal", "Wants single sign-on first.", 40],
  ["c10", "meeting", "22 Aug", "Intro call", "Prefers short decks.", 35],
  ["c11", "person", "14 Aug", "Lena Ortiz", "Her manager until 2024.", 20],
];
/** The board's cross links (`XP.L`), by id. */
const XP_LINKS: [string, string][] = [["c0", "c1"], ["c0", "c4"], ["c2", "c3"], ["c1", "c6"], ["c7", "c10"], ["c2", "c9"]];

const connection = ([id, kind, when, title, about, strength]: Row): RecallGraph["connections"][number] => ({ id, kind, when, title, about: [about], strength });

/** Sarah Chen's graph: 12 links shown of 19 (4 meetings, 3 projects, 5 people, 7 daily notes). */
const XP_GRAPH: RecallGraph = {
  id: "p0",
  facts: ["Head of procurement, Northwind"],
  connections: XP_ROWS.map(connection),
  total: 19,
  counts: { meeting: 4, project: 3, person: 5, daily: 7 },
  links: XP_LINKS,
};
/** One link (`X1`). */
const X1_GRAPH: RecallGraph = { id: "p0", facts: XP_GRAPH.facts, connections: [connection(XP_ROWS[0]!)], total: 1, counts: { meeting: 1 } };
/**
 * A long name and a long title (`XL`): 9 links of 23. The title is cut to 40 characters, as the server cuts it
 * (`TITLE_CHARS`); the card cuts it again to 272 px.
 */
const XL_NAME = "Alexandra Konstantinidou";
const XL_ROWS: Row[] = [["c12", "meeting", "4 Dec", "Quarterly business review and renewal p…", "Asked us to halve the onboarding time before the next renewal.", 90], ...XP_ROWS.slice(1, 9)];
const XL_GRAPH: RecallGraph = {
  id: "p1",
  facts: ["Head of procurement, Northwind"],
  connections: XL_ROWS.map(connection),
  total: 23,
  counts: { meeting: 6, project: 2, person: 4, daily: 11 },
  links: XP_LINKS.map(([a, b]) => [a === "c0" ? "c12" : a, b === "c0" ? "c12" : b]),
};
/** All six kinds (`X6`): a chat first, so its ring is the selection; 9 links of 27. */
const X6_ROWS: Row[] = [
  ["k0", "chat", "14 Nov", "Chat about pricing", "Asked for the price list again.", 90],
  ["k1", "meeting", "12 Nov", "Pricing plan", "Wants the deck by 20 Nov.", 95],
  ["k2", "project", "10 Nov", "Northwind renewal", "Leads the buying team.", 85],
  ["k3", "note", "6 Nov", "Procurement notes", "Approves orders over 50k.", 60],
  ["k4", "person", "21 Oct", "Tom Baker", "Her deputy. Runs contracts.", 70],
  ["k5", "daily", "15 Oct", "Tuesday 15 Oct", "Moves to Berlin in May.", 50],
  ["k6", "chat", "9 Oct", "Chat about the pilot", "Liked the pilot results.", 45],
  ["k7", "meeting", "2 Oct", "Quarterly review", "Pushed back on the price rise.", 55],
  ["k8", "note", "30 Sep", "Supplier shortlist", "Put us on the shortlist.", 30],
];
const X6_GRAPH: RecallGraph = {
  id: "p0",
  facts: ["Head of procurement, Northwind"],
  connections: X6_ROWS.map(connection),
  total: 27,
  counts: { meeting: 4, project: 3, person: 5, chat: 6, daily: 7, note: 2 },
  links: [["k0", "k1"], ["k1", "k2"], ["k3", "k7"], ["k0", "k6"]],
};
/** No links yet (`X0`). */
const X0_GRAPH: RecallGraph = { id: "p0", facts: XP_GRAPH.facts, connections: [], total: 0 };

/** The lines of "Pricing plan" that are about Sarah: two pages of Detail. */
export const PRICING_DETAIL: Extract<ServerMessage, { type: "recall_detail" }> = {
  type: "recall_detail",
  name: "Sarah Chen",
  id: "c0",
  title: "Pricing plan",
  lines: [
    // The board breaks this sentence by hand: a line in lower case goes on from the one before it.
    "Wants the deck by 20 Nov, before",
    "the board meets.",
    "Asked for two price options, not three.",
    "Worried about the cost of training.",
    "Liked the pilot results from Atlas.",
    "Will bring Tom Baker to the next call.",
    "Prefers one slide of numbers.",
  ],
};

const cueWith = (graph: RecallGraph, name = SARAH.name): ServerMessage => ({ type: "recall", ...SARAH, name, facts: [...SARAH.facts], graph });

/** Inputs at fixed times, plus inputs that repeat every `period` seconds from 0 (`each(k)` gives the k-th round's). */
function script(lead: number, once: DemoInput[], period: number, each: (k: number) => DemoInput[]): DemoScript {
  return {
    lead,
    inputs: (from, to) => {
      const out = once.filter((input) => input.at > from && input.at <= to);
      // A round's inputs may come up to one period before its start (a cue sent ahead).
      for (let k = Math.max(0, Math.floor(from / period)); (k - 1) * period <= to; k++) out.push(...each(k).filter((input) => input.at > from && input.at <= to));
      return out.sort((a, b) => a.at - b.at);
    },
  };
}

const swipes = (at: number, gesture: Gesture, n: number): DemoInput[] => Array.from({ length: n }, () => ({ at, gesture }));

/**
 * The board's explore scenes as input. Still views: the cue, then the swipe that opens Explore, done before board
 * time 0; every 10 s a swipe up on the first link (it changes nothing) keeps the graph turning, as the board's does.
 */
function stillScript(graph: RecallGraph, name?: string): DemoScript {
  return script(3, [{ at: -2.5, message: cueWith(graph, name) }, { at: -2, gesture: "down" }], 10, (k) => (k > 0 ? [{ at: 10 * k, gesture: "up" }] : []));
}

const EXPLORE_SCRIPTS: Record<string, DemoScript> = {
  explore: stillScript(XP_GRAPH),
  "explore-one": stillScript(X1_GRAPH),
  "explore-long": stillScript(XL_GRAPH, XL_NAME),
  "explore-empty": stillScript(X0_GRAPH),
  "explore-kinds": stillScript(X6_GRAPH),
  // Every 3.6 s: the recall view, the swipe at 0.6 s, the 900 ms entrance, then the top level; a double tap closes it and the next cue (sent while Explore was open) shows.
  "explore-enter": script(2, [{ at: -1.5, message: cueWith(XP_GRAPH) }], 3.6, (k) => [
    ...(k > 0 ? [{ at: 3.6 * k - 1, message: cueWith(XP_GRAPH) }, { at: 3.6 * k, gesture: "double" as const }] : []),
    { at: 3.6 * k + 0.6, gesture: "down" },
  ]),
  // Every 2.2 s the next link, ranks 1 to 5, then back to the first.
  "explore-step": script(3, [{ at: -2.8, message: cueWith(XP_GRAPH) }, { at: -2.3, gesture: "down" }, ...swipes(-1.3, "down", 4)], 2.2, (k) =>
    k % 5 === 0 ? swipes(2.2 * k, "up", 4) : swipes(2.2 * k, "down", 1),
  ),
  // The first link opened at board time 0; the server's lines come at once.
  "explore-detail": script(3, [{ at: -2.5, message: cueWith(XP_GRAPH) }, { at: -2, gesture: "down" }, { at: 0, gesture: "tap" }, { at: 0, message: PRICING_DETAIL }], 1e9, () => []),
};
