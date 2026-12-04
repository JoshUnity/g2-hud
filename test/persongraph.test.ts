import { describe, expect, it } from "vitest";
import { ABOUT_CHARS, DETAIL_CHARS, DETAIL_LINES, MAX_CONNECTIONS, personDetail, personGraph, recallDetail, recallGraph } from "../server/persongraph";
import { RecallTracker, buildIndex, cueFor, fold, type RecallIndex } from "../server/recall";
import { isBlocked, parseNote, parseNoteFull, type BlockedNote, type VaultNote } from "../server/vaultparse";
import { ClientMessageSchema, RecallGraphSchema, ServerMessageSchema } from "../src/core/protocol";

/**
 * Person recall from importer notes and the person graph (server/persongraph.ts), on made-up vaults:
 * the importer's disclaimer is skipped and its bullets read as facts, hand-written text wins, and a person's
 * graph holds every connection, ranked, within its limits and never with a blocked, excluded or own note.
 */

const NOW = new Date(2026, 11, 4, 12).getTime();
const CONFIG = { people: ["People"], meetings: "Meetings", exclude: ["Vault/Secret"] };
const MARK = "ZEBULON";

/** An importer block in the format of grok-vault-intake. */
const intake = (bullets: string[]) =>
  [
    "<!-- grok-intake:start -->",
    "## From AI transcripts (grok-vault-intake)",
    "",
    "*Added on 2026-12-04. Check a fact before you rely on it.*",
    "",
    ...bullets,
    "<!-- grok-intake:end -->",
  ].join("\n");

const MIRA = `---
tags: ["person"]
source: "grok-vault-intake"
---
# Mira Holt

${intake([
  "- 2026-08-03 · Family · Who: Mira is a cousin who runs a bakery in Ghent. · Josh promised or did: Offered to fix her shop website. [transcript](<Chats/Claude/2026-08-03 Bakery site help [019fc76a].md>)",
  "- 2026-09-10 · Work · Who: Bakery owner in Ghent, works with [[Tom Baker]]. · Asked: How to price wedding cakes · Josh promised or did: Sent a pricing sheet [transcript](<Chats/Claude/2026-09-10 Cake pricing [0aa1beef].md>)",
  "- 2026-07-01 · Admin · Who: Mira, reach her at mira@example.com · Josh promised or did: Booked the venue [transcript](<Vault/Secret/2026-07-01 Venue [0bb2].md>)",
])}
`;

const HAND = `---
tags: [person]
---
# Lena Park

Lena runs the studio's print shop. She likes early calls.

${intake(["- 2026-10-01 · Work · Who: Printer in Utrecht. · Josh promised or did: Sent the poster files [transcript](<Chats/Codex/2026-10-01 Posters [0cc3].md>)"])}
`;

const SUMMARISED = `---
tags: [person]
---
# Omar Diaz

<!-- vf:rich:start -->
## WHO
Omar is the landlord of the studio.

*Summarised by Claude Opus on 2026-12-04 from messages up to 2026-12-03. Check a fact before you rely on it.*
<!-- vf:rich:end -->
`;

const ONLY_DISCLAIMER = `---
tags: [person]
---
*Mined from 3 chats on 2026-12-04. A model made this from chat logs: check a fact before you rely on it.*

Pia Novak builds furniture.
`;

const TOM = `---
tags: [person]
---
Tom Baker is a carpenter. He made the bakery counter for [[Mira Holt]].
`;

const MEETING = `---
tags: [meeting]
people: ["Mira Holt", "Tom Baker"]
---
## Summary

Mira Holt and Tom Baker planned the shop counter. Mira wants it done by March.

## Decisions

- Oak, not pine

## Action items

- [ ] **Me:** Send Mira the drawings
`;

const PROJECT = `# Bakery site

The new site for [[Mira Holt]]. Mira wants online orders. Tom Baker builds the counter photos page.
`;

const DAILY = `Coffee with [[Mira Holt]] at the market. ${MARK} diary prose.

- [ ] Call Mira about the oven
`;

