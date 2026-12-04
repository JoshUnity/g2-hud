import type { Box } from "../core/box";
import { LENS, LENS_TILES, STATUS_AT } from "../core/board";
import { MAX_RECORDING_MS, MIN_SHOWN_MS } from "../core/codekit";
import { LIGHT } from "../core/hud";
import { ICON_CELLS } from "../core/icon";
import { SEND_TIMEOUT_MS } from "../core/imagepipe";
import { lv } from "../core/pixels";
import { SPLASH_MARK, SPLASH_MS, SPLASH_NAME_Y } from "../core/splash";
import { LINE, MAX_TEXT_BYTES } from "../core/text";

/**
 * Phosphor tokens: the named numbers of the design language (DESIGN.md). Values that exist in `src/core/` are
 * re-exported. Values that live only as literals in an app file are defined here, with the file and line they
 * come from. `test/phosphor-tokens.test.ts` checks that each one still equals its source.
 */

// ---- The lens ---------------------------------------------------------------------------------

/** The lens raster, 576 x 288, and its four 288 x 144 image tiles (ids 1 to 4). */
export { LENS, LENS_TILES };
/** The line height of the glasses font in px, and the byte cap of one text container. */
export { LINE, MAX_TEXT_BYTES };
/** The cells of an icon grid (12 x 12). */
export { ICON_CELLS };
/** A page holds at most 4 image containers (DESIGN.md, "Motion budget"). */
export const MAX_IMAGES = 4;
/** An image container is at least 20 x 20 and at most 288 x 144 (DESIGN.md, "The medium"). */
export const IMAGE_MIN = { width: 20, height: 20 } as const;
export const IMAGE_MAX = { width: 288, height: 144 } as const;

// ---- Layout slots -----------------------------------------------------------------------------

/**
 * The header row, drawn in the raster: the 24 x 24 icon at (0, 2) in 2 px cells, the clock in scale 2 pixel
 * digits ending at x 576 on y 7, and the hairline at y 30 (`drawHeader` in src/core/board.ts).
 */
export const HEADER = { iconX: 0, iconY: 2, iconCell: 2, iconSize: 24, clockRight: LENS.width, clockY: 7, clockScale: 2, hairlineY: 30, height: 32 } as const;

/** The status label: glasses text at (32, 0), light 3 (`STATUS_AT` in src/core/board.ts). Sky moves it to x 332. */
export { STATUS_AT };

/**
 * The text slots of DESIGN.md's layout table. Each is a whole number of lines, padding 0. The ids are a
 * suggestion for a page with 4 lens tiles (ids 1 to 4); `createLensApp` gives each slot its own id anyway.
 * Status: (32, 0), one line, up to the clock. Prompt: (0, 36), two lines. Body: (0, 72), 8 lines, takes the
 * input. Hint: (0, 255), one line. The hint sits on the body's last line, as in Answers.
 */
export const SLOTS = {
  status: { id: 5, name: "status", x: STATUS_AT.x, y: 0, width: 478, height: LINE },
  prompt: { id: 6, name: "prompt", x: 0, y: 36, width: LENS.width, height: 2 * LINE },
  body: { id: 7, name: "body", x: 0, y: 72, width: LENS.width, height: 8 * LINE },
  hint: { id: 8, name: "hint", x: 0, y: 255, width: LENS.width, height: LINE },
} as const satisfies Record<string, Box>;

/** Body lines under a one-line prompt, and under a two-line prompt (DESIGN.md, "Layout"). */
export const BODY_LINES = 8;
export const BODY_LINES_UNDER_PROMPT = 7;
/** Text containers sit in front: their `zOrderIndex` starts here. The image tiles are 1 to 4. */
export const Z_TEXT = 10;
/** A page holds at most this many containers (Answers and Code use all 12). */
export const MAX_CONTAINERS = 12;

// ---- Light ------------------------------------------------------------------------------------

/**
 * Text light, 0 to 4 (`LIGHT` in src/core/hud.ts). primary 4: the body. near 3: status, notices, errors.
 * secondary 2: the clock, the prompt. ambient 1: hints.
 */
export { LIGHT };

/**
 * Raster light, 0 to 255. Every value is a board alpha turned into one of 16 levels with `lv`.
 * `hot` is full light, for a new thing and the focus. `settled` is where an intro cell rests (src/core/splash.ts:42,
 * `lv(0.72)`, which is 187; DESIGN.md's older "184" predates the board levels). `value` is a hero or a solid value.
 * `micro` is a micro label (lv(0.5)). `label` is a label on a drawing (lv(0.6)). `caption` is a quiet caption or a
 * dim cell (lv(0.4)). `hairline` is the header rule (lv(0.3)).
 */
export const RASTER = {
  hot: 255,
  settled: lv(0.72),
  value: lv(1),
  micro: lv(0.5),
  label: lv(0.6),
  caption: lv(0.4),
  hairline: lv(0.3),
  /** An icon cell marked `+` in the header (src/core/board.ts, `drawHeader`). */
  iconDim: lv(0.4),
  /** The header clock (src/core/board.ts, `drawHeader`). */
  clock: lv(0.8),
} as const;
export const HOT = RASTER.hot;
export const SETTLED = RASTER.settled;
export const MICRO = RASTER.micro;

