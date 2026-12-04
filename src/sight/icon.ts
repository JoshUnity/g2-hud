import type { IconGrid, IconOrder } from "../core/icon";

/** A holographic sight: a ring with four ticks and a centre dot. */
export const ICON: IconGrid = [
  "....####....",
  "..##....##..",
  ".#...##...#.",
  ".#........#.",
  "#..........#",
  "#.#..##..#.#",
  "#.#..##..#.#",
  "#..........#",
  ".#........#.",
  ".#...##...#.",
  "..##....##..",
  "....####....",
];

/** The ring draws round clockwise from the top, then the ticks, then the dot comes on last. */
export const ORDER: IconOrder = (row, col) => {
  const dx = col - 5.5;
  const dy = row - 5.5;
  const d = Math.hypot(dx, dy);
  if (d < 1) return 0.9;
  if (d < 4.5) return 0.75;
  const turn = (Math.atan2(dx, -dy) + 2 * Math.PI) % (2 * Math.PI);
  return (turn / (2 * Math.PI)) * 0.65;
};
