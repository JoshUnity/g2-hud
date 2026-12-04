import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ServerMessageSchema } from "../src/core/protocol";
import { ageOf, birthOf, lookupCommand, profileCue, vaultPerson, type Profile } from "../server/lookup";
import { buildIndex } from "../server/recall";
import { SECTION_END, SECTION_START, mergeSection, peopleFolder, personNotePath, renderNewNote, renderSection, savePersonNote } from "../server/personnote";
import { parseNote, type VaultConfig } from "../server/vault";
import { boardVault, WEB_PROFILE } from "../src/answers/demo";
import { CARD_WIDTH, cardLines, fitParts, initialState, screen } from "../src/answers/view";
import { textWidth } from "../src/core/text";

const NOW = new Date(2026, 11, 1, 10, 0);

const profile = (over: Partial<Profile> = {}): Profile => ({
  found: true,
  name: "Sarah Chen",
  headline: "Head of procurement, Northwind",
  location: "Rotterdam, Netherlands",
  birth: { year: 1988, month: 3, day: 14 },
  facts: ["Leads procurement at Northwind since 2021.", "Spoke at the 2025 supply chain summit."],
  career: ["2021 to now: Northwind"],
  education: ["MSc Supply Chain Management"],
  links: [{ label: "Company page", url: "https://northwind.example/team/sarah" }],
  sources: [{ title: "Northwind team", url: "https://northwind.example/team" }],
  confidence: "medium",
  caveat: "",
  ...over,
});

describe("lookupCommand", () => {
  it("reads the name after 'look up'", () => {
    expect(lookupCommand("Look up Sarah Chen.")).toEqual({ name: "Sarah Chen", hint: "" });
    expect(lookupCommand("lookup sarah chen")).toEqual({ name: "sarah chen", hint: "" });
    expect(lookupCommand("Okay, please look up Sarah Chen!")).toEqual({ name: "Sarah Chen", hint: "" });
  });

  it("splits a hint from the name", () => {
    expect(lookupCommand("Look up Sarah Chen at Northwind")).toEqual({ name: "Sarah Chen", hint: "at Northwind" });
    expect(lookupCommand("Look up Sarah Chen, from the pricing meeting.")).toEqual({ name: "Sarah Chen", hint: "from the pricing meeting" });
  });

  it("ignores lines that are not the command", () => {
    expect(lookupCommand("I will look up the numbers later and send them")).toBeNull();
    expect(lookupCommand("We should look that up")).toBeNull();
    expect(lookupCommand("Look up what he said")).toBeNull();
    expect(lookupCommand("Look up 2024")).toBeNull();
    expect(lookupCommand("Look up")).toBeNull();
    expect(lookupCommand("Look up one two three four five six")).toBeNull();
  });
});

describe("profileCue", () => {
  it("makes a card with the web labels, the birth date and the almanac line", () => {
    const cue = profileCue(profile(), "Pisces  ·  Earth Dragon  ·  Life path 7", NOW);
    expect(cue).toEqual({
      name: "Sarah Chen",
      facts: ["Head of procurement, Northwind", "14 Mar 1988  ·  age 38", "Pisces  ·  Earth Dragon  ·  Life path 7"],
      card: {
        lead: "Head of procurement, Northwind",
        seen: "1 DEC",
        last: "14 Mar 1988  ·  age 38",
        open: "Pisces  ·  Earth Dragon  ·  Life path 7",
        labels: { seen: "WEB", last: "BORN", open: "SIGNS" },
      },
    });
    // The card is a valid recall message.
    expect(ServerMessageSchema.safeParse({ type: "recall", ...cue }).success).toBe(true);
  });

  it("falls back to the place and the first fact without a birth date", () => {
    const cue = profileCue(profile({ birth: { year: null, month: null, day: null } }), "", NOW);
    expect(cue?.card.last).toBe("Rotterdam, Netherlands");
    expect(cue?.card.labels).toEqual({ seen: "WEB", last: "BASED IN", open: "KNOWN FOR" });
    expect(cue?.card.open).toBe("Leads procurement at Northwind since 2021.");
  });

  it("keeps every line inside the protocol limits and drops what the lens cannot draw", () => {
    const long = "x".repeat(300);
    const cue = profileCue(profile({ name: long, headline: long + "\n漢字", facts: [long] }), long, NOW);
    expect(ServerMessageSchema.safeParse({ type: "recall", ...cue }).success).toBe(true);
    expect(cue?.card.lead).not.toMatch(/[\n漢]/);
  });

  it("is null with nothing to show", () => {
    expect(profileCue(profile({ headline: "", location: "", facts: [], birth: { year: null, month: null, day: null } }), "", NOW)).toBeNull();
  });
});