const SECRET_PERSON = `---
recall: false
tags: [person]
---
Dana Quill is private. ${MARK}
`;

const SECRET_MEETING = `---
recall: false
tags: [meeting]
people: ["Mira Holt"]
---
## Summary

${MARK} Secret meeting with Mira.
`;

/** A meeting whose title names the blocked person: it must never appear, not even its title. */
const NAMES_BLOCKED = `---
tags: [meeting]
people: ["Mira Holt"]
---
## Summary

Mira asked about the counter.
`;

const OWN = `---
tags: [person]
---
Josh Hendriks. I promised [[Mira Holt]] a website. ${MARK}
`;

const FILES: Record<string, string> = {
  "People/Mira Holt.md": MIRA,
  "People/Lena Park.md": HAND,
  "People/Omar Diaz.md": SUMMARISED,
  "People/Pia Novak.md": ONLY_DISCLAIMER,
  "People/Tom Baker.md": TOM,
  "People/Dana Quill.md": SECRET_PERSON,
  "People/Josh Hendriks.md": OWN,
  "Meetings/2026-11-20 10-00 Counter planning.md": MEETING,
  "Meetings/2026-11-21 10-00 Secret sync.md": SECRET_MEETING,
  "Meetings/2026-11-22 10-00 Dana Quill and Mira.md": NAMES_BLOCKED,
  "Projects/Bakery site.md": PROJECT,
  "Daily/2026-11-30.md": DAILY,
};

function vaultOf(files: Record<string, string>): { notes: VaultNote[]; blocked: BlockedNote[]; index: RecallIndex; diary: Map<string, string[]> } {
  const notes: VaultNote[] = [];
  const blocked: BlockedNote[] = [];
  const diary = new Map<string, string[]>();
  for (const [path, text] of Object.entries(files)) {
    const { note, diary: prose } = parseNoteFull(path, text, 0, CONFIG);
    if (!note) continue;
    if (isBlocked(note)) blocked.push(note);
    else notes.push(note);
    if (prose.length > 0 && !isBlocked(note)) diary.set(path, prose);
  }
  return { notes, blocked, index: buildIndex(notes, blocked, ["Josh Hendriks"]), diary };
}

const note = (path: string) => {
  const parsed = parseNote(path, FILES[path]!, 0, CONFIG);
  if (!parsed || isBlocked(parsed)) throw new Error("no note " + path);
  return parsed;
};
const idOf = (index: RecallIndex, name: string) => index.names.get(fold(name))!.id!;

