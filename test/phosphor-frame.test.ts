import { describe, expect, it } from "vitest";
import { drawHeader, lensCanvas } from "../src/core/board";
import { LIGHT } from "../src/core/hud";
import * as icon from "../src/core/icon";
import * as splash from "../src/core/splash";
import { textWidth } from "../src/core/text";
import { HINT as ANSWERS_HINT, fitParts } from "../src/answers/view";
import { iconFrame } from "../src/answers/header";
import { iconFrame as codeIconFrame } from "../src/code/glyph";
import { buildMap, renderCodeLens, type LensModel } from "../src/code/lens";
import { ICON as SKY_ICON } from "../src/sky/icon";
import { ICON as HACK_ICON } from "../src/hackos/icon";
import { Header, HintRow, IconMark, Intro, SLOTS, headerStatus, joinParts, playSplash, renderSplash } from "../src/phosphor";

/** The shared frame: the header draws exactly `drawHeader`, the text slots follow the apps' own rules. */
describe("Phosphor frame", () => {
  it("Header draws the same pixels as drawHeader", () => {
    for (const [grid, clock, ox] of [
      [SKY_ICON, "18:16", 0],
      [SKY_ICON, "09:05", 300],
      [HACK_ICON, "23:59", 0],
      [iconFrame("thinking", 0.4, 0, 0), "12:00", 0],
    ] as const) {
      const want = lensCanvas();
      drawHeader(want, grid, clock, ox);
      const got = lensCanvas();
      Header(got, { icon: grid, clock, ox });
      expect(Buffer.compare(Buffer.from(got.pixels), Buffer.from(want.pixels))).toBe(0);
    }
  });

  it("Header is the frame of Code's lens (its blank scene, no tabs)", () => {
    const model: LensModel = {
      scene: "blank", icon: "busy", level: 0, clock: "18:16", tabs: [], rows: 0, elapsed: "0:00",
      steps: { count: 0, atLeast: false }, files: { count: 0, atLeast: false }, diff: null,
      map: buildMap("demo", [], [], null), tag: null, network: false, remaining: 0,
    };
    const code = lensCanvas();
    renderCodeLens(code, model, 1.3);
    const ours = lensCanvas();
    Header(ours, { icon: codeIconFrame("busy", 1.3, 0), clock: "18:16" });
    expect(Buffer.compare(Buffer.from(ours.pixels), Buffer.from(code.pixels))).toBe(0);
  });

  it("Header returns the status cell: light 3, parts fitted like Answers' fitParts", () => {
    const c = lensCanvas();
    expect(Header(c, { icon: SKY_ICON, clock: "18:16", status: "Listening" })).toEqual({ content: "Listening", color: LIGHT.near });
    const long = ["Answer", "2/3", "a very long part that cannot fit in the status line at all, not even close to it"];
    const width = 200;
    expect(headerStatus(long, width).content).toBe(fitParts(long.join("  ·  "), width));
    expect(headerStatus(long, width).content).toBe("Answer  ·  2/3");
    expect(textWidth(headerStatus("x".repeat(200)).content)).toBeLessThanOrEqual(SLOTS.status.width);
    expect(headerStatus("")).toEqual({ content: "", color: LIGHT.near });
  });

  it("HintRow writes the hints the apps write, at light 1", () => {
    expect(HintRow([["Tap", "pause"], ["Double tap", "clear"], ["Hold", "save"]])).toEqual({ content: ANSWERS_HINT, color: LIGHT.ambient });
    expect(HintRow([])).toEqual({ content: "", color: LIGHT.ambient });
    const narrow = HintRow([["Tap", "pause"], ["Double tap", "clear"], ["Hold", "save"]], textWidth("Tap pause  ·  Double tap clear") + 2);
    expect(narrow.content).toBe("Tap pause  ·  Double tap clear");
    expect(joinParts(["a", "", "b"], 576)).toBe("a  ·  b");
  });

  it("Intro and IconMark are the core's own", () => {
    expect(playSplash).toBe(splash.playSplash);
    expect(renderSplash).toBe(splash.renderSplash);
    expect(Intro.play).toBe(splash.playSplash);
    expect(Intro.render).toBe(splash.renderSplash);
    expect(Intro.param("?intro=0")).toEqual({ skip: true, freezeMs: null });
    expect(IconMark).toBe(icon.IconMark);
  });
});
