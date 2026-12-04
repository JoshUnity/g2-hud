import type { Box } from "../core/box";
import { LENS, drawHeader, lensCanvas } from "../core/board";
import { lv } from "../core/pixels";
import { ICON } from "./icon";
import { AIM, RETICLE_SIZE, renderReticle } from "./reticles";

/**
 * The Sight lens: the shared header at the top and one reticle image at the centre. Nothing else is lit,
 * so the world behind the glass stays clear. A shape change sends one 144 x 144 image, not the whole lens.
 */

/** The header strip, in two image containers (an image is at most 288 wide). The clock is in the right one. */
export const HEADER_TILES: Box[] = [
  { id: 1, name: "hdr-l", x: 0, y: 0, width: 288, height: 32 },
  { id: 2, name: "hdr-r", x: 288, y: 0, width: 288, height: 32 },
];

/** The reticle image: its aim pixel (72, 72) is the centre of the lens (288, 144). */
export const RETICLE_BOX: Box = { id: 3, name: "reticle", x: LENS.width / 2 - AIM, y: LENS.height / 2 - AIM, width: RETICLE_SIZE, height: RETICLE_SIZE };

/** The opening, "the sight powers on": the reticle comes on dim and steps up to its level. */
export const OPEN_MS = 700;

/** The reticle's value at opening progress `open` (0 to 1) for a chosen level `value`. */
export function openingValue(open: number, value: number): number {
  if (open >= 1) return value;
  return Math.min(value, open < 1 / 3 ? lv(0.2) : lv(0.53));
}

/** The full 576 x 288 lens: the header, with the reticle at the centre when `reticle` is given. Logical levels. */
export function renderLens(clock: string, reticle?: { shape: number; value: number }): Uint8Array {
  const canvas = lensCanvas();
  drawHeader(canvas, ICON, clock);
  if (reticle) canvas.blit(renderReticle(reticle.shape, reticle.value), RETICLE_SIZE, RETICLE_SIZE, RETICLE_BOX.x, RETICLE_BOX.y);
  return canvas.pixels;
}