describe("importer notes", () => {
  it("skips the disclaimer and reads the bullets as items, newest first", () => {
    const mira = note("People/Mira Holt.md");
    expect(JSON.stringify(mira)).not.toMatch(/Added on|Check a fact|From AI transcripts|grok-intake/);
    expect(mira.items!.map((i) => i.area)).toEqual(["Work", "Family", "Admin"]);
    const [work, family] = mira.items!;
    expect(work).toMatchObject({ who: "Bakery owner in Ghent, works with Tom Baker.", asked: "How to price wedding cakes", did: "Sent a pricing sheet", intake: true });
    expect(work!.source).toEqual({ path: "Chats/Claude/2026-09-10 Cake pricing [0aa1beef]", label: "transcript" });
    expect(family!.date).toBe(new Date(2026, 7, 3).getTime());
    // A wiki link in a field is a link of the note.
    expect(mira.links).toContain("Tom Baker");
  });

  it("uses the newest Who as the lead when the note has no text of its own", () => {
    const mira = note("People/Mira Holt.md");
    expect(mira.lead).toBe("Bakery owner in Ghent, works with Tom Baker.");
    expect(mira.paras[0]).toContain("Did: Sent a pricing sheet");
  });

  it("keeps the hand-written lead, and the importer's lines after it", () => {
    const lena = note("People/Lena Park.md");
    expect(lena.lead).toBe("Lena runs the studio's print shop. She likes early calls.");
    expect(lena.paras).toEqual(["2026-10-01 · Work · Who: Printer in Utrecht. · Did: Sent the poster files"]);
  });

  it("skips other importers' and models' disclaimers wherever they stand", () => {
    expect(note("People/Omar Diaz.md").lead).toBe("Omar is the landlord of the studio.");
    expect(note("People/Pia Novak.md").lead).toBe("Pia Novak builds furniture.");
    for (const path of ["People/Omar Diaz.md", "People/Pia Novak.md"]) expect(JSON.stringify(note(path))).not.toMatch(/check a fact|Summarised|Mined from/i);
  });

  it("drops a field the line filter refuses, and a source in an excluded or hidden folder", () => {
    const admin = note("People/Mira Holt.md").items!.find((i) => i.area === "Admin")!;
    expect(admin.who).toBe("");
    expect(admin.did).toBe("Booked the venue");
    expect(admin.source).toBeNull();
    const hidden = parseNote("People/X Y.md", intake(["- 2026-01-01 · A · Who: Someone. [transcript](<.secret/chat.md>)", "- 2026-01-02 · B · Who: Other. [web](https://example.com/x)"]), 0, CONFIG) as VaultNote;
    expect(hidden.items!.map((i) => i.source)).toEqual([null, null]);
  });

  it("reads dated bullets that cite a note in a folder, outside a block, and never a daily note's prose", () => {
    const timeline = parseNote("People/Ann Lee.md", "Ann is a neighbour.\n\n- 2026-11-30 · Chat · 5 messages · [[Life/Chats/Ann Lee/2026-11|WhatsApp]]\n- 2026-11-29 · no link here\n", 0, CONFIG) as VaultNote;
    expect(timeline.items).toEqual([
      { date: new Date(2026, 10, 30).getTime(), area: "Chat", who: "", asked: "", did: "", text: "5 messages", source: { path: "Life/Chats/Ann Lee/2026-11", label: "WhatsApp" }, intake: false },
    ]);
    const daily = note("Daily/2026-11-30.md");
    expect(daily.lines).toEqual(["Open: Call Mira about the oven"]);
    expect(JSON.stringify(daily)).not.toContain(MARK);
  });

  it("cues the importer's facts: the lead, then what was done, newest first", () => {
    const { index } = vaultOf(FILES);
    const cue = cueFor(index.subjects.get(idOf(index, "Mira Holt"))!, new Date(NOW), index)!;
    expect(cue.card?.lead).toBe("Bakery owner in Ghent, works with Tom Baker.");
    // As before: the newest meeting (left out here: its title names a blocked note) and the open task, then the lead;
    // then the importer's facts, 3 at most.
    expect(cue.facts).toEqual(["Open: Send Mira the drawings", "Bakery owner in Ghent, works with Tom Baker.", "10 Sep  ·  Sent a pricing sheet"]);
    const alone = vaultOf({ "People/Mira Holt.md": MIRA });
    const only = cueFor(alone.index.subjects.get(idOf(alone.index, "Mira Holt"))!, new Date(NOW), alone.index)!;
    expect(only.facts).toEqual(["Bakery owner in Ghent, works with Tom Baker.", "10 Sep  ·  Sent a pricing sheet", "3 Aug  ·  Offered to fix her shop website."]);
    expect(JSON.stringify(cue)).not.toMatch(/Added on|Check a fact/);
  });
});

