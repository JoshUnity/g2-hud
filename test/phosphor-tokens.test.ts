import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as board from "../src/core/board";
import * as codekit from "../src/core/codekit";
import * as hud from "../src/core/hud";
import { SEND_TIMEOUT_MS as PIPE_TIMEOUT } from "../src/core/imagepipe";
import { lv } from "../src/core/pixels";
import { SPLASH_MARK as MARK, SPLASH_MS, renderSplash } from "../src/core/splash";
import * as text from "../src/core/text";
import { drawGraph } from "../src/core/three";
import { OPEN_MS as ANSWERS_OPEN_MS } from "../src/answers/view";
import { MOUNT_MS } from "../src/code/lens";
import { BODY as CODE_BODY, HINT as CODE_HINT, PROMPT as CODE_PROMPT, STATUS as CODE_STATUS } from "../src/code/layout";
import * as codeView from "../src/code/view";
import { BOOT_MS } from "../src/hackos/render";
import { NEW_CHAT_GRACE_MS } from "../src/hackos/view";
import { STALE_S as AROUND_STALE_S } from "../src/around/render";
import { OPEN_MS as SIGHT_OPEN_MS } from "../src/sight/render";
import { OPEN_MS as SKY_OPEN_MS } from "../src/sky/render";
import { ICON as SKY_ICON, ORDER as SKY_ORDER } from "../src/sky/icon";
import * as P from "../src/phosphor";

/** The number a `const NAME = <number>;` line in a source file sets. */
function literal(file: string, name: string): number {
  const match = readFileSync(file, "utf8").match(new RegExp(`const ${name} = ([0-9_]+);`));
  if (!match?.[1]) throw new Error(`${name} not found in ${file}`);
  return Number(match[1].replaceAll("_", ""));
}