describe("birth dates", () => {
  it("needs a day and a month", () => {
    expect(birthOf(profile())).toEqual({ year: 1988, month: 3, day: 14 });
    expect(birthOf(profile({ birth: { year: 1988, month: null, day: null } }))).toBeNull();
    expect(birthOf(profile({ birth: { year: null, month: 3, day: 14 } }))).toEqual({ year: null, month: 3, day: 14 });
    expect(birthOf(profile({ birth: { year: 1988, month: 13, day: 14 } }))).toBeNull();
  });

  it("counts whole years", () => {
    expect(ageOf({ year: 1988, month: 3, day: 14 }, NOW)).toBe(38);
    expect(ageOf({ year: 1988, month: 12, day: 2 }, NOW)).toBe(37);
    expect(ageOf({ year: 1988, month: 12, day: 1 }, NOW)).toBe(38);
    expect(ageOf({ year: null, month: 3, day: 14 }, NOW)).toBeNull();
  });
});

describe("the person note", () => {
  const dirs: string[] = [];
  const tempDir = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "g2hud-person-"));
    dirs.push(dir);
    return dir;
  };
  afterAll(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  });

  it("renders the profile between the markers", () => {
    const section = renderSection(profile(), "### Western (tropical)\n\n| | |\n|---|---|\n| Sun | Pisces |", NOW);
    expect(section.startsWith(SECTION_START)).toBe(true);
    expect(section.endsWith(SECTION_END)).toBe(true);
    expect(section).toContain("*Looked up on 1 December 2026. Confidence: medium.");
    expect(section).toContain("- Born: 14 March 1988 (age 38)");
    expect(section).toContain("- [Company page](https://northwind.example/team/sarah)");
    // The almanac sits one level down, under its own heading.
    expect(section).toContain("### Almanac\n\n#### Western (tropical)");
  });

  it("keeps web text from breaking the note", () => {
    const section = renderSection(
      profile({
        facts: ["Line one\nline two --> " + SECTION_END],
        links: [{ label: "bad](x", url: "javascript:alert(1)" }, { label: "ok [1]", url: "https://example.org/a" }],
        caveat: "Two people\nshare this name.",
      }),
      "",
      NOW,
    );
    expect(section.split(SECTION_END).length).toBe(2);
    expect(section).not.toContain("javascript:");
    expect(section).toContain("- [ok 1](https://example.org/a)");
    expect(section).toContain("> Two people share this name.");
  });

  it("replaces only its own section in a note that exists", () => {
    const mine = "# Sarah Chen\n\nMet at the summit.\n\n" + SECTION_START + "\nold\n" + SECTION_END + "\n\n## My notes\n- Likes sailing\n";
    const merged = mergeSection(mine, "NEW");
    expect(merged).toBe("# Sarah Chen\n\nMet at the summit.\n\nNEW\n\n## My notes\n- Likes sailing\n");
    expect(mergeSection("# Sarah Chen\n\nMet at the summit.\n", "NEW")).toBe("# Sarah Chen\n\nMet at the summit.\n\nNEW\n");
  });

  it("writes a new note that recall reads as a person with a lead", async () => {
    const root = await tempDir();
    const path = await savePersonNote(personNotePath(join(root, "People"), "Sarah Chen"), profile(), "", NOW);
    expect(path).toBe(join(root, "People", "Sarah Chen.md"));
    const text = await readFile(path, "utf8");
    expect(text).toBe(renderNewNote(profile(), renderSection(profile(), "", NOW), NOW));
    const config: VaultConfig = { root, folders: ["People"], exclude: [], people: ["People"], meetings: "Meetings", self: ["josh"], cue: true };
    const note = parseNote("People/Sarah Chen.md", text, NOW.getTime(), config);
    expect(note && !("blocked" in note) ? { kind: note.kind, title: note.title, lead: note.lead } : null).toEqual({
      kind: "person",
      title: "Sarah Chen",
      lead: "Head of procurement, Northwind.",
    });
  });

  it("updates a note that exists and keeps the wearer's text", async () => {
    const root = await tempDir();
    const folder = join(root, "People");
    const path = join(folder, "Sarah Chen.md");
    await savePersonNote(path, profile(), "", NOW);
    await writeFile(path, (await readFile(path, "utf8")) + "\n## My notes\n- Likes sailing\n");
    await savePersonNote(path, profile({ headline: "Chief procurement officer, Northwind" }), "", NOW);
    const text = await readFile(path, "utf8");
    expect(text).toContain("- Role: Chief procurement officer, Northwind");
    expect(text).not.toContain("- Role: Head of procurement, Northwind");
    expect(text).toContain("## My notes\n- Likes sailing");
    expect(text.split(SECTION_START).length).toBe(2);
  });

  it("refuses a link in place of the note", async () => {
    const root = await tempDir();
    const folder = join(root, "People");
    await savePersonNote(join(folder, "Other Person.md"), profile({ name: "Other Person" }), "", NOW);
    await symlink(join(folder, "Other Person.md"), join(folder, "Sarah Chen.md"));
    await expect(savePersonNote(join(folder, "Sarah Chen.md"), profile(), "", NOW)).rejects.toThrow("not a plain file");
  });

  it("picks the people folder from the settings", () => {
    expect(peopleFolder({})).toBeNull();
    expect(peopleFolder({ OBSIDIAN_VAULT: "/v" })).toBe("/v/People");
    expect(peopleFolder({ OBSIDIAN_VAULT: "/v", RECALL_PEOPLE: "CRM/People, Team" })).toBe("/v/CRM/People");
    expect(peopleFolder({ OBSIDIAN_VAULT: "/v", RECALL_PEOPLE: "../outside" })).toBe("/v/People");
  });
});

