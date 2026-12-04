import { OsEventTypeList, StartUpPageCreateResult, type EvenHubEvent } from "@evenrealities/even_hub_sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LENS } from "../src/core/board";
import { HEADER_TILES, RETICLE_BOX, openingValue, renderLens } from "../src/sight/render";
import { AIM, DEFAULT_STATE, LEVELS, RETICLES, RETICLE_SIZE, parseState, renderReticle, statusText, stepLevel, stepShape } from "../src/sight/reticles";

const at = (frame: Uint8Array, x: number, y: number) => frame[y * RETICLE_SIZE + x] ?? 0;

describe("reticles", () => {
  it("has eight shapes with unique ids and names", () => {
    expect(RETICLES).toHaveLength(8);
    expect(new Set(RETICLES.map((r) => r.id)).size).toBe(8);
    expect(new Set(RETICLES.map((r) => r.name)).size).toBe(8);
  });

  it.each(RETICLES.map((r, i) => [r.id, i] as const))("%s lights the aim point, is a mirror image and keeps an 8 px margin", (_id, i) => {
    const frame = renderReticle(i, 255);
    expect(at(frame, AIM, AIM)).toBe(255);
    for (let y = 0; y < RETICLE_SIZE; y++) {
      for (let x = 0; x < RETICLE_SIZE; x++) {
        const v = at(frame, x, y);
        if (v === 0) continue;
        expect([x, y].every((n) => n >= 8 && n < RETICLE_SIZE - 8), `lit pixel (${x}, ${y})`).toBe(true);
        expect(at(frame, 2 * AIM - x, y), `mirror of (${x}, ${y})`).toBe(v);
      }
    }
  });

  it("draws every shape differently", () => {
    const keys = RETICLES.map((_, i) => renderReticle(i, 255).join(""));
    expect(new Set(keys).size).toBe(RETICLES.length);
  });

  it("draws at one flat value for each light level", () => {
    for (const level of LEVELS) {
      const values = new Set(renderReticle(2, level.value));
      expect([...values].sort((a, b) => a - b)).toEqual([0, level.value]);
    }
  });

  it("centres the reticle image on the lens", () => {
    expect(RETICLE_BOX.x + AIM).toBe(LENS.width / 2);
    expect(RETICLE_BOX.y + AIM).toBe(LENS.height / 2);
    for (const box of [...HEADER_TILES, RETICLE_BOX]) {
      expect(box.width).toBeLessThanOrEqual(288);
      expect(box.height).toBeLessThanOrEqual(144);
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(20);
    }
  });

  it("leaves the lens dark outside the header and the reticle", () => {
    const lens = renderLens("12:34", { shape: 2, value: 255 });
    for (let y = 32; y < LENS.height; y++) {
      for (let x = 0; x < LENS.width; x++) {
        const inside = x >= RETICLE_BOX.x && x < RETICLE_BOX.x + RETICLE_BOX.width && y >= RETICLE_BOX.y && y < RETICLE_BOX.y + RETICLE_BOX.height;
        if (!inside) expect(lens[y * LENS.width + x], `(${x}, ${y})`).toBe(0);
      }
    }
    expect(lens[(LENS.height / 2) * LENS.width + LENS.width / 2]).toBe(255);
  });

  it("steps the light up during the opening, never above the chosen level", () => {
    expect(openingValue(0, 255)).toBeLessThan(openingValue(0.5, 255));
    expect(openingValue(0.5, 255)).toBeLessThan(255);
    expect(openingValue(1, 255)).toBe(255);
    expect(openingValue(0.5, LEVELS[2].value)).toBeLessThanOrEqual(LEVELS[2].value);
  });
});

describe("sight state", () => {
  it("wraps the shape both ways and the light from Low to High", () => {
    expect(stepShape(DEFAULT_STATE, -1).shape).toBe(RETICLES.length - 1);
    expect(stepShape({ shape: RETICLES.length - 1, level: 0 }, 1).shape).toBe(0);
    expect(stepLevel({ shape: 0, level: LEVELS.length - 1 }).level).toBe(0);
  });

  it("reads a saved state and falls back on anything else", () => {
    expect(parseState('{"shape":3,"level":1}')).toEqual({ shape: 3, level: 1 });
    for (const raw of [null, "", "not json", "[]", "null", '{"shape":99,"level":0}', '{"shape":1.5,"level":0}', '{"shape":"2","level":0}', '{"shape":1}']) {
      expect(parseState(raw), String(raw)).toEqual(DEFAULT_STATE);
    }
  });

  it("names the shape and the light in the status line", () => {
    expect(statusText({ shape: 2, level: 1 })).toBe("Sight  ·  Holo  ·  Mid");
  });
});