describe("personGraph", () => {
  const { notes, index, diary } = vaultOf(FILES);
  const mira = idOf(index, "Mira Holt");
  const graph = personGraph(index, notes, mira, NOW, diary)!;
  const byTitle = (title: string) => graph.connections.find((c) => c.title === title);

  it("holds the meetings, projects, daily notes, chats and people connected to the person", () => {
    expect(graph.name).toBe("Mira Holt");
    expect(byTitle("Counter planning")?.kind).toBe("meeting");
    expect(byTitle("Bakery site")?.kind).toBe("project");
    expect(byTitle("2026-11-30")?.kind).toBe("daily");
    expect(byTitle("Tom Baker")?.kind).toBe("person");
    expect(byTitle("Cake pricing")?.kind).toBe("chat");
    expect(byTitle("Bakery site help")?.kind).toBe("chat");
    expect(graph.total).toBe(graph.connections.length);
  });

  it("says what each note says about the person, in short lines", () => {
    expect(byTitle("Counter planning")!.about).toEqual(["Mira Holt and Tom Baker planned the shop counter.", "Mira wants it done by March.", "Open: Me: Send Mira the drawings"]);
    expect(byTitle("Bakery site")!.about[0]).toBe("The new site for Mira Holt.");
    // The lens gets the daily note's sentence that names her (diary prose, lens only), never the rest.
    expect(byTitle("2026-11-30")!.about).toEqual(["Coffee with Mira Holt at the market.", "Open: Call Mira about the oven"]);
    expect(byTitle("Cake pricing")!.about).toEqual(["10 Sep  ·  Sent a pricing sheet"]);
    expect(byTitle("Tom Baker")!.about[0]).toBe("He made the bakery counter for Mira Holt.");
    for (const c of graph.connections) {
      expect(c.title.length).toBeLessThanOrEqual(40);
      expect(c.about.length).toBeLessThanOrEqual(3);
      for (const line of c.about) expect(line.length).toBeLessThanOrEqual(ABOUT_CHARS);
      expect(c.id).toMatch(/^c[0-9a-z]+$/);
    }
    expect(graph.facts[0]).toBe("Bakery owner in Ghent, works with Tom Baker.");
    expect(graph.facts).toContain("10 Sep  ·  Sent a pricing sheet");
  });

  it("ranks by strength and recency: the person linked both ways and met comes before a one-off chat", () => {
    const titles = graph.connections.map((c) => c.title);
    expect(titles.indexOf("Tom Baker")).toBeLessThan(titles.indexOf("Bakery site help"));
    expect(titles.indexOf("Counter planning")).toBeLessThan(titles.indexOf("Bakery site help"));
    expect(byTitle("Tom Baker")!.strength).toBeGreaterThan(byTitle("Bakery site help")!.strength);
    // Same strength, newer first.
    expect(titles.indexOf("Cake pricing")).toBeLessThan(titles.indexOf("Bakery site help"));
  });

  it("never holds a blocked, excluded or own note, not even a title that names a blocked note", () => {
    const json = JSON.stringify(graph);
    expect(json).not.toContain(MARK);
    expect(json).not.toMatch(/Dana|Secret|Venue|Josh/);
    expect(graph.connections.map((c) => c.title)).not.toContain("Secret sync");
  });

  it("returns null for an unknown subject and keeps a person with no note", () => {
    expect(personGraph(index, notes, "n:nope.md", NOW)).toBeNull();
    const plain = vaultOf({ "Meetings/2026-11-20 10-00 Intro.md": "---\ntags: [meeting]\npeople: [\"Kai Moss\", \"Rui Sato\"]\n---\n## Summary\n\nKai Moss showed the deck.\n" });
    const kai = personGraph(plain.index, plain.notes, idOf(plain.index, "Kai Moss"), NOW)!;
    expect(kai.connections.map((c) => [c.kind, c.title])).toEqual([
      ["meeting", "Intro"],
      ["person", "Rui Sato"],
    ]);
  });

  it("sends at most 24 connections, with the total, and keeps the kinds mixed", () => {
    const files: Record<string, string> = { "People/Nia Bell.md": "---\ntags: [person]\n---\nNia Bell is a friend.\n" };
    for (let i = 0; i < 40; i++) files[`People/Friend${String.fromCharCode(65 + (i % 26))}${i} Smith.md`] = `---\ntags: [person]\n---\nKnows [[Nia Bell]] well.\n`;
    for (let i = 1; i <= 6; i++) files[`Meetings/2026-11-0${i} 10-00 Sync ${i}.md`] = `---\ntags: [meeting]\npeople: ["Nia Bell"]\n---\n## Summary\n\nWe talked.\n`;
    const big = vaultOf(files);
    const g = personGraph(big.index, big.notes, idOf(big.index, "Nia Bell"), NOW)!;
    expect(g.connections).toHaveLength(MAX_CONNECTIONS);
    expect(g.total).toBe(46);
    expect(g.connections.filter((c) => c.kind === "meeting")).toHaveLength(6);
    expect(new Set(g.connections.map((c) => c.id)).size).toBe(MAX_CONNECTIONS);
    expect(RecallGraphSchema.safeParse(recallGraph(big.index, big.notes, idOf(big.index, "Nia Bell"), NOW)).success).toBe(true);
  });

  it("counts every connection by kind, not only the 24 sent", () => {
    const files: Record<string, string> = { "People/Nia Bell.md": "---\ntags: [person]\n---\nNia Bell is a friend.\n" };
    for (let i = 0; i < 40; i++) files[`People/Friend${String.fromCharCode(65 + (i % 26))}${i} Smith.md`] = `---\ntags: [person]\n---\nKnows [[Nia Bell]] well.\n`;
    for (let i = 1; i <= 6; i++) files[`Meetings/2026-11-0${i} 10-00 Sync ${i}.md`] = `---\ntags: [meeting]\npeople: ["Nia Bell"]\n---\n## Summary\n\nWe talked.\n`;
    const big = vaultOf(files);
    const g = personGraph(big.index, big.notes, idOf(big.index, "Nia Bell"), NOW)!;
    expect(g.counts).toEqual({ person: 40, meeting: 6 });
    expect(Object.values(g.counts).reduce((a, b) => a + b, 0)).toBe(g.total);
    expect(recallGraph(big.index, big.notes, idOf(big.index, "Nia Bell"), NOW)!.counts).toEqual({ person: 40, meeting: 6 });
    expect(graph.counts).toEqual(Object.fromEntries(Object.entries(graph.connections.reduce<Record<string, number>>((m, c) => ({ ...m, [c.kind]: (m[c.kind] ?? 0) + 1 }), {}))));
  });

  it("links two sent connections when one's note links or names the other, in rank order", () => {
    const title = (id: string) => graph.connections.find((c) => c.id === id)!.title;
    const pairs = graph.links.map(([a, b]) => [title(a), title(b)].sort().join(" + "));
    expect(pairs).toContain("Counter planning + Tom Baker");
    expect(pairs).toContain("Bakery site + Tom Baker");
    const rank = (id: string) => graph.connections.findIndex((c) => c.id === id);
    for (const [a, b] of graph.links) expect(rank(a)).toBeLessThan(rank(b));
    // A chat has no note: it links nothing.
    expect(pairs.some((p) => p.includes("Cake pricing"))).toBe(false);
    expect(RecallGraphSchema.safeParse(recallGraph(index, notes, mira, NOW, diary)).success).toBe(true);
  });

  it("weighs each connection by its share of the graph, so real counts (2 to 30) spread over the radius", () => {
    const files: Record<string, string> = { "People/Nia Bell.md": "---\ntags: [person]\n---\nNia Bell is a friend.\n" };
    for (let i = 1; i <= 24; i++) files[`Projects/Project ${i}.md`] = `# Project ${i}\n\n${Array.from({ length: Math.round(1 + (i * 28) / 24) }, (_, j) => `Nia Bell did step ${j} of project ${i}.`).join("\n\n")}\n`;
    const big = vaultOf(files);
    const g = personGraph(big.index, big.notes, idOf(big.index, "Nia Bell"), NOW)!;
    const strengths = g.connections.map((c) => c.strength);
    expect(Math.min(...strengths)).toBeGreaterThanOrEqual(2);
    expect(Math.max(...strengths)).toBeLessThanOrEqual(30);
    const weights = g.connections.map((c) => c.weight).sort((a, b) => a - b);
    expect(weights[weights.length - 1]).toBe(1);
    expect(weights[0]).toBeLessThan(0.1);
    expect(weights[Math.floor(weights.length / 2)]).toBeGreaterThan(0.4);
    expect(weights[Math.floor(weights.length / 2)]).toBeLessThan(0.6);
    // The lens radius 0.62 + 0.38 (1 - weight) then runs from 0.62 to near 1, not piled at the rim.
    const radii = weights.map((w) => 0.62 + 0.38 * (1 - w));
    expect(Math.max(...radii) - Math.min(...radii)).toBeGreaterThan(0.3);
    // Equal strengths share a weight; a stronger link never weighs less.
    for (const a of g.connections) for (const b of g.connections) if (a.strength >= b.strength) expect(a.weight).toBeGreaterThanOrEqual(b.weight);
  });

  it("gives the same graph twice, and the same as the store's tracker would", () => {
    expect(personGraph(index, notes, mira, NOW, diary)).toEqual(graph);
    const tracker = new RecallTracker(() => index, { cue: true, topicLines: 16 });
    const cue = tracker.observe("Did Mira Holt call?", { now: NOW })!;
    expect(tracker.subjectOf(cue.name)).toBe(mira);
  });
});

