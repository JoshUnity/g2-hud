import type { RecallGraph } from "../core/protocol";
import { textWidth, wrapPx } from "../core/text";
import type { Vec3 } from "../core/three";

/**
 * Recall · Explore: one person's own graph, the person at the centre and the notes they share with them
 * (docs/phosphor/specs/answers-explore.md). This file holds the data and the state, in the lens's own clock
 * (seconds, `Env.t`); view.ts turns them into the screen and lens.ts draws them as the board's `ego`, `xorb`
 * and `xcard` do (`test/board/hud.cjs`).
 */

/** The six kinds, in the board's order (`XO`): meeting, project, person, chat, daily note, note. Each has its own mark. */
export const KINDS = ["meeting", "project", "person", "chat", "daily", "note"] as const;
export type Kind = (typeof KINDS)[number];
/** The micro caps of a kind: singular and plural. */
export const KIND_WORDS: Record<Kind, [string, string]> = {
  meeting: ["MEETING", "MEETINGS"],
  project: ["PROJECT", "PROJECTS"],
  person: ["PERSON", "PEOPLE"],
  chat: ["CHAT", "CHATS"],
  daily: ["DAILY NOTE", "DAILY NOTES"],
  note: ["NOTE", "NOTES"],
};

/** At most this many links are drawn. */
export const MAX_SHOWN = 12;
/** The entrance: 900 ms, once per open. */
export const EXPLORE_ENTRANCE_S = 0.9;
/** The turn, in radians a second. */
export const TURN = 0.12;
/** The turn stops after this long with no gesture. */
export const IDLE_S = 20;
/** A step eases the yaw to the new selection over 600 ms. */
export const EASE_S = 0.6;
/** Detail: lines a page, the width they wrap at, and the most pages. */
export const DETAIL_LINES = 5;
export const DETAIL_WIDTH = 440;
export const DETAIL_PAGES = 6;
/** Detail waits this long for `recall_detail`. */
export const DETAIL_WAIT_S = 5;
/** The board's full turn, as the board writes it (not 2 pi): the short way round, and the node azimuths. */
const TURN_ROUND = 6.283;

export type ExploreLink = { id: string; kind: Kind; title: string; when: string; about: string; strength: number };

export type ExploreData = {
  /** The person's name, as the cue has it. */
  name: string;
  /** The shown links, in rank order (the server's). */
  links: ExploreLink[];
  /** The 3D place of each shown link, round the person at the origin. */
  points: Vec3[];
  /** Pairs of shown links that link each other, in drawing order. */
  cross: [number, number][];
  /** Links by kind, of all links (not only the shown ones). */
  counts: Record<Kind, number>;
};

const isKind = (kind: string): kind is Kind => (KINDS as readonly string[]).includes(kind);

/**
 * The board's `xpos`: sort the links by kind, then by rank. The k-th of n sits at azimuth k / n x 2 pi + 0.4,
 * elevation 0, 0.72 or -0.66, and radius 0.62 + 0.38 x (1 - strength), so a stronger link sits closer.
 */
export function explorePoints(links: readonly { kind: Kind; strength: number }[]): Vec3[] {
  const n = links.length;
  const order = links.map((_, i) => i).sort((a, b) => KINDS.indexOf(links[a]!.kind) - KINDS.indexOf(links[b]!.kind) || a - b);
  const points: Vec3[] = [];
  order.forEach((i, k) => {
    const az = (k / n) * TURN_ROUND + 0.4;
    const el = [0, 0.72, -0.66][k % 3]!;
    const r = 0.62 + 0.38 * (1 - links[i]!.strength);
    points[i] = [r * Math.cos(el) * Math.sin(az), r * Math.sin(el), r * Math.cos(el) * Math.cos(az)];
  });
  return points;
}

/**
 * The person's graph from the cue: the first 12 links, in the server's rank order. A link sits by its `weight` (the
 * server's strength as a share of this graph); without one, the strength (1 to 999) is read as a share of 100.
 */