describe("sight on the glasses (live path)", () => {
  afterEach(() => {
    vi.doUnmock("@evenrealities/even_hub_sdk");
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  async function boot() {
    vi.resetModules();
    vi.stubGlobal("location", { search: "?intro=0&load=off" });
    const listeners = new Set<(e: EvenHubEvent) => void>();
    const texts: { name: string; content: string }[] = [];
    const images: string[] = [];
    const page: unknown[] = [];
    const shutDown = vi.fn(async () => true);
    const bridge = {
      createStartUpPageContainer: async (spec: unknown) => (page.push(spec), StartUpPageCreateResult.success),
      rebuildPageContainer: async () => true,
      textContainerUpgrade: async (u: { containerName: string; content: string }) => (texts.push({ name: u.containerName, content: u.content }), true),
      updateImageRawData: async (u: { containerName: string }) => (images.push(u.containerName), 0),
      shutDownPageContainer: shutDown,
      onEvenHubEvent: (fn: (e: EvenHubEvent) => void) => (listeners.add(fn), () => listeners.delete(fn)),
    };
    vi.doMock("@evenrealities/even_hub_sdk", async (importOriginal) => ({
      ...(await importOriginal<typeof import("@evenrealities/even_hub_sdk")>()),
      waitForEvenAppBridge: async () => bridge,
    }));
    await import("../src/sight/main");
    // One listener for the early exit, one for the page.
    await vi.waitFor(() => expect(listeners.size).toBe(2));
    const fire = (eventType?: OsEventTypeList) => {
      for (const l of [...listeners]) l({ textEvent: eventType === undefined ? {} : { eventType } } as EvenHubEvent);
    };
    const exit = () => {
      for (const l of [...listeners]) l({ sysEvent: { eventType: OsEventTypeList.SYSTEM_EXIT_EVENT } } as EvenHubEvent);
    };
    return { page, texts, images, fire, exit, listeners, shutDown };
  }

  it("opens one page with the header, the reticle, the status and the hint, and only the hint takes input", async () => {
    const t = await boot();
    const spec = t.page[0] as { containerTotalNum: number; imageObject: { containerName: string }[]; textObject: { containerName: string; isEventCapture: number; content: string }[] };
    expect(spec.containerTotalNum).toBe(5);
    expect(spec.imageObject.map((i) => i.containerName)).toEqual(["hdr-l", "hdr-r", "reticle"]);
    expect(spec.textObject.map((x) => [x.containerName, x.isEventCapture])).toEqual([["status", 0], ["hint", 1]]);
    expect(spec.textObject[0]?.content).toBe("Sight  ·  Dot  ·  High");
    expect(spec.textObject[1]?.content).toMatch(/Swipe shape/);
    await vi.waitFor(() => expect(t.images).toContain("reticle"));
    t.exit();
  });

  it("swipes through the shapes, taps through the light, and double tap asks to exit", async () => {
    const t = await boot();
    await vi.waitFor(() => expect(t.images).toContain("reticle"));
    const sent = t.images.filter((n) => n === "reticle").length;
    t.fire(OsEventTypeList.SCROLL_BOTTOM_EVENT);
    await vi.waitFor(() => expect(t.texts.at(-1)).toEqual({ name: "status", content: "Sight  ·  Ring  ·  High" }));
    await vi.waitFor(() => expect(t.images.filter((n) => n === "reticle").length).toBe(sent + 1));
    t.fire(OsEventTypeList.SCROLL_TOP_EVENT);
    t.fire(OsEventTypeList.SCROLL_TOP_EVENT);
    await vi.waitFor(() => expect(t.texts.at(-1)?.content).toBe("Sight  ·  Scope  ·  High"));
    // A tap has no eventType.
    t.fire(undefined);
    await vi.waitFor(() => expect(t.texts.at(-1)?.content).toBe("Sight  ·  Scope  ·  Mid"));
    t.fire(OsEventTypeList.DOUBLE_CLICK_EVENT);
    expect(t.shutDown).toHaveBeenCalledWith(1);
    t.exit();
    expect(t.listeners.size).toBe(0);
    const count = t.texts.length;
    t.fire(OsEventTypeList.SCROLL_BOTTOM_EVENT);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(t.texts.length).toBe(count);
  });
});
