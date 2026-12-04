import { describe, expect, it } from "vitest";
import { ServerMessageSchema } from "../src/core/protocol";
import { scene } from "../src/answers/demo";

/** The Answers scenes of the store listing: a notes repository, the recall card and the notes behind an answer. */
const NAMES = ["store-answer", "store-recall", "store-notes"];

describe("the store scenes of Answers", () => {
  it.each(NAMES)("%s has the engine's vault graph", (name) => {
    const vault = scene(name, 1_000).state.vault!;
    expect(vault).toBeTruthy();
    expect(vault.nodes.length).toBeGreaterThan(5);
    expect(vault.total).not.toBeNull();
    // Laid out from the engine's own nodes, not the board's.
    expect(vault.nodes.map((n) => n.title)).not.toContain("Northwind");
    expect(ServerMessageSchema.safeParse({ type: "vault_graph", nodes: vault.nodes, links: vault.graph.links.map(([a, b]) => [vault.nodes[a]!.id, vault.nodes[b]!.id]), total: vault.total }).success).toBe(true);
  });

  it("the recall scene feeds a cue that passes the protocol and names a person of the vault", () => {
    const s = scene("store-recall", 1_000);
    expect(s.cue).toBe(true);
    expect(ServerMessageSchema.safeParse({ type: "recall", ...s.cueData }).success).toBe(true);
    expect(s.state.vault!.nodes.find((n) => n.id === s.cueData!.id)!.title).toBe(s.cueData!.name);
  });

  it("the notes scene shows notes that are in the vault; the answer scene shows none", () => {
    const notes = scene("store-notes", 1_000);
    const titles = notes.state.vault!.nodes.map((n) => n.title);
    expect(notes.state.notes!.length).toBeGreaterThan(0);
    for (const title of notes.state.notes!) expect(titles).toContain(title);
    expect(scene("store-answer", 1_000).state.notes).toEqual([]);
  });

  it("the sideload scenes still use the board's vault", () => {
    expect(scene("answer", 1_000).vault).toBe(true);
    expect(scene("recall", 1_000).cueData).toBeUndefined();
  });
});