export function exploreData(name: string, graph: RecallGraph): ExploreData {
  const links: ExploreLink[] = [];
  for (const c of graph.connections) {
    if (!isKind(c.kind) || links.length >= MAX_SHOWN) continue;
    links.push({ id: c.id, kind: c.kind, title: c.title, when: c.when ?? "", about: c.about[0] ?? "", strength: c.weight ?? Math.max(0, Math.min(1, c.strength / 100)) });
  }
  const counts: Record<Kind, number> = { meeting: 0, project: 0, person: 0, chat: 0, daily: 0, note: 0 };
  for (const kind of KINDS) {
    if (graph.counts) counts[kind] = graph.counts[kind] ?? 0;
    else counts[kind] = graph.connections.filter((c) => c.kind === kind).length;
  }
  const index = new Map(links.map((link, i) => [link.id, i]));
  const cross: [number, number][] = [];
  for (const [a, b] of graph.links ?? []) {
    const i = index.get(a);
    const j = index.get(b);
    if (i !== undefined && j !== undefined && i !== j) cross.push([i, j]);
  }
  return { name, links, points: explorePoints(links), cross, counts };
}

/** The board's `xface`: the yaw that turns link `i` to the front right. */
export function face(data: ExploreData, i: number): number {
  const v = data.points[i];
  return v ? Math.PI * 0.62 - Math.atan2(v[0], v[2]) : 0;
}

/**
 * How the graph turns. `turn`: base + 0.12 x (t - since), until `until` (20 s after the last gesture), as the board
 * turns it (`face(sel) + 0.12 x t`). `ease`: a step, from `from` by `d` over 600 ms (smoothstep), then still;
 * `settled` is where the next step starts from once this one has ended (the board's `face` of the selection).
 */
export type Motion = { kind: "turn"; base: number; since: number; until: number } | { kind: "ease"; from: number; d: number; at: number; settled: number };

export type ExploreDetail = {
  id: string;
  title: string;
  /** The yaw at the tap: the orb holds it. */
  yaw: number;
  /** The graph was turning at the tap: it turns on after "back". */
  resume: boolean;
  askedAt: number;
  /** Null while the lines are on their way. */
  lines: string[] | null;
  page: number;
};

export type ExploreState = {
  data: ExploreData;
  sel: number;
  openedAt: number;
  /** A gesture ended the entrance. */
  skipped: boolean;
  motion: Motion;
  detail: ExploreDetail | null;
  /** The person's node in the vault graph: the entrance moves it to the hub. */
  focus: number | null;
};

export function openExplore(name: string, graph: RecallGraph, focus: number | null, t: number): ExploreState {
  const data = exploreData(name, graph);
  return { data, sel: 0, openedAt: t, skipped: false, motion: { kind: "turn", base: face(data, 0), since: 0, until: t + IDLE_S }, detail: null, focus };
}

const smooth = (u: number): number => u * u * (3 - 2 * u);

export function yawAt(motion: Motion, t: number): number {
  if (motion.kind === "turn") return motion.base + TURN * (Math.min(t, motion.until) - motion.since);
  const u = Math.min(1, (t - motion.at) / EASE_S);
  return motion.from + motion.d * smooth(u);
}

/** The graph moves at `t`: it turns, or a step eases it. */
export const moving = (ex: ExploreState, t: number): boolean =>
  ex.detail === null && ex.data.links.length > 0 && (ex.motion.kind === "turn" ? t < ex.motion.until : t - ex.motion.at < EASE_S);

/** The entrance, 0 to 1. With no links there is nothing to grow: it is over at once. */
export function entrance(ex: ExploreState, t: number): number {
  if (ex.skipped || ex.data.links.length === 0) return 1;
  return Math.max(0, Math.min(1, (t - ex.openedAt) / EXPLORE_ENTRANCE_S));
}

/** A gesture that changes nothing keeps the turn going: 20 s from now, without a jump. */
function keepTurning(motion: Motion, t: number): Motion {
  if (motion.kind !== "turn") return motion;
  if (t <= motion.until) return { ...motion, until: t + IDLE_S };
  return { kind: "turn", base: yawAt(motion, t), since: t, until: t + IDLE_S };
}

/** Selects link `to`: the yaw eases to it the short way round, from where the last step settled or from where it is now. */
function step(ex: ExploreState, to: number, t: number): ExploreState {
  const m = ex.motion;
  const from = m.kind === "ease" && t - m.at >= EASE_S ? m.settled : yawAt(m, t);
  const target = face(ex.data, to);
  let d = target - from;
  d -= Math.round(d / TURN_ROUND) * TURN_ROUND;
  return { ...ex, sel: to, motion: { kind: "ease", from, d, at: t, settled: target } };
}

export type Gesture = "tap" | "double" | "down" | "up";

/**
 * A gesture in Explore. `explore: null`: Explore closes. `open`: Detail of this link was asked for (send `recall_open`).
 * Any gesture ends the entrance at once.
 */