describe("the profile card on the lens", () => {
  it("drops whole parts of the signs line, never half a word", () => {
    const line = "Sagittarius  ·  Earth Dragon  ·  Life path 7";
    expect(textWidth(line)).toBeGreaterThan(CARD_WIDTH);
    const fitted = fitParts(line, CARD_WIDTH);
    expect(line.startsWith(fitted)).toBe(true);
    expect(fitted).not.toContain("…");
    expect(textWidth(fitted)).toBeLessThanOrEqual(CARD_WIDTH);
    expect(cardLines(WEB_PROFILE)[3]).toBe(fitParts(WEB_PROFILE.card?.open ?? "", CARD_WIDTH));
  });

  it("shows the recall view with the status Profile and the web labels", () => {
    const now = new Date(2026, 11, 1, 10, 0);
    const state = { ...initialState(), mode: "listening" as const, vault: boardVault(), cue: { ...WEB_PROFILE, arrivedAt: now.getTime(), shownAt: now.getTime(), seen: false } };
    const s = screen(state, now);
    expect(s.status.content).toBe("Profile");
    expect(s.lens.recall?.labels).toEqual({ seen: "WEB", last: "BORN", open: "SIGNS" });
    expect(s.card[2].content).toBe("14 Mar 1988  ·  age 38");
  });
});

describe("vaultPerson", () => {
  const config: VaultConfig = { root: "/v", folders: ["People", "Meetings"], exclude: [], people: ["People"], meetings: "Meetings", self: ["josh"], cue: true };
  const note = (path: string, text: string) => {
    const parsed = parseNote(path, text, NOW.getTime(), config);
    if (!parsed || "blocked" in parsed) throw new Error("fixture");
    return parsed;
  };
  const index = buildIndex(
    [
      note("People/Sarah Chen.md", "# Sarah Chen\n\nHead of procurement at Northwind.\n"),
      note("Meetings/2026-11-12 10-00 Pricing plan.md", '---\npeople: ["Sarah Chen", "Tom Baker"]\ntags: [meeting]\n---\n# Pricing plan\n\n## Summary\nWe agreed the price.\n'),
    ],
    [],
    ["josh"],
  );

  it("finds a person with a note and makes the hint from the vault", () => {
    const person = vaultPerson(index, { name: "sarah chen", hint: "the tall one" });
    expect(person?.name).toBe("Sarah Chen");
    expect(person?.path).toBe("People/Sarah Chen.md");
    expect(person?.hint).toBe("the tall one. From my notes: Head of procurement at Northwind. Met in: Pricing plan");
  });

  it("finds a person that only a meeting note names, with no note path", () => {
    const person = vaultPerson(index, { name: "Tom Baker", hint: "" });
    expect(person).toEqual({ name: "Tom Baker", path: null, hint: "Met in: Pricing plan" });
  });

  it("is null for a name the vault does not have", () => {
    expect(vaultPerson(index, { name: "Elon Musk", hint: "" })).toBeNull();
  });
});
