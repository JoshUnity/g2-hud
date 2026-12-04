import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_LINKS, MAX_NODES, buildGraph, graphForCue, withSubject, type SentGraph } from "../server/graph";
import { strongestKeys } from "../server/persongraph";
import { buildIndex, fold } from "../server/recall";
import { parseNote, type VaultNote } from "../server/vaultparse";
import { createAnswersEngine } from "../src/store/answers";
import type { Engine } from "../src/store/backend";
import { memoryNoteCache } from "../src/store/vaultscan";
import { buildVault, linkedNodes } from "../src/answers/vault";
import { acceptCue, exploreGesture, initialState, screen, stepCue, type HudState } from "../src/answers/view";
import { GITHUB, SETTINGS, services, sse } from "./answerskit";
import { rig } from "./storekit";

/**
 * A cue for a subject outside the 80-node vault graph (people come first, by name, so a person late in the alphabet
 * of a big vault has no node): the engine sends a graph with a node for them before the cue, the cue points at it,
 * and the page shows the full Recall view and opens Explore. Made-up vault.
 */

afterEach(() => vi.useRealTimers());

const NOW = new Date(2026, 11, 4, 12).getTime();
const CONFIG = { people: ["People"], meetings: "Meetings", exclude: [] as string[] };
const person = (body: string) => `---\ntags: [person]\n---\n${body}\n`;

const alex = (i: number) => `Alex${String((i + 85) % 85).padStart(2, "0")} Morgan`;

/**
 * 85 people, "Alex00 Morgan" to "Alex84 Morgan", in a ring where each links the next two (4 links each), and
 * Zoe Zimmer, who has only one graph link (a meeting with Alex01). Alex02 and Alex03 name her in their text.
 */
function files(): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < 85; i++) out[`People/${alex(i)}.md`] = person(`Friend of [[${alex(i + 1)}]] and [[${alex(i + 2)}]].${i === 2 || i === 3 ? " Works with Zoe Zimmer." : ""}`);
  out["People/Zoe Zimmer.md"] = person("Zoe Zimmer runs the bakery.");
  out["Meetings/2026-11-20 10-00 Bakery sync.md"] = `---\ntags: [meeting]\npeople: ["Zoe Zimmer", "Alex01 Morgan"]\n---\n## Summary\n\nZoe Zimmer showed the new menu.\n`;
  return out;
}

function vault() {
  const notes = Object.entries(files()).flatMap(([path, text]) => parseNote(path, text, 0, CONFIG) ?? []) as VaultNote[];
  const index = buildIndex(notes, [], ["Josh Hendriks"]);
  return { notes, index, zoe: index.names.get(fold("Zoe Zimmer"))!.id! };
}