describe("personDetail", () => {
  const { notes, index, diary } = vaultOf(FILES);
  const mira = idOf(index, "Mira Holt");
  const graph = personGraph(index, notes, mira, NOW, diary)!;
  const idFor = (title: string) => graph.connections.find((c) => c.title === title)!.id;

  it("opens a meeting in whole sentences: what it says about the person, the decisions and open tasks (the lens caption has the date and kind)", () => {
    const detail = personDetail(index, notes, mira, idFor("Counter planning"), NOW, diary)!;
    expect(detail.title).toBe("Counter planning");
    expect(detail.lines).not.toContain("2026-11-20 · meeting");
    expect(detail.lines[0]).toBe("Mira Holt and Tom Baker planned the shop counter.");
    expect(detail.lines).toContain("Mira wants it done by March.");
    expect(detail.lines).toContain("Decided: Oak, not pine");
    expect(detail.lines).toContain("Open: Me: Send Mira the drawings");
  });

  it("opens a chat with the importer's whole line, not wrapped (the lens wraps it)", () => {
    const detail = personDetail(index, notes, mira, idFor("Cake pricing"), NOW, diary)!;
    expect(detail.lines).toContainEqual(expect.stringContaining("Who: Bakery owner in Ghent, works with Tom Baker. · Asked: How to price wedding cakes · Did: Sent a pricing sheet"));
  });

  it("opens the person's own note with the graph's id, and keeps every limit", () => {
    const own = personDetail(index, notes, mira, graph.id, NOW)!;
    expect(own.title).toBe("Mira Holt");
    expect(own.lines[0]).toBe("Bakery owner in Ghent, works with Tom Baker.");
    const long = vaultOf({ ...FILES, "Projects/Bakery site.md": `# Bakery site\n\n${Array.from({ length: 40 }, (_, i) => `Mira Holt wants change number ${i} done with a long sentence that goes on and on past eighty characters.`).join("\n\n")}\n` });
    const g = personGraph(long.index, long.notes, mira, NOW)!;
    const project = g.connections.find((c) => c.title === "Bakery site")!;
    const detail = personDetail(long.index, long.notes, mira, project.id, NOW)!;
    expect(detail.lines).toHaveLength(DETAIL_LINES);
    for (const line of detail.lines) expect(line.length).toBeLessThanOrEqual(DETAIL_CHARS);
  });

  it("finds nothing for an unknown id or person, and never a blocked note", () => {
    expect(personDetail(index, notes, mira, "cnope", NOW)).toBeNull();
    expect(recallDetail(index, notes, undefined, graph.id, NOW)).toEqual({ lines: [] });
    for (const c of graph.connections) expect(JSON.stringify(personDetail(index, notes, mira, c.id, NOW, diary))).not.toMatch(new RegExp(`${MARK}|Dana|Secret`));
  });
});

