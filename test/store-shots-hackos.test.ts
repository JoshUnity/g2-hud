import { describe, expect, it } from "vitest";
import { HackViewSchema } from "../src/core/protocol";
import { DEMO_SCENES, STORE_SCENES, demoScreen, demoView } from "../src/hackos/demo";
import { defaultModel } from "../src/store/chat";

/** The HackOS scenes of the store listing: a hosted model, and no speed bars (Anthropic reports no count while it streams). */
const NAMES = ["store-thinking", "store-answering", "store-done"];

describe("the store scenes of HackOS", () => {
  it("are the named ones, and not among the sideload scenes", () => {
    expect([...STORE_SCENES].sort()).toEqual([...NAMES].sort());
    for (const name of NAMES) expect(DEMO_SCENES).not.toContain(name);
  });

  it.each(NAMES)("%s passes the protocol and names the default hosted model", (scene) => {
    const view = demoView(scene, 10_000_000)!;
    expect(HackViewSchema.safeParse(view).success).toBe(true);
    expect(view.model).toBe(defaultModel("anthropic"));
    expect(view.model).not.toMatch(/qwen/i);
    // No speed meter: no samples.
    expect(view.rate ?? []).toEqual([]);
  });

  it.each(NAMES)("%s draws without a speed meter", (scene) => {
    const screen = demoScreen(scene, 0, new Date(2026, 10, 25, 18, 16))!;
    expect(JSON.stringify(screen)).not.toMatch(/TOK\/S|QWEN/i);
  });

  it("a thinking scene starts a few seconds before the page opens", () => {
    expect(demoView("store-thinking", 100_000)!.startedAt).toBe(96_000);
    expect(demoView("store-done", 100_000)!.startedAt).toBeNull();
  });
});