/**
 * Depth: three flat levels for near, middle and far (src/core/three.ts:123-124, the `LINK` and `NODE` alphas
 * .45/.3/.22 and .8/.55/.45). DESIGN.md's "115, 77, 56" and "204, 140, 115" are the pre-board numbers; these are
 * what `drawGraph` draws. A lit link or node and the focus are `HOT`.
 */
export const DEPTH = {
  link: { near: lv(0.45), mid: lv(0.3), far: lv(0.22) },
  node: { near: lv(0.8), mid: lv(0.55), far: lv(0.45) },
  /** Graph labels (src/core/three.ts:125). */
  label: lv(0.85),
} as const;

// ---- Textures ---------------------------------------------------------------------------------

/** A stipple: `[on, off]` whole pixels along a line. Coverage makes a line quiet without a dark grey. */
export type Stipple = readonly [number, number];

/**
 * The stipples the apps use. `far`: a far graph edge, a stalk, a leader (src/core/three.ts:150, src/sky/render.ts:267).
 * `divider`: a column divider and the ladder mast (src/code/lens.ts:327, src/sky/render.ts:239). `dash`: the
 * `polyline` default (src/core/pixels.ts:145). `rail`: a railway (src/around/render.ts:168). `path`: a footpath
 * (src/around/render.ts:170). `closure`: a closed road on the ground (src/around/render.ts:470).
 */
export const STIPPLE = {
  far: [1, 2],
  divider: [1, 3],
  dash: [2, 2],
  rail: [3, 2],
  path: [1, 3],
  closure: [3, 2],
} as const satisfies Record<string, Stipple>;

/** Area textures of `Canvas.fill`: solid, ordered dither, a dot lattice (parks) and hatch (water). */
export const TEXTURES = ["solid", "dither", "dots", "hatch"] as const;

// ---- Motion -----------------------------------------------------------------------------------

/**
 * Frames a second for each kind of image work (DESIGN.md, "Motion budget"). Motion is time-based: a slow link
 * shows fewer frames, never a longer animation. `still` (0) asks for a frame only when the picture changes.
 */
export const FPS = {
  still: 0,
  /** The intro mark (src/core/splash.ts:43). */
  intro: 8,
  /** One 288 x 144 image is about 5 a second on the glasses. */
  oneImage: 5,
  /** A scene over two or more tiles (src/sky/main.ts:65, src/around/main.ts:63). */
  multiTile: 2,
  /** The Sky sweep over the left tiles (src/sky/main.ts:67) and a critical Around ring. */
  sweep: 4,
  /** A busy header icon (Answers thinking, the saved flash). */
  icon: 8,
} as const;

// ---- Timings ----------------------------------------------------------------------------------

/** The launch intro (src/core/splash.ts), its mark box and the name's row. */
export const INTRO_MS = SPLASH_MS;
export { SPLASH_MARK, SPLASH_NAME_Y };

/** Each app's opening, in ms (DESIGN.md, "Openings"). An opening plays once, when the live picture first shows. */
export const OPENING_MS = {
  /** src/answers/view.ts:333 `OPEN_MS`. */
  answers: 3000,
  /** src/code/lens.ts:234 `MOUNT_MS`. */
  code: 2400,
  /** src/hackos/render.ts:105 `BOOT_MS`. */
  hackos: 2000,
  /** src/around/main.ts:61 `LOAD_MS`. */
  around: 2400,
  /** src/sky/render.ts:30 `OPEN_MS`. */
  sky: 3000,
  /** src/sight/render.ts:22 `OPEN_MS`. */
  sight: 700,
} as const;

/** A hold ends by itself after this long (src/code/view.ts:68 `MAX_HOLD_MS`). */
export const MAX_HOLD_MS = 60_000;
/** The server's own cap on one recording, above the page's (src/core/codekit.ts `MAX_RECORDING_MS`). */
export { MAX_RECORDING_MS };
/** An action card's tap counts only after it has shown this long (src/code/view.ts:51 `MIN_SEEN_MS`). */
export const MIN_SEEN_MS = 700;
/** The server ignores an allow sent sooner than this after the request showed (src/core/codekit.ts). */
export { MIN_SHOWN_MS };
/** A tap on an action card is sent this long later, so a double tap can still cancel it (src/code/view.ts:57). */
export const ALLOW_DELAY_MS = 400;
/** A double tap starts a new session only this long after a run ended (src/code/view.ts:62, src/hackos/view.ts:80). */
export const NEW_SESSION_GRACE_MS = 1500;
/** An image send that has not settled by now counts as failed (src/core/imagepipe.ts). */
export { SEND_TIMEOUT_MS };
/** A startup hint shows this long, then the line clears (src/sight/main.ts:33 `HINT_MS`). */
export const HINT_MS = 6000;
/** A feed older than this is stale (src/around/render.ts:565 `STALE_S`, in seconds). */
export const STALE_S = 45;

// ---- Glyphs -----------------------------------------------------------------------------------

/** The separator between the parts of a status or hint line. */
export const SEP = "  ·  ";
/** Severity glyphs, critical to information (DESIGN.md, "Glyphs"). Index 3 is critical, 0 information. */
export const SEVERITY_GLYPHS = ["·", "○", "●", "■"] as const;