describe("daily prose", () => {
  const { notes, index, diary } = vaultOf(FILES);
  const mira = idOf(index, "Mira Holt");

  it("opens a daily note on the lens with the sentences that name the person, and nothing else of the diary", () => {
    const graph = personGraph(index, notes, mira, NOW, diary)!;
    const day = graph.connections.find((c) => c.kind === "daily")!;
    const detail = personDetail(index, notes, mira, day.id, NOW, diary)!;
    expect(detail.lines).toContain("Coffee with Mira Holt at the market.");
    expect(JSON.stringify([graph, detail])).not.toContain(MARK);
  });

  it("keeps the diary out of the notes, the index and the <vault_notes> block for Claude", () => {
    expect(JSON.stringify([notes, [...index.subjects.values()]])).not.toMatch(/Coffee with|diary prose/);
    const tracker = new RecallTracker(() => index, { cue: true, topicLines: 16 });
    tracker.observe("Mira Holt is here.", { now: NOW });
    const block = tracker.context("What did Mira Holt want at the market?", { now: NOW });
    expect(block.text).toContain("Mira Holt");
    expect(block.text).not.toMatch(/Coffee with|ZEBULON/);
  });

  it("drops a diary sentence that names a blocked note", () => {
    const files = { ...FILES, "Daily/2026-12-01.md": "Lunch with [[Mira Holt]] and Dana Quill.\n" };
    const v = vaultOf(files);
    const graph = personGraph(v.index, v.notes, mira, NOW, v.diary)!;
    expect(JSON.stringify(graph)).not.toMatch(/Dana/);
  });
});

