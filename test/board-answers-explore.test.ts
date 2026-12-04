import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { lensCanvas } from "../src/core/board";
import { LINE } from "../src/core/text";
import { boardEnv } from "../src/answers/demo";
import { drawLens } from "../src/answers/lens";
import { TEXT_BOXES } from "../src/answers/pages";
import { screen, type Screen } from "../src/answers/view";
import { diffFrames, diffTexts, writeDiffPng, type BuildText } from "./board/compare";
import { boardFrame } from "./board/reference";
import { replay, wall } from "./answerskit-explore";

/**
 * Recall · Explore against the board: each demo scene's input (protocol messages and gestures at board times) goes
 * through the page's own reducers, as main.ts feeds them; the lens raster must equal the board's frame level for
 * level, and the glasses text must equal the board's text (words, x, y, light).
 */

const SCRATCH = `${tmpdir()}/g2-hud-diff/answers-explore`;

/** What the glasses show as text: each container's lines, line i at the container's y + 27 i. */
function textsOf(s: Screen): BuildText[] {
  const cells = { status: s.status, question: s.question, body: s.body, hint: s.hint, card1: s.card[0], card2: s.card[1], card3: s.card[2], card4: s.card[3] };
  return TEXT_BOXES.flatMap((box) => {
    const cell = cells[box.name as keyof typeof cells];
    return cell.content === "" ? [] : cell.content.split("\n").map((text, i) => ({ text, x: box.x, y: box.y + i * LINE, level: cell.color })).filter((t) => t.text !== "");
  });
}

function check(name: string, t: number): void {
  const label = `${name}-${t}`;
  const board = boardFrame("answers", name, t);
  const s = screen(replay(name, t), new Date(wall(t)), boardEnv(t));
  const canvas = lensCanvas();
  drawLens(canvas, s.lens, t);
  const diff = diffFrames(canvas.pixels, board.pixels);
  if (diff.different) writeDiffPng(`${SCRATCH}/${label}.png`, canvas.pixels, board.pixels);
  expect(diff, `${label} pixels`).toMatchObject({ different: 0 });
  expect(diffTexts(textsOf(s), board.texts), `${label} text`).toEqual({ missing: [], extra: [] });
}

const TIMES: Record<string, number[]> = {
  explore: [0.4, 3.3, 7.9, 21.7],
  // The recall view with "Swipe to explore", the vault going, the spokes growing, the selection without the hint, the top level, the next round.
  "explore-enter": [0.3, 0.75, 1, 1.25, 1.45, 3.3, 4, 5],
  "explore-step": [0.4, 1, 3.3, 3.5, 5.7, 7.9, 11.3, 21.7],
  "explore-detail": [0.4, 3.3, 7.9, 21.7],
  "explore-one": [0.4, 3.3, 7.9, 21.7],
  "explore-long": [0.4, 3.3, 7.9, 21.7],
  "explore-empty": [0.4, 3.3, 7.9, 21.7],
  "explore-kinds": [0.4, 3.3, 7.9, 21.7],
};

describe("Answers, Recall · Explore against the board", () => {
  for (const [name, times] of Object.entries(TIMES)) {
    for (const t of times) {
      it(`${name} at t = ${t}`, () => check(name, t));
    }
  }
});
