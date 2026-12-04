import { Canvas, lv } from "../core/pixels";

/**
 * The reticles of the Sight app, and the state the user picks (shape and light). Pure: no DOM, no bridge.
 * Each reticle draws into one 144 x 144 image, centred on pixel (72, 72), which is the centre of the lens.
 * Every shape lights that centre pixel: it is the aim point. All shapes are mirror images left to right.
 */

export const RETICLE_SIZE = 144;
/** The aim point inside the reticle image. */
export const AIM = 72;

export type Reticle = { id: string; name: string; draw: (c: Canvas, v: number) => void };

/** A square dot of (2 * r + 1) pixels round the aim point. */
const dot = (c: Canvas, v: number, r = 1): void => c.rect(AIM - r, AIM - r, 2 * r + 1, 2 * r + 1, v);

/**
 * A ring between `r - thick` and `r` from the aim point, pixel-perfect at one value. `keep` gets the angle
 * from the top, clockwise, in degrees (0 to 360), and leaves a gap where it returns false.
 */
function ring(c: Canvas, v: number, r: number, thick: number, keep: (deg: number) => boolean = () => true): void {
  for (let y = -r - 1; y <= r + 1; y++) {
    for (let x = -r - 1; x <= r + 1; x++) {
      const d = Math.hypot(x, y);
      if (d > r + 0.5 || d <= r - thick + 0.5) continue;
      const deg = ((Math.atan2(x, -y) * 180) / Math.PI + 360) % 360;
      if (keep(deg)) c.plot(AIM + x, AIM + y, v);
    }
  }
}

/** Four 1 px arms from `from` to `to` pixels out from the aim point: up, right, down, left. */
function arms(c: Canvas, v: number, from: number, to: number, sides: readonly ("up" | "right" | "down" | "left")[] = ["up", "right", "down", "left"]): void {
  const len = to - from + 1;
  for (const side of sides) {
    if (side === "up") c.rect(AIM, AIM - to, 1, len, v);
    if (side === "down") c.rect(AIM, AIM + from, 1, len, v);
    if (side === "left") c.rect(AIM - to, AIM, len, 1, v);
    if (side === "right") c.rect(AIM + from, AIM, len, 1, v);
  }
}

export const RETICLES: readonly Reticle[] = [
  { id: "dot", name: "Dot", draw: (c, v) => c.disc(AIM, AIM, 2, v) },
  {
    id: "ring",
    name: "Ring",
    draw: (c, v) => {
      ring(c, v, 20, 2);
      dot(c, v);
    },
  },
  {
    id: "holo",
    name: "Holo",
    draw: (c, v) => {
      ring(c, v, 46, 2);
      arms(c, v, 36, 44);
      dot(c, v);
    },
  },
  {
    id: "cross",
    name: "Cross",
    draw: (c, v) => {
      arms(c, v, 7, 34);
      c.plot(AIM, AIM, v);
    },
  },
  {
    id: "chevron",
    name: "Chevron",
    draw: (c, v) => {
      // Two pixels thick: each arm and the arm one row lower. The tip is the aim point.
      for (const dy of [0, 1]) {
        c.line(AIM, AIM + dy, AIM - 16, AIM + 16 + dy, v);
        c.line(AIM, AIM + dy, AIM + 16, AIM + 16 + dy, v);
      }
      c.rect(AIM, AIM + 22, 1, 16, v);
    },
  },
  {
    id: "tee",
    name: "Tee",
    draw: (c, v) => {
      arms(c, v, 7, 30, ["left", "right", "down"]);
      dot(c, v);
    },
  },
  {
    id: "horseshoe",
    name: "Horseshoe",
    draw: (c, v) => {
      // Open at the top, so the target above the dot stays clear.
      ring(c, v, 22, 2, (deg) => deg > 40 && deg < 320);
      dot(c, v);
    },
  },
  {
    id: "scope",
    name: "Scope",
    draw: (c, v) => {
      ring(c, v, 14, 1);
      arms(c, v, 22, 50);
      c.plot(AIM, AIM, v);
    },
  },
];

/** The light levels the user steps through, brightest first. Values are the board's logical levels. */
export const LEVELS = [
  { name: "High", value: 255 },
  { name: "Mid", value: lv(0.73) },
  { name: "Low", value: lv(0.47) },
] as const;

export type SightState = { shape: number; level: number };

export const DEFAULT_STATE: SightState = { shape: 0, level: 0 };

/** One reticle as a 144 x 144 frame at a flat value. */
export function renderReticle(shape: number, value: number): Uint8Array {
  const canvas = new Canvas(RETICLE_SIZE, RETICLE_SIZE, true);
  RETICLES[wrap(shape, RETICLES.length)]?.draw(canvas, value);
  return canvas.pixels;
}

const wrap = (n: number, count: number): number => ((n % count) + count) % count;

/** The next shape (`by` 1) or the previous one (`by` -1), wrapping round. */
export const stepShape = (s: SightState, by: 1 | -1): SightState => ({ ...s, shape: wrap(s.shape + by, RETICLES.length) });

/** The next light level, wrapping from Low back to High. */
export const stepLevel = (s: SightState): SightState => ({ ...s, level: wrap(s.level + 1, LEVELS.length) });

/** The status line on the lens: "Sight  ·  Holo  ·  High". */
export const statusText = (s: SightState): string => `Sight  ·  ${RETICLES[s.shape]?.name ?? ""}  ·  ${LEVELS[s.level]?.name ?? ""}`;

/** Reads a saved state; anything that is not a valid shape and level gives the default. */
export function parseState(raw: string | null): SightState {
  if (!raw) return DEFAULT_STATE;
  try {
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return DEFAULT_STATE;
    const { shape, level } = data as Record<string, unknown>;
    const valid = (n: unknown, count: number): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) < count;
    return valid(shape, RETICLES.length) && valid(level, LEVELS.length) ? { shape, level } : DEFAULT_STATE;
  } catch {
    return DEFAULT_STATE;
  }
}
