/**
 * Pixel-art icons in the style of the Even Realities app: a 32x32 artboard with 1px padding, drawn with a
 * 2x2px unit, one fill (currentColor), no strokes and no curves, shown at 24x24. Each icon is 15 rows of
 * 15 cells ("#" is one unit); the SVG is hidden from screen readers (the button or row that holds it has the words).
 * These are our own drawings, made to sit beside the official set.
 */

export type IconName =
  | "chevron"
  | "cross"
  | "check"
  | "eye"
  | "eyeOff"
  | "info"
  | "external"
  | "key"
  | "plane"
  | "alert"
  | "spark"
  | "mic"
  | "person"
  | "note"
  | "branch";

const ART: Record<IconName, readonly string[]> = {
  chevron: ["", "", "", ".....#", "......#", ".......#", "........#", ".........#", "........#", ".......#", "......#", ".....#"],
  cross: ["", "", "..#.........#", "...#.......#", "....#.....#", ".....#...#", "......#.#", "", "......#.#", ".....#...#", "....#.....#", "...#.......#", "..#.........#"],
  check: ["", "", "", ".............#", "............#", "...........#", "..........#", ".#.......#", "..#.....#", "...#...#", "....#.#", ".....#"],
  eye: ["", "", "", ".....#####", "...##.....##", "..#....#....#", ".#....###....#", "#.....###.....#", ".#....###....#", "..#....#....#", "...##.....##", ".....#####"],
  eyeOff: ["", "", "", "", "", "#.............#", ".#...........#", "..##.......##", "....#######", "..#..#...#..#", ".#...#...#...#"],
  info: ["", "..###########", ".#...........#", ".#...........#", ".#.....#.....#", ".#...........#", ".#.....#.....#", ".#.....#.....#", ".#.....#.....#", ".#.....#.....#", ".#...........#", ".#...........#", "..###########"],
  external: ["", "........######", ".............#", "............##", ".#####.....#.#", ".#........#..#", ".#.......#", ".#......#", ".#.....#", ".#........#", ".#........#", ".#........#", ".#........#", ".##########"],
  key: ["", "", "", "", "..###", ".#...#", "#.....#", "#.....#########", "#.....#....#.#", ".#...#.....#.#", "..###"],
  plane: ["", ".......#", ".......#", "......###", "......###", ".....#####", "...#########", ".#############", ".##...###...##", "......###", "......###", ".....#####", "....###.###"],
  alert: ["", ".......#", "......#.#", "......#.#", ".....#...#", ".....#.#.#", "....#..#..#", "....#..#..#", "...#...#...#", "...#.......#", "..#....#....#", "..#.........#", ".#############"],
  spark: ["", ".......#", ".......#", "......#.#", "......#.#", ".....#...#", "...##.....##", ".##.........##", "...##.....##", ".....#...#", "......#.#", "......#.#", ".......#", ".......#"],
  mic: ["", "......###", ".....#...#", ".....#...#", ".....#...#", "...#.#...#.#", "...#.#...#.#", "...#..###..#", "....#.....#", ".....#####", ".......#", ".......#", ".....#####"],
  person: ["", "......###", ".....#...#", ".....#...#", ".....#...#", "......###", "", "....#######", "...#.......#", "..#.........#", "..#.........#", "..#.........#", "..#.........#"],
  note: ["", "..########", "..#.......#", "..#........#", "..#.........#", "..#..#####..#", "..#.........#", "..#..#####..#", "..#.........#", "..#..###....#", "..#.........#", "..#.........#", "..###########"],
  branch: ["", "..###.....###", "..#.#.....#.#", "..###.....###", "...#.......#", "...#.......#", "...#.......#", "...#.....##", "...######", "...#", "..###", "..#.#", "..###"],
};

const NS = "http://www.w3.org/2000/svg";

/** One path of unit squares: `cells` are [x, y] in units of `unit` px, moved by `pad` px. */
function squares(cells: readonly (readonly [number, number])[], unit: number, pad: number): string {
  return cells.map(([x, y]) => `M${pad + x * unit} ${pad + y * unit}h${unit}v${unit}h-${unit}z`).join("");
}

const cellsOf = (rows: readonly string[], mark = "#"): [number, number][] => rows.flatMap((row, y) => [...row].flatMap((c, x): [number, number][] => (c === mark ? [[x, y]] : [])));

function svg(viewBox: string, cls: string): SVGSVGElement {
  const el = document.createElementNS(NS, "svg");
  el.setAttribute("viewBox", viewBox);
  el.setAttribute("class", cls);
  el.setAttribute("aria-hidden", "true");
  el.setAttribute("focusable", "false");
  el.setAttribute("shape-rendering", "crispEdges");
  return el;
}

function path(d: string, opacity?: string): SVGPathElement {
  const el = document.createElementNS(NS, "path");
  el.setAttribute("d", d);
  el.setAttribute("fill", "currentColor");
  if (opacity) el.setAttribute("opacity", opacity);
  return el;
}

/** An inline SVG element for the icon. Size and colour come from CSS (`.icon`, `currentColor`). */
export function icon(name: IconName): SVGSVGElement {
  const el = svg("0 0 32 32", "icon");
  el.append(path(squares(cellsOf(ART[name]), 2, 1)));
  return el;
}

/** An app's own 12 x 12 mark (`#` lit, `+` dim, `.` off) as crisp pixel art. Size and colour come from CSS. */
export function appMark(grid: readonly string[]): SVGSVGElement {
  const el = svg("0 0 12 12", "mark");
  el.append(path(squares(cellsOf(grid), 1, 0)));
  const dim = cellsOf(grid, "+");
  if (dim.length) el.append(path(squares(dim, 1, 0), "0.4"));
  return el;
}