describe("Phosphor tokens equal their sources", () => {
  it("re-exports the core constants as they are", () => {
    expect(P.LENS).toBe(board.LENS);
    expect(P.LENS_TILES).toBe(board.LENS_TILES);
    expect(P.STATUS_AT).toBe(board.STATUS_AT);
    expect(P.LIGHT).toBe(hud.LIGHT);
    expect(P.LINE).toBe(text.LINE);
    expect(P.MAX_TEXT_BYTES).toBe(text.MAX_TEXT_BYTES);
    expect(P.INTRO_MS).toBe(SPLASH_MS);
    expect(P.SPLASH_MARK).toBe(MARK);
    expect(P.SEND_TIMEOUT_MS).toBe(PIPE_TIMEOUT);
    expect(P.MIN_SHOWN_MS).toBe(codekit.MIN_SHOWN_MS);
    expect(P.MAX_RECORDING_MS).toBe(codekit.MAX_RECORDING_MS);
  });

  it("the openings are each app's own length", () => {
    expect(P.OPENING_MS).toEqual({
      answers: ANSWERS_OPEN_MS,
      code: MOUNT_MS,
      hackos: BOOT_MS,
      around: literal("src/around/main.ts", "LOAD_MS"),
      sky: SKY_OPEN_MS,
      sight: SIGHT_OPEN_MS,
    });
  });

  it("the input timings are Code's and HackOS's", () => {
    expect(P.MAX_HOLD_MS).toBe(codeView.MAX_HOLD_MS);
    expect(P.MIN_SEEN_MS).toBe(codeView.MIN_SEEN_MS);
    expect(P.ALLOW_DELAY_MS).toBe(codeView.ALLOW_DELAY_MS);
    expect(P.NEW_SESSION_GRACE_MS).toBe(codeView.NEW_SESSION_GRACE_MS);
    expect(P.NEW_SESSION_GRACE_MS).toBe(NEW_CHAT_GRACE_MS);
    expect(P.HINT_MS).toBe(literal("src/sight/main.ts", "HINT_MS"));
    expect(P.STALE_S).toBe(AROUND_STALE_S);
  });

  it("the frame rates are the apps' own", () => {
    expect(P.FPS.intro).toBe(literal("src/core/splash.ts", "FPS"));
    expect(P.FPS.multiTile).toBe(literal("src/sky/main.ts", "OPEN_FPS"));
    expect(P.FPS.multiTile).toBe(literal("src/around/main.ts", "LOAD_FPS"));
    expect(P.FPS.sweep).toBe(literal("src/sky/main.ts", "SWEEP_FPS"));
  });

  it("the layout slots sit where the board puts its text", () => {
    for (const [slot, code] of [
      [P.SLOTS.status, CODE_STATUS],
      [P.SLOTS.prompt, CODE_PROMPT],
      [P.SLOTS.body, CODE_BODY],
      [P.SLOTS.hint, CODE_HINT],
    ] as const) {
      expect([slot.x, slot.y, slot.height]).toEqual([code.x, code.y, code.height]);
    }
    expect(P.SLOTS.body.height / P.LINE).toBe(P.BODY_LINES);
    expect(P.SLOTS.status.x).toBe(board.STATUS_AT.x);
  });

  it("the header numbers are what drawHeader draws", () => {
    const c = board.lensCanvas();
    board.drawHeader(c, SKY_ICON, "18:16");
    const at = (x: number, y: number) => c.pixels[y * P.LENS.width + x];
    expect(at(300, P.HEADER.hairlineY)).toBe(P.RASTER.hairline);
    expect(at(300, P.HEADER.hairlineY - 1)).toBe(0);
    // The icon's first lit cell (row 0, column 5) is 2 x 2 at (10, 2).
    expect(at(P.HEADER.iconX + 5 * P.HEADER.iconCell, P.HEADER.iconY)).toBe(P.RASTER.hot);
    const clock = Array.from({ length: 14 }, (_, y) => at(P.HEADER.clockRight - 2, P.HEADER.clockY + y));
    expect(clock).toContain(P.RASTER.clock);
    expect(P.RASTER.micro).toBe(lv(0.5));
  });

  it("SETTLED is the light an intro cell rests at", () => {
    const frame = renderSplash({ name: "Sky", icon: SKY_ICON, order: SKY_ORDER }, 600);
    const values = new Set(frame);
    expect(values.has(P.SETTLED)).toBe(true);
    expect(values.has(P.HOT)).toBe(true);
    expect([...values].sort((a, b) => a - b)).toEqual([0, P.SETTLED, P.HOT]);
  });

  it("DEPTH is the light drawGraph gives near, middle and far", () => {
    const c = board.lensCanvas();
    // Links: near (z -0.5), middle (z 0), far (z 0.6, dotted). Nodes far apart from the links.
    const points: [number, number, number][] = [
      [-1, 0.5, -0.5], [-0.5, 0.5, -0.5],
      [-1, 0, 0], [-0.5, 0, 0],
      [-1, -0.5, 0.6], [-0.5, -0.5, 0.6],
    ];
    drawGraph(c, { points, links: [[0, 1], [2, 3], [4, 5]] }, { cx: 288, cy: 144, scale: 100, yaw: 0, pitch: 0 });
    const row = (y: number) => [...c.pixels.subarray(y * 576 + 160, y * 576 + 260)];
    const y = (v: number, z: number) => Math.round(144 - v * 100 * (3.4 / (3.4 + z)));
    expect(row(y(0.5, -0.5))).toContain(P.DEPTH.link.near);
    expect(row(y(0, 0))).toContain(P.DEPTH.link.mid);
    expect(row(y(-0.5, 0.6))).toContain(P.DEPTH.link.far);
    expect(row(y(0.5, -0.5))).toContain(P.DEPTH.node.near);
    expect(row(y(0, 0))).toContain(P.DEPTH.node.mid);
    expect(row(y(-0.5, 0.6))).toContain(P.DEPTH.node.far);
  });

  it("the stipples are the patterns in the cited source lines", () => {
    const around = readFileSync("src/around/render.ts", "utf8");
    expect(around).toContain("rail: { alpha: () => 0.75, pattern: [3, 2] }");
    expect(around).toContain("path: { alpha: () => 0.45, pattern: [1, 3] }");
    expect(readFileSync("src/core/three.ts", "utf8")).toContain("LINK.far, 1, 2)");
    expect(readFileSync("src/code/lens.ts", "utf8")).toContain("lv(0.3), 1, 3)");
    expect(P.STIPPLE.far).toEqual([1, 2]);
    expect(P.STIPPLE.divider).toEqual([1, 3]);
    expect(P.STIPPLE.rail).toEqual([3, 2]);
    expect(P.STIPPLE.path).toEqual([1, 3]);
  });
});
