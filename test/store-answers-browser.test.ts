import { afterEach, describe, expect, it, vi } from "vitest";
import type { Segment } from "../server/segmenter";
import { frame } from "./answerskit";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

/**
 * A WebView has no `process` and no `Buffer`. A module that reads either while it loads breaks the page, so the
 * modules of the Answers engine are loaded here with both gone, and the shared pieces that do the work (segmenter,
 * note parser, recall index, graph, prompt, meeting note, base64) are run in that state too.
 * (The fake network of the other tests needs Node's own Buffer, so they run with it.)
 */
describe("the Answers engine in a page with no Node", () => {
  it("loads, and its shared pieces run, with no process and no Buffer", async () => {
    vi.resetModules();
    vi.stubGlobal("process", undefined);
    vi.stubGlobal("Buffer", undefined);
    // engines.ts reads import.meta.env, which vitest builds from `process`; the real build replaces it with a value.
    const engine = await import("../src/store/answers");
    const { ANSWERS_SETUP } = await import("../src/store/setup/answers");
    const { Segmenter } = await import("../server/segmenter");
    const { parseNote } = await import("../server/vaultparse");
    const { buildIndex, RecallTracker } = await import("../server/recall");
    const { buildGraph } = await import("../server/graph");
    const { buildSystemPrompt, userContent } = await import("../server/prompt");
    const { renderNote } = await import("../server/notes");
    const { encodeBase64, decodeBase64 } = await import("../src/store/base64");
    const { toWav } = await import("../src/store/speech");
    const { vaultConfig } = await import("../server/vaultparse");

    expect(typeof engine.answersEngine).toBe("function");
    expect(ANSWERS_SETUP.sections).toHaveLength(4);

    const segments: Segment[] = [];
    const segmenter = new Segmenter((s) => segments.push(s));
    for (let i = 0; i < 6; i++) segmenter.push(frame(true), "other");
    for (let i = 0; i < 8; i++) segmenter.push(frame(false), "other");
    expect(segments).toHaveLength(1);
    expect(toWav(segments[0]!.pcm).length).toBe(44 + segments[0]!.pcm.length);

    const config = vaultConfig({ RECALL_FOLDERS: "People", OBSIDIAN_VAULT: "r", HUD_USER_NAME: "Josh" })!;
    const note = parseNote("People/Sarah Chen.md", "---\ntags: [person]\n---\nSarah Chen leads partnerships.\n\nMore text here.", 0, config);
    expect(note).toMatchObject({ title: "Sarah Chen", kind: "person" });
    const index = buildIndex([note as never], [], config.self);
    expect(buildGraph(index, [note as never]).nodes.map((n) => n.title)).toEqual(["Sarah Chen"]);
    const tracker = new RecallTracker(() => index, { cue: true, topicLines: 16 });
    expect(tracker.observe("Is Sarah coming?", { typed: true, now: 1 })?.name).toBe("Sarah Chen");

    expect(buildSystemPrompt({ userName: "Josh", context: "x", pastMeetings: "", vaultRecall: true })).toContain("<vault_notes>");
    expect(userContent([{ speaker: "other", text: "Hi there?" }], "")).toContain("Them: Hi there?");
    expect(renderNote("T", null, [{ at: new Date(0), speaker: "self", text: "x" }], [])).toContain("# T");
    expect(new TextDecoder().decode(decodeBase64(encodeBase64("Café ☕")))).toBe("Café ☕");
  });
});
