import { LIGHT, type Cell } from "../../core/hud";
import { fitPx, textWidth } from "../../core/text";
import { SEP, SLOTS } from "../tokens";

/** One hint: the gesture and what it does, `["Tap", "pause"]`. */
export type Hint = readonly [gesture: string, action: string];

/**
 * Parts joined by "  ·  ", in at most `maxPx`. Whole parts are dropped from the end until the line fits, so no
 * part is cut in the middle (as `fitParts` in src/answers/view.ts). Empty parts are left out.
 */
export function joinParts(parts: readonly string[], maxPx: number): string {
  const kept = parts.filter((part) => part !== "");
  while (kept.length > 1 && textWidth(kept.join(SEP)) > maxPx) kept.pop();
  return fitPx(kept.join(SEP), maxPx);
}

/** The hint row at (0, 255): "Tap pause  ·  Double tap exit", light 1. An empty list gives an empty line. */
export function HintRow(hints: readonly Hint[], maxPx: number = SLOTS.hint.width): Cell {
  return { content: joinParts(hints.map(([gesture, action]) => `${gesture} ${action}`), maxPx), color: LIGHT.ambient };
}
