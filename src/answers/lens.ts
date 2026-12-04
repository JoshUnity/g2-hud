import { LENS, drawHeader, drawMeter, drawPages } from "../core/board";
import type { IconGrid } from "../core/icon";
import { Canvas, lv } from "../core/pixels";
import { drawGraph, project, rotate, type Projected } from "../core/three";
import { KINDS, KIND_WORDS, type ExploreData, type ExploreLink, type Kind } from "./explore";
import type { Vault } from "./vault";

/**
 * The whole Answers lens as one raster, ported line by line from the board's engine (`test/board/hud.cjs`, the
 * `answers` screens `listening`, `recall` and `answer`, the helpers `hdr`, `meter`, `pages`, `graph` and
 * `vaultOpen`). Every coordinate, size and order of drawing is the board's. The glasses text is not here: it
 * sits in text containers (see view.ts and pages.ts).
 */

/** The ribbon has 73 columns, k = -36 to 36, on a 4 px pitch around x 288. */
export const RIBBON_HALF = 36;
export const RIBBON_COLUMNS = 2 * RIBBON_HALF + 1;

/** The recall view's graph: the person, the notes lit round them, and the card's data. */
export type RecallDraw = {
  vault: Vault;
  focus: number;
  /** Up to 3 linked nodes: lit and labelled. */
  linked: number[];
  name: string;
  /** "SEEN 12 NOV" at the right of the card's top row, or absent. */
  seen: string | null;
  /** The card's labels for the lines under the name: present when that line is. */
  hasLast: boolean;
  hasOpen: boolean;
  /** Other micro caps than the board's "SEEN", "LAST MEETING" and "OPEN" (a web profile). */
  labels?: { title?: string; seen?: string; last?: string; open?: string };
  /** The entrance, 0 to 1 (1 is the board's picture). */
  entrance: number;
};

/** Recall · Explore: the person's own graph, or one link's Detail with the still orb. */
export type ExploreDraw = {
  data: ExploreData;
  sel: number;
  /** The yaw of the graph (Detail: the yaw held at the tap). */
  yaw: number;
  /** The entrance, 0 to 1 (1: over). */
  entrance: number;
  /** The vault and the person's node in it, for the entrance's first phase. */
  vault: Vault | null;
  focus: number | null;
  /** Detail: the still orb and its caption in place of the graph and the card. */
  detail: boolean;
  /** The graph turns, eases or enters: it needs frames. */
  moving: boolean;
};

/** The source orb of an answer. */
export type SourcesDraw = { vault: Vault; lit: number[]; count: number; titles: string[] };

export type LensModel = {
  /** The pixel clock at the right of the header, "18:16". */
  clock: string;
  /** The 12 x 12 icon with `#` lit, `+` dim. */
  icon: IconGrid;
  /** The five meter levels 0 to 1, or null when the meter is not shown. */
  meter: readonly number[] | null;
  view: "listening" | "recall" | "answer" | "explore" | "plain";
  /** Listening: the ribbon's column heights (0 to 5 rows each side of the baseline), or its dim baseline. */
  ribbon: { columns: readonly number[]; dim: boolean } | null;
  /** The opening ("the vault comes online"): progress r, and the notes and people counts of the vault. */
  open: { r: number; vault: Vault | null } | null;
  recall: RecallDraw | null;
  sources: SourcesDraw | null;
  explore: ExploreDraw | null;
  /** The page squares of an answer (or an explore Detail) with several pages. */
  pages: { count: number; current: number } | null;
};

/** Where the page squares start: the board's 458 for two pages, ending 6 px before the meter. */
export const pagesX = (count: number): number => 478 - 10 * count;

/** The micro caps of a title: upper case, at most 18 characters. */
export const labelText = (title: string): string => title.toUpperCase().slice(0, 18).trimEnd();