describe("importer-only person notes", () => {
  const RICH = "---\ntags: [person]\naliases: [\"Ana Pereira\"]\n---\nAna Ruiz is a partner at the studio.\n";
  const STUB = (who: string) => `---\ntags: [person]\n---\n# Ana\n\n${intake([`- 2026-11-02 · Home · Who: ${who} · Josh promised or did: Booked the trip [transcript](<Chats/Claude/2026-11-02 Trip plan [0dd4].md>)`])}\n`;

  it("merge into the one richer note that has their name: the name, the lines and the chats go to it", () => {
    const v = vaultOf({ "People/Ana Ruiz.md": RICH, "People/Ana.md": STUB("Partner of Josh."), "People/Ana Pereira.md": STUB("Same person."), "Projects/Trip.md": "# Trip\n\nPlanning the trip with [[Ana]].\n" });
    const rich = "n:People/Ana Ruiz.md";
    expect(v.notes.find((n) => n.path === "People/Ana.md")?.stub).toBe(true);
    expect(v.index.names.get("ana")?.id).toBe(rich);
    expect(v.index.names.get("ana pereira")?.id).toBe(rich);
    expect(v.index.subjects.has("n:People/Ana.md")).toBe(false);
    expect(v.index.subjects.get(rich)!.merged!.map((n) => n.path).sort()).toEqual(["People/Ana Pereira.md", "People/Ana.md"]);
    const cue = cueFor(v.index.subjects.get(rich)!, new Date(NOW), v.index)!;
    expect(cue.name).toBe("Ana Ruiz");
    expect(cue.facts).toEqual(["Ana Ruiz is a partner at the studio.", "2 Nov  ·  Booked the trip"]);
    const graph = personGraph(v.index, v.notes, rich, NOW)!;
    expect(graph.connections.map((c) => [c.kind, c.title])).toEqual(expect.arrayContaining([["chat", "Trip plan"], ["project", "Trip"]]));
    // The stubs are the person: never a connection of their own.
    expect(graph.connections.map((c) => c.title)).not.toContain("Ana");
    expect(new RecallTracker(() => v.index, { cue: true, topicLines: 16 }).observe("Is Ana coming?", { now: NOW })?.name).toBe("Ana Ruiz");
  });

  it("stay as they are when no richer note, or more than one, has their name, or when they have text of their own", () => {
    const two = vaultOf({ "People/Ana Ruiz.md": RICH, "People/Ana Lopez.md": "---\ntags: [person]\n---\nAna Lopez is a client.\n", "People/Ana.md": STUB("Someone.") });
    expect(two.index.subjects.has("n:People/Ana.md")).toBe(true);
    expect(two.index.subjects.get("n:People/Ana Ruiz.md")!.merged).toBeUndefined();
    const none = vaultOf({ "People/Ana.md": STUB("Someone.") });
    expect(none.index.names.get("ana")?.id).toBe("n:People/Ana.md");
    const written = parseNote("People/Ana.md", "---\ntags: [person]\n---\nAna is my neighbour.\n\n" + intake(["- 2026-11-02 · Home · Who: Neighbour."]), 0, CONFIG) as VaultNote;
    expect(written.stub).toBeUndefined();
    const v = vaultOf({ "People/Ana Ruiz.md": RICH, "People/Ana.md": "---\ntags: [person]\n---\nAna is my neighbour.\n\n" + intake(["- 2026-11-02 · Home · Who: Neighbour."]) });
    expect(v.index.subjects.has("n:People/Ana.md")).toBe(true);
  });
});