describe("a node for the cue's subject", () => {
  const { notes, index, zoe } = vault();
  const base = buildGraph(index, notes);

  it("keeps the 80 best connected nodes, with real links: the least connected person is missing", () => {
    expect(base.nodes).toHaveLength(MAX_NODES);
    expect(base.ids.has(zoe)).toBe(false);
    expect(base.nodes.map((n) => n.title)).not.toContain("Bakery sync");
    expect(base.links.length).toBeGreaterThan(100);
  });

  it("takes the weakest nodes' places for her and her 3 strongest neighbours, linked first, within every limit", () => {
    const before = JSON.stringify([base.nodes, base.links]);
    const keys = strongestKeys(index, notes, zoe, NOW);
    const g = withSubject(index, notes, base, zoe, new Set(), keys)!;
    expect(JSON.stringify([base.nodes, base.links])).toBe(before);
    const node = g.ids.get(zoe)!;
    expect(g.nodes).toHaveLength(MAX_NODES);
    expect(g.nodes[node]).toEqual({ id: node, title: "Zoe Zimmer", kind: "person" });
    expect(g.links.length).toBeLessThanOrEqual(MAX_LINKS);
    // The Recall view lights the first 3 links of her node: her strongest neighbours, the meeting among them.
    const lit = linkedNodes(buildVault({ nodes: g.nodes, links: g.links }), node, 3).map((i) => g.nodes[i]!.title);
    expect(lit).toHaveLength(3);
    expect(lit).toContain("Bakery sync");
    for (const title of lit) expect(["Bakery sync", "Alex01 Morgan", "Alex02 Morgan", "Alex03 Morgan"]).toContain(title);
    expect(new Set(g.nodes.map((n) => n.title)).size).toBe(MAX_NODES);
    expect([...g.ids.values()].filter((n) => n === node)).toHaveLength(1);
  });

  it("never takes the place of a pinned node (the latest cues), and pins the subject's node", () => {
    const sent: SentGraph = { base: "b", graph: base, pinned: [] };
    const keys = strongestKeys(index, notes, zoe, NOW);
    const first = graphForCue(index, notes, sent, zoe, keys);
    expect(first.changed).toBe(true);
    const node = first.sent.graph.ids.get(zoe)!;
    expect(first.sent.pinned).toHaveLength(4);
    expect(first.sent.pinned[3]).toBe(node);
    const again = graphForCue(index, notes, first.sent, zoe, keys);
    expect(again.changed).toBe(false);
    // Pin every node but one: that one is the only place left.
    const all = base.nodes.map((n) => n.id);
    const only = withSubject(index, notes, base, zoe, new Set(all.slice(0, -1)))!;
    expect(only.ids.get(zoe)).toBe(all[all.length - 1]);
    expect(withSubject(index, notes, base, zoe, new Set(all))).toBeNull();
  });

  it("is added, not swapped in, while the graph has room", () => {
    const small = buildGraph(buildIndex(notes.slice(0, 5), [], ["Josh Hendriks"]), notes.slice(0, 5));
    const g = withSubject(index, notes, small, zoe)!;
    expect(g.nodes).toHaveLength(small.nodes.length + 1);
    expect(g.ids.get(zoe)).toBe(small.nodes.length);
  });
});

describe("the store engine and the page, for a person outside the graph", () => {
  it("sends the graph with her node before the cue; the page shows the Recall graph view and opens Explore", async () => {
    const svc = services({ repo: { files: files() }, claude: () => sse(["- She runs the bakery."]) });
    const r = rig({ ...SETTINGS, vault: { ...GITHUB, recallFolders: ["People", "Meetings"] } } as never, svc.fetch);
    const engine: Engine = createAnswersEngine({ cache: memoryNoteCache, audioGapMs: 5 })(r.ctx);
    await vi.waitFor(() => expect(r.of("vault_graph")).toHaveLength(1));
    const first = r.of("vault_graph")[0]!;
    expect(first.nodes.map((n) => n.title)).not.toContain("Zoe Zimmer");

    engine.onMessage({ type: "ask", text: "What does Zoe Zimmer think of the menu?" });
    await vi.waitFor(() => expect(r.of("recall")).toHaveLength(1));
    const types = r.messages.map((m) => m.type);
    expect(types.indexOf("recall")).toBeGreaterThan(types.lastIndexOf("vault_graph"));
    const second = r.of("vault_graph")[1]!;
    const cue = r.of("recall")[0]!;
    expect(second.nodes).toHaveLength(MAX_NODES);
    expect(second.nodes[cue.id!]!.title).toBe("Zoe Zimmer");
    expect(cue.graph?.connections.length).toBeGreaterThan(0);

    // The page, fed the same messages: the full Recall view (not the two text lines), then Explore.
    let state: HudState = { ...initialState(), mode: "listening", vault: buildVault(second) };
    state = { ...state, cue: acceptCue(null, cue, NOW) };
    state = { ...state, cue: stepCue(state, NOW).cue };
    const s = screen(state, new Date(NOW));
    expect(s.recall?.focus).toBe(cue.id);
    expect(s.recall?.linked).toHaveLength(3);
    expect(s.status.content).toBe("Recall  ·  Swipe to explore");
    expect(s.question.content).toBe("");
    const opened = exploreGesture(state, "down", 1, NOW + 500)!;
    expect(opened.state.explore?.data.name).toBe("Zoe Zimmer");
    expect(opened.state.explore?.focus).toBe(cue.id);
    engine.stop();
  });
});