export function exploreStep(ex: ExploreState, g: Gesture, t: number): { explore: ExploreState | null; open?: string } {
  const now: ExploreState = entrance(ex, t) < 1 ? { ...ex, skipped: true } : ex;
  const n = now.data.links.length;
  const detail = now.detail;
  if (detail) {
    if (g === "tap" || g === "double") return { explore: closeDetail(now, t) };
    if (detail.lines === null) return { explore: now };
    const pages = detailPages(detail.lines).length;
    const page = g === "down" ? Math.min(pages - 1, detail.page + 1) : Math.max(0, detail.page - 1);
    return { explore: { ...now, detail: { ...detail, page } } };
  }
  if (g === "double") return { explore: null };
  if (g === "tap") {
    const link = now.data.links[now.sel];
    if (!link) return { explore: { ...now, motion: keepTurning(now.motion, t) } };
    const m = now.motion;
    const yaw = yawAt(m, t);
    return {
      explore: { ...now, detail: { id: link.id, title: link.title, yaw, resume: m.kind === "turn" && t < m.until, askedAt: t, lines: null, page: 0 } },
      open: link.id,
    };
  }
  const to = g === "down" ? Math.min(n - 1, now.sel + 1) : Math.max(0, now.sel - 1);
  if (n === 0 || to === now.sel) return { explore: { ...now, motion: keepTurning(now.motion, t) } };
  return { explore: step(now, to, t) };
}

/**
 * `recall_detail` for the open Detail. Lines go in; no lines (nothing more, or not found) is a failure: Detail
 * closes. Any other message leaves the state as it is.
 */
export function detailArrived(ex: ExploreState, message: { name: string; id: string; title?: string; lines: string[] }, t: number): { explore: ExploreState; failed: boolean } {
  const detail = ex.detail;
  if (!detail || detail.lines !== null || detail.id !== message.id || message.name !== ex.data.name) return { explore: ex, failed: false };
  const lines = message.lines.map((line) => line.trim()).filter((line) => line !== "");
  if (lines.length === 0) return { explore: closeDetail(ex, t), failed: true };
  return { explore: { ...ex, detail: { ...detail, title: message.title ?? detail.title, lines } }, failed: false };
}

/** Detail asked at `askedAt` still has no lines after 5 s: it closes. */
export function detailTimedOut(ex: ExploreState, askedAt: number, t: number): ExploreState | null {
  const detail = ex.detail;
  if (!detail || detail.lines !== null || detail.askedAt !== askedAt) return null;
  return closeDetail(ex, t);
}

/** Back from Detail to the top level, same selection: the graph turns on from the held yaw if it was turning, else it stays still. */
function closeDetail(ex: ExploreState, t: number): ExploreState {
  const detail = ex.detail;
  if (!detail) return ex;
  const motion: Motion = detail.resume
    ? { kind: "turn", base: detail.yaw, since: t, until: t + IDLE_S }
    : { kind: "ease", from: detail.yaw, d: 0, at: -Infinity, settled: detail.yaw };
  return { ...ex, detail: null, motion };
}

/** A line that starts in lower case goes on from the line before it. The server sends whole sentences, which start with a capital or a digit. */
const GOES_ON = /^[a-z]/;

/**
 * The detail lines as pages: each line a "• " bullet, wrapped at 440 px with a 3-space hang; a line that goes on from
 * the one before hangs under it with no bullet. 5 lines a page, at most 6 pages.
 */
export function detailPages(lines: string[] | null): string[] {
  if (!lines || lines.length === 0) return [""];
  const hang = " ".repeat(Math.ceil(textWidth("• ") / textWidth(" ")));
  const rows = lines.flatMap((line, i) => {
    const wrapped = wrapPx("• " + line, DETAIL_WIDTH);
    if (i > 0 && GOES_ON.test(line)) wrapped[0] = hang + (wrapped[0] ?? "").slice(2);
    return wrapped;
  });
  const pages: string[] = [];
  for (let i = 0; i < rows.length && pages.length < DETAIL_PAGES; i += DETAIL_LINES) pages.push(rows.slice(i, i + DETAIL_LINES).join("\n"));
  return pages;
}

/** The board's `fit`: cut with "…" until it fits, measuring the cut text with the ellipsis, then drop trailing space. */
export function fitBoard(text: string, maxPx: number): string {
  if (textWidth(text) <= maxPx) return text;
  let s = text;
  while (s.length > 1 && textWidth(s + "…") > maxPx) s = s.slice(0, -1);
  return s.replace(/\s+$/, "") + "…";
}

/** The first word of the name, for the empty card. */
export const firstName = (name: string): string => name.split(" ")[0] ?? name;