describe("protocol", () => {
  const connection = { id: "c1", kind: "meeting", title: "Counter planning", date: NOW, when: "20 Nov", strength: 3, about: ["Mira wants it done by March."] };
  const graph = { id: "c0", facts: ["Bakery owner in Ghent."], connections: [connection], total: 1 };
  const recall = { type: "recall", name: "Mira Holt", facts: ["Bakery owner in Ghent."], graph };

  it("carries a person graph with a recall cue, within tight limits", () => {
    expect(ServerMessageSchema.safeParse(recall).success).toBe(true);
    expect(ServerMessageSchema.safeParse({ ...recall, graph: undefined }).success).toBe(true);
    const bad = (over: object) => ServerMessageSchema.safeParse({ ...recall, graph: { ...graph, ...over } }).success;
    const badConnection = (over: object) => bad({ connections: [{ ...connection, ...over }] });
    expect(bad({ connections: Array(24).fill(connection) })).toBe(true);
    expect(bad({ connections: Array(25).fill(connection) })).toBe(false);
    expect(bad({ facts: Array(7).fill("x") })).toBe(false);
    expect(bad({ facts: ["x".repeat(81)] })).toBe(false);
    expect(bad({ total: -1 })).toBe(false);
    expect(badConnection({ kind: "file" })).toBe(false);
    expect(badConnection({ title: "x".repeat(41) })).toBe(false);
    expect(badConnection({ title: "" })).toBe(false);
    expect(badConnection({ about: ["a", "b", "c", "d"] })).toBe(false);
    expect(badConnection({ about: ["x".repeat(81)] })).toBe(false);
    expect(badConnection({ strength: 0 })).toBe(false);
    expect(badConnection({ id: "x".repeat(25) })).toBe(false);
    expect(badConnection({ when: "x".repeat(13) })).toBe(false);
  });

  it("parses recall_open from the page and recall_detail from the server", () => {
    expect(ClientMessageSchema.safeParse({ type: "recall_open", name: "Mira Holt", id: "c1" }).success).toBe(true);
    expect(ClientMessageSchema.safeParse({ type: "recall_open", name: "", id: "c1" }).success).toBe(false);
    expect(ClientMessageSchema.safeParse({ type: "recall_open", name: "Mira Holt", id: "x".repeat(25) }).success).toBe(false);
    const detail = { type: "recall_detail", name: "Mira Holt", id: "c1", title: "Counter planning", lines: ["2026-11-20 · meeting"] };
    expect(ServerMessageSchema.safeParse(detail).success).toBe(true);
    expect(ServerMessageSchema.safeParse({ ...detail, lines: [] }).success).toBe(true);
    expect(ServerMessageSchema.safeParse({ ...detail, lines: Array(25).fill("x") }).success).toBe(false);
    expect(ServerMessageSchema.safeParse({ ...detail, lines: ["x".repeat(240)] }).success).toBe(true);
    expect(ServerMessageSchema.safeParse({ ...detail, lines: ["x".repeat(241)] }).success).toBe(false);
  });
});

import { isLabelOnly } from "../server/persongraph";
describe("detail label lines", () => {
  it("drops a bare label but keeps sentences with a colon", () => {
    expect(isLabelOnly("LOG:")).toBe(true);
    expect(isLabelOnly("Notes: ")).toBe(true);
    expect(isLabelOnly("Decided: ship on Friday")).toBe(false);
    expect(isLabelOnly("2026-12-03 Screen QA: reported a partner")).toBe(false);
  });
});
