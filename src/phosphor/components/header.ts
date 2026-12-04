import { drawHeader } from "../../core/board";
import { LIGHT, type Cell } from "../../core/hud";
import type { IconGrid } from "../../core/icon";
import type { Canvas } from "../../core/pixels";
import { SLOTS } from "../tokens";
import { joinParts } from "./hintrow";

export type HeaderProps = {
  /** The 12 x 12 icon for this moment: `#` lit, `+` dim. Animate it by state with an icon frame function. */
  icon: IconGrid;
  /** The clock text, "18:16" (`clockText(new Date())`). */
  clock: string;
  /** The x where the header starts. Sky starts it at 300. */
  ox?: number;
  /** The status: one string, or parts that are joined by "  ·  " and dropped from the end until they fit. */
  status?: string | readonly string[];
  /** The status width in px; the status slot's width by default. */
  statusWidth?: number;
};

/**
 * The header row, the frame every app shares: the icon at (ox, 2), the pixel clock flush right, the hairline at
 * y 30. It draws exactly `drawHeader` (src/core/board.ts). The status is glasses text: the returned cell goes in
 * the status slot at (32 + ox, 0), light 3, mixed case.
 */
export function Header(canvas: Canvas, p: HeaderProps): Cell {
  drawHeader(canvas, p.icon, p.clock, p.ox ?? 0);
  return headerStatus(p.status ?? "", p.statusWidth);
}

/** The status cell alone, for a `texts()` function: light 3, parts joined and fitted as in `Header`. */
export function headerStatus(status: string | readonly string[], maxPx: number = SLOTS.status.width): Cell {
  const parts = typeof status === "string" ? [status] : status;
  return { content: joinParts(parts, maxPx), color: LIGHT.near };
}