/** The board's `vis` for a reveal: the farthest nodes first (`share` of them), minus a fixed scattered `thin` share. */
export function depthVis(share: number, thin = 0): (points: Projected) => boolean[] {
  return (points) => {
    const n = points.length;
    const order = points.map((_, i) => i).sort((a, b) => (points[b]?.z ?? 0) - (points[a]?.z ?? 0));
    const visible: boolean[] = [];
    for (let k = 0; k < n; k++) {
      const i = order[k] ?? 0;
      visible[i] = k < share * n && !(thin > 0 && ((i * 7) % 13) / 13 < thin);
    }
    return visible;
  };
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/** The opening's phases: the vault builds from r 0.08 over 0.6, holds, then thins out from r 0.82. */
export const OPEN_BUILD_FROM = 0.08;
export const OPEN_BUILD_OVER = 0.6;
export const OPEN_OUT = 0.82;
export const OPEN_RIBBON = 0.25;
export const openShare = (r: number): number => clamp01((r - OPEN_BUILD_FROM) / OPEN_BUILD_OVER);

/** The board's `vaultOpen`, with the counts of the vault when it has them. */
function drawVaultOpen(c: Canvas, vault: Vault, r: number, t: number): void {
  const q = openShare(r);
  const d = r > OPEN_OUT ? (r - OPEN_OUT) / (1 - OPEN_OUT) : 0;
  drawGraph(c, vault.graph, { cx: 150, cy: 108, scale: 60, yaw: t * 0.5, pitch: 0.36 }, { lit: [], vis: depthVis(q, d) });
  if (d >= 0.6) return;
  c.text(330, 88, "VAULT ONLINE", lv(0.5));
  const total = vault.total;
  if (!total) return;
  const count = String(Math.round(total.notes * q));
  // The words follow the vault's own totals (the board's are "NOTES" and "PEOPLE"), not the running count.
  c.textRight(560, 88, `${Math.round(total.people * q)} ${total.people === 1 ? "PERSON" : "PEOPLE"}`, lv(0.5));
  c.text(330, 100, count, lv(1), 6, true);
  c.text(338 + Canvas.textWidth(count, 6), 135, total.notes === 1 ? "NOTE" : "NOTES", lv(0.6));
}

/** The board's ribbon: for each column k, n rows above and below the baseline at y 176, each 2 x 2 on a 4 px pitch. */
function drawRibbon(c: Canvas, columns: readonly number[], dim: boolean, reach: number): void {
  for (let k = -reach; k <= reach; k++) {
    const n = dim ? 0 : Math.round(columns[k + RIBBON_HALF] ?? 0);
    for (let j = -n; j <= n; j++) {
      const a = dim ? 0.35 : j === 0 ? 0.9 : 0.9 - Math.abs(j) * 0.13;
      c.p(288 + k * 4, 176 + j * 4, lv(a), 2, 2);
    }
  }
}

/** The recall entrance: the cloud assembles first, then the ring and the lit links, then the labels and the leader. */
export const ENTRANCE_MS = 900;
export const ENTRANCE_CLOUD = 0.6;
export const ENTRANCE_LABELS = 0.8;

/** The board's recall screen, drawing the graph, the leader, the divider and the card's micro text and name. */
function drawRecall(c: Canvas, r: RecallDraw, t: number): void {
  const e = r.entrance;
  const view = { cx: 142, cy: 168, scale: 92, yaw: t * 0.22, pitch: 0.36 + 0.08 * Math.sin(t * 0.3) };
  const labels: Record<number, string> = {};
  if (e >= ENTRANCE_LABELS) for (const i of r.linked) labels[i] = labelText(r.vault.nodes[i]?.title ?? "");
  const style =
    e < ENTRANCE_CLOUD
      ? { lit: [], focus: null, vis: depthVis(e / ENTRANCE_CLOUD) }
      : { lit: r.linked, focus: r.focus, labels };
  const pts = drawGraph(c, r.vault.graph, view, style);
  const f = pts[r.focus];
  if (f && e >= ENTRANCE_LABELS) {
    c.dashed(f.x, f.y - 13, f.x, 46, lv(0.6), 1, 2);
    c.dashed(f.x, 46, 298, 46, lv(0.6), 1, 2);
  }
  c.dashed(294, 52, 294, 286, lv(0.3), 1, 3);
  c.text(304, 42, microLabel(r.labels?.title, "PERSON"), lv(0.5));
  if (r.seen) c.textRight(LENS.width, 42, `${microLabel(r.labels?.seen, "SEEN")} ${r.seen}`, lv(0.5));
  const name = nameFit(r.name);
  c.text(304, 56, name.text, lv(1), name.scale, name.dots);
  if (r.hasLast) c.text(304, 146, microLabel(r.labels?.last, "LAST MEETING"), lv(0.5));
  if (r.hasOpen) c.text(304, 190, microLabel(r.labels?.open, "OPEN"), lv(0.5));
  const total = r.vault.total;
  if (total) c.text(304, 276, `VAULT  ${total.notes} ${total.notes === 1 ? "NOTE" : "NOTES"}  ·  ${total.people} ${total.people === 1 ? "PERSON" : "PEOPLE"}`, lv(0.4));
}

/** A card label in micro caps: the given one, cut to 14 characters, or the board's. */
const microLabel = (label: string | undefined, fallback: string): string => label?.trim().toUpperCase().slice(0, 14) || fallback;

const NAME_WIDTH = 264;

/** The name as the hero: dots at scale 3, or scale 2 without dots and cut with "..." when it does not fit 264 px. */
export function nameFit(name: string): { text: string; scale: number; dots: boolean } {
  const upper = name.toUpperCase();
  if (Canvas.textWidth(upper, 3) <= NAME_WIDTH) return { text: upper, scale: 3, dots: true };
  let text = upper;
  while (text.length > 1 && Canvas.textWidth(text, 2) > NAME_WIDTH) text = text.slice(0, -1);
  return { text: text === upper ? upper : text.slice(0, -3).trimEnd() + "...", scale: 2, dots: false };
}

/** The board's answer screen: the page squares, then the source orb with its caption. */
function drawSources(c: Canvas, s: SourcesDraw, t: number): void {
  drawGraph(c, s.vault.graph, { cx: 510, cy: 112, scale: 40, yaw: t * 0.3, pitch: 0.4 }, { focus: null, lit: s.lit });
  c.textCenter(510, 170, `FROM ${s.count} ${s.count === 1 ? "NOTE" : "NOTES"}`, lv(0.6));
  s.titles.forEach((title, i) => c.textCenter(510, 184 + i * 10, labelText(title), lv(0.4)));
}

// ---- Recall · Explore: the board's `mk`, `ego`, `xorb` and `xcard` -----------------------------------------------

/**
 * The board's `mk`: a kind's mark, s x s (5, or 7 for the selection), centred on (X, Y). Shape, not light, tells the
 * kind: meeting square, project triangle, person diamond, chat ring, daily note cross, note three lines.
 */
function mark(c: Canvas, kind: Kind, X: number, Y: number, value: number, s: number): void {
  const x = Math.round(X);
  const y = Math.round(Y);
  const h = (s - 1) / 2;
  if (kind === "meeting") c.p(x - h, y - h, value, s, s);
  else if (kind === "person") for (let r = -h; r <= h; r++) c.p(x - (h - Math.abs(r)), y + r, value, 2 * (h - Math.abs(r)) + 1, 1);
  else if (kind === "project") for (let r = 0; r < s; r++) c.p(x - (r >> 1), y - h + r, value, 2 * (r >> 1) + 1, 1);
  else if (kind === "chat") c.circle(x, y, h, value);
  else if (kind === "note") for (let r = 0; r < s; r += 2) c.p(x - h, y - h + r, value, r + 2 >= s ? (s + 1) >> 1 : s, 1);
  else {
    c.p(x - h, y, value, s, 1);
    c.p(x, y - h, value, 1, s);
  }
}

/** A spoke or a far link by depth: near solid 0.45, middle solid 0.3, far dotted 0.22. */
function spoke(c: Canvas, x0: number, y0: number, x1: number, y1: number, z: number): void {
  if (z < -0.2) c.line(x0, y0, x1, y1, lv(0.45));
  else if (z < 0.35) c.line(x0, y0, x1, y1, lv(0.3));
  else c.dashed(x0, y0, x1, y1, lv(0.22), 1, 2);
}

const project3 = (d: ExploreData, cx: number, cy: number, scale: number, yaw: number): Projected =>
  d.points.map((v) => project(rotate(v, yaw, 0.36), cx, cy, scale));

/** The micro caps of a count: 999 at most. */
const count = (n: number): string => (n > 999 ? "999+" : String(n));

/** "MEETING  ·  12 NOV", or the kind alone without a date. */
export const kindLine = (link: ExploreLink): string => (link.when ? `${KIND_WORDS[link.kind][0]}  ·  ${link.when.toUpperCase()}` : KIND_WORDS[link.kind][0]);

/** The hub and the person's links round it (the board's `ego`). `grow`: the entrance's spoke shares, with no selection and no cross links. */
function drawEgo(c: Canvas, d: ExploreData, yaw: number, sel: number, grow: number[] | null): void {
  const cx = 144;
  const cy = 148;
  const pts = project3(d, cx, cy, 96, yaw);
  if (!grow)
    for (const [i, j] of d.cross) {
      const a = pts[i]!;
      const b = pts[j]!;
      c.dashed(a.x, a.y, b.x, b.y, lv((a.z + b.z) / 2 < -0.2 ? 0.3 : 0.22), 1, 2);
    }
  pts.forEach((q, i) => {
    const f = grow ? (grow[i] ?? 0) : 1;
    if (!f) return;
    const bx = cx + (q.x - cx) * f;
    const by = cy + (q.y - cy) * f;
    if (i === sel && !grow) c.line(cx, cy, bx, by, lv(1));
    else spoke(c, cx, cy, bx, by, q.z);
  });
  pts
    .map((_, i) => i)
    .sort((a, b) => pts[b]!.z - pts[a]!.z)
    .forEach((i) => {
      if ((i === sel && !grow) || (grow && (grow[i] ?? 0) < 1)) return;
      const q = pts[i]!;
      c.clearRect(q.x - 3, q.y - 3, 7, 7);
      mark(c, d.links[i]!.kind, q.x, q.y, lv(q.z < -0.3 ? 0.8 : q.z < 0.4 ? 0.55 : 0.45), 5);
    });
  c.knockout(cx, cy, 7);
  c.disc(cx, cy, 4, lv(1));
  const q = pts[sel];
  if (grow || !q) return;
  c.knockout(q.x, q.y, 11);
  mark(c, d.links[sel]!.kind, q.x, q.y, lv(1), 7);
  c.circle(q.x, q.y, 9, lv(1));
  const s = labelText(d.links[sel]!.title);
  const w = Canvas.textWidth(s);
  let lx: number;
  let ly = q.y - 3;
  if (q.x >= cx && q.x + 14 + w <= 284) lx = q.x + 14;
  else if (q.x < cx && q.x - 14 - w >= 1) lx = q.x - 14 - w;
  else {
    lx = Math.max(1, Math.min(284 - w, Math.round(q.x - w / 2)));
    ly = (q.y < cy && q.y - 22 >= 36) || q.y + 14 > 238 ? q.y - 22 : q.y + 14;
  }
  c.label(lx, ly, s, lv(1));
}

/** The still orb of Detail (the board's `xorb`): the graph small at (510, 112), the selection's spoke bright. */
function drawOrb(c: Canvas, d: ExploreData, yaw: number, sel: number): void {
  const cx = 510;
  const cy = 112;
  const pts = project3(d, cx, cy, 40, yaw);
  pts.forEach((q, i) => (i === sel ? c.line(cx, cy, q.x, q.y, lv(1)) : spoke(c, cx, cy, q.x, q.y, q.z)));
  pts.forEach((q, i) => {
    if (i === sel) return;
    if (q.z < -0.3) c.p(q.x - 1, q.y - 1, lv(0.8), 3, 3);
    else if (q.z < 0.4) c.p(q.x - 1, q.y - 1, lv(0.55), 2, 2);
    else c.p(q.x, q.y, lv(0.45));
  });
  c.knockout(cx, cy, 4);
  c.disc(cx, cy, 2, lv(1));
  const q = pts[sel];
  if (!q) return;
  c.knockout(q.x, q.y, 5);
  mark(c, d.links[sel]!.kind, q.x, q.y, lv(1), 5);
}

/** The card (the board's `xcard`): WITH and the counter, the kind line, ALL LINKS by kind, and how many are shown. */
function drawCard(c: Canvas, d: ExploreData, sel: number): void {
  c.dashed(294, 52, 294, 248, lv(0.3), 1, 3);
  const n = d.links.length;
  const counter = n ? `${sel + 1}/${n}` : "0 LINKS";
  const most = Math.floor((272 - Canvas.textWidth(counter) - 12 + 1) / 6);
  let head = "WITH " + d.name.toUpperCase();
  if (head.length > most) head = head.slice(0, most - 3).replace(/\s+$/, "") + "...";
  c.text(304, 42, head, lv(0.5));
  c.textRight(LENS.width, 42, counter, lv(0.5));
  const link = d.links[sel];
  if (!link) return;
  mark(c, link.kind, 306, 67, lv(1), 5);
  c.text(314, 64, kindLine(link), lv(0.6));
  c.text(304, 146, "ALL LINKS", lv(0.5));
  let y = 160;
  let total = 0;
  for (const kind of KINDS) {
    const m = d.counts[kind];
    if (!m) continue;
    total += m;
    const a = kind === link.kind ? 0.85 : 0.5;
    mark(c, kind, 306, y + 3, lv(a), 5);
    c.text(314, y, `${count(m)} ${KIND_WORDS[kind][m === 1 ? 0 : 1]}`, lv(a));
    y += 12;
  }
  if (total > n) c.text(304, y + 6, `${n} OF ${count(total)} SHOWN`, lv(0.4));
}

/** The entrance's phases: the vault goes and the person moves to the hub, then the spokes grow, then the selection. */
export const EXPLORE_VAULT_GOES = 0.35;
export const EXPLORE_SELECTION = 0.9;

function drawExplore(c: Canvas, x: ExploreDraw, t: number): void {
  const d = x.data;
  if (x.detail) {
    const link = d.links[x.sel];
    drawOrb(c, d, x.yaw, x.sel);
    if (link) c.textCenter(510, 170, kindLine(link), lv(0.6));
    c.textCenter(510, 184, labelText("WITH " + d.name), lv(0.4));
    return;
  }
  if (d.links.length === 0) {
    for (let i = 0; i < 120; i += 3) {
      const g = (i / 120) * 6.283;
      c.p(144 + Math.cos(g) * 72, 148 + Math.sin(g) * 26, lv(0.3));
    }
    c.knockout(144, 148, 7);
    c.disc(144, 148, 4, lv(1));
  } else if (x.entrance < EXPLORE_VAULT_GOES) {
    const a = x.entrance / EXPLORE_VAULT_GOES;
    const u = 1 - Math.pow(1 - a, 3);
    let hx = 144;
    let hy = 148;
    if (x.vault && x.focus !== null) {
      const focus = x.focus;
      const view = { cx: 142, cy: 168, scale: 92, yaw: t * 0.22, pitch: 0.36 + 0.08 * Math.sin(t * 0.3) };
      const pts = drawGraph(c, x.vault.graph, view, { lit: [], focus: null, vis: (p) => p.map((_, i) => i === focus || ((i * 7) % 13) / 13 >= a) });
      const f = pts[focus];
      if (f) {
        hx = f.x + (144 - f.x) * u;
        hy = f.y + (148 - f.y) * u;
      }
    }
    c.knockout(hx, hy, 7);
    c.disc(hx, hy, 4, lv(1));
  } else if (x.entrance < EXPLORE_SELECTION) {
    const b = (x.entrance - EXPLORE_VAULT_GOES) / 0.55;
    const n = d.links.length;
    const grow = d.links.map((_, i) => Math.max(0, Math.min(1, (b - (n > 1 ? (0.45 * i) / (n - 1) : 0)) / 0.55)));
    drawEgo(c, d, x.yaw, x.sel, grow);
  } else drawEgo(c, d, x.yaw, x.sel, null);
  drawCard(c, d, x.sel);
}

/** Draws the lens at time `t` (seconds) onto a canvas from `lensCanvas()`. */
export function drawLens(c: Canvas, m: LensModel, t: number): void {
  drawHeader(c, m.icon, m.clock);
  if (m.pages) drawPages(c, pagesX(m.pages.count), m.pages.count, m.pages.current);
  if (m.meter) drawMeter(c, 484, m.meter);
  if (m.view === "explore" && m.explore) drawExplore(c, m.explore, t);
  else if (m.view === "recall" && m.recall) drawRecall(c, m.recall, t);
  else if (m.view === "answer" && m.sources) drawSources(c, m.sources, t);
  else if (m.view === "listening" || m.view === "plain") {
    const r = m.open?.r ?? 1;
    if (m.open && m.open.vault && r < 1) drawVaultOpen(c, m.open.vault, r, t);
    if (m.ribbon) {
      const reach = m.open && r < 1 ? Math.round(RIBBON_HALF * Math.min(1, r / OPEN_RIBBON)) : RIBBON_HALF;
      drawRibbon(c, m.ribbon.columns, m.ribbon.dim, reach);
    }
  }
}

/** How often the lens needs a new frame: 0 while nothing moves, 2 when a moving part crosses tile borders, else 4. */
export function lensFps(m: LensModel, animated: { icon: boolean; meter: boolean }): number {
  if (m.view === "recall" || m.sources || (m.open && m.open.r < 1) || m.explore?.moving) return 2;
  if (m.ribbon && !m.ribbon.dim) return 2;
  return animated.icon || animated.meter ? 4 : 0;
}

/** A model's picture, for tests and for the page. */
export function renderLens(canvas: Canvas, m: LensModel, t: number): Uint8Array {
  drawLens(canvas, m, t);
  return canvas.pixels;
}
