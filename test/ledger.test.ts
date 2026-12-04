import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { captureCommand, dailyPath, fileMeeting, itemPeople, saveCapture } from "../server/ledger";
import type { MeetingSummary } from "../server/notes";
import { mergeSection, oneLine, readSection, sectionEnd, wrapSection } from "../server/notesection";
import { RecallTracker, buildIndex } from "../server/recall";
import { parseNote, type VaultConfig } from "../server/vault";

const AT = new Date(2026, 11, 2, 9, 5);
const dirs: string[] = [];
const tempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "g2hud-ledger-"));
  dirs.push(dir);
  return dir;
};
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

describe("the section rule", () => {
  it("replaces only its own section and adds one when missing", () => {
    const note = "# A\n\nMine.\n\n" + wrapSection("digest", "old") + "\n\nAlso mine.\n";
    expect(mergeSection(note, "digest", wrapSection("digest", "new"))).toBe("# A\n\nMine.\n\n" + wrapSection("digest", "new") + "\n\nAlso mine.\n");
    expect(readSection(mergeSection("# A\n", "timeline", wrapSection("timeline", "x")), "timeline")).toBe("x");
    expect(readSection(note, "timeline")).toBeNull();
  });

  it("keeps outside text from forging a marker", () => {
    expect(oneLine("a\nb " + sectionEnd("digest"))).toBe("a b digest:end");
    expect(wrapSection("digest", "x " + sectionEnd("digest")).split(sectionEnd("digest")).length).toBe(2);
    expect(() => wrapSection("Bad Id", "x")).toThrow();
  });
});

describe("captureCommand", () => {
  it("reads a note or an idea after the fixed phrases", () => {
    expect(captureCommand("Note to self, call the bank on Monday.")).toEqual({ kind: "note", text: "Call the bank on Monday." });
    expect(captureCommand("Take a note that the demo moved to Friday")).toEqual({ kind: "note", text: "The demo moved to Friday" });
    expect(captureCommand("New idea: a map of open promises")).toEqual({ kind: "idea", text: "A map of open promises" });
  });

  it("ignores normal talk", () => {
    expect(captureCommand("Note that the price went up last year")).toBeNull();
    expect(captureCommand("I had a new idea yesterday")).toBeNull();
    expect(captureCommand("Note to self")).toBeNull();
    expect(captureCommand("Take a note okay")).toBeNull();
  });
});

describe("saveCapture", () => {
  it("makes the daily note, appends later lines and keeps the wearer's text", async () => {
    const root = await tempDir();
    const path = await saveCapture(root, { kind: "note", text: "Call the bank" }, AT);
    expect(path).toBe(dailyPath(root, AT));
    await writeFile(path, (await readFile(path, "utf8")) + "\nMy own line.\n");
    await saveCapture(root, { kind: "idea", text: "A map\nof promises" }, new Date(2026, 11, 2, 14, 30));
    const text = await readFile(path, "utf8");
    expect(readSection(text, "captured")).toBe("## Captured\n\n- 09:05 Call the bank\n- 14:30 **Idea:** A map of promises");
    expect(text).toContain("# 2026-12-02");
    expect(text.endsWith("\nMy own line.\n")).toBe(true);
  });
});

const summary = (over: Partial<MeetingSummary> = {}): MeetingSummary => ({
  title: "Pricing plan",
  summary: "We agreed the price.",
  decisions: ["Price is 40 per seat."],
  action_items: [
    { owner: "Me", task: "Send Sarah the deck" },
    { owner: "Tom Baker", task: "Check the contract" },
    { owner: "Me", task: "Book a room" },
  ],
  people: ["Josh", "Sarah Chen", "Tom Baker"],
  topics: ["Atlas migration", "Pricing"],
  ...over,
});

describe("itemPeople", () => {
  const people = ["Josh", "Sarah Chen", "Tom Baker"];
  it("files an item under its owner, or under the people it names", () => {
    expect(itemPeople({ owner: "Tom Baker", task: "Check the contract" }, people, ["Josh"])).toEqual(["Tom Baker"]);
    expect(itemPeople({ owner: "Tom", task: "Check the contract" }, people, ["Josh"])).toEqual(["Tom Baker"]);
    expect(itemPeople({ owner: "Me", task: "Send Sarah the deck" }, people, ["Josh"])).toEqual(["Sarah Chen"]);
    expect(itemPeople({ owner: "Josh", task: "Book a room" }, people, ["Josh"])).toEqual([]);
  });
  it("files the wearer's own item under the one other person of a two-person meeting", () => {
    expect(itemPeople({ owner: "Me", task: "Book a room" }, ["Josh", "Sarah Chen"], ["Josh"])).toEqual(["Sarah Chen"]);
  });
});

describe("fileMeeting", () => {
  it("files commitments per person and decisions on a project note that exists", async () => {
    const root = await tempDir();
    const peopleDir = join(root, "People");
    await mkdir(join(root, "Projects"), { recursive: true });
    await mkdir(peopleDir, { recursive: true });
    await writeFile(join(root, "Projects", "Atlas Migration.md"), "# Atlas migration\n\nMove to the new stack.\n");
    await writeFile(join(peopleDir, "Sarah Chen.md"), "# Sarah Chen\n\nHead of procurement.\n");
    const meeting = { title: "Pricing plan", path: "Meetings/2026-12-02 09-05 Pricing plan.md", at: AT };

    expect(await fileMeeting(root, peopleDir, summary(), meeting, ["Josh"])).toEqual({ commitments: 2, decisions: 1 });
    const link = "([[Meetings/2026-12-02 09-05 Pricing plan|Pricing plan]])";
    const sarah = await readFile(join(peopleDir, "Sarah Chen.md"), "utf8");
    expect(sarah.startsWith("# Sarah Chen\n\nHead of procurement.\n")).toBe(true);
    expect(readSection(sarah, "commitments")).toBe(`## Commitments\n\n- [ ] 2026-12-02 **Me:** Send Sarah the deck ${link}`);
    // A person with a full name and no note gets one.
    expect(readSection(await readFile(join(peopleDir, "Tom Baker.md"), "utf8"), "commitments")).toContain("**Tom Baker:** Check the contract");
    const atlas = await readFile(join(root, "Projects", "Atlas Migration.md"), "utf8");
    expect(readSection(atlas, "decisions")).toBe(`## Decisions\n\n- 2026-12-02 Price is 40 per seat. ${link}`);

    // The same meeting again adds nothing.
    expect(await fileMeeting(root, peopleDir, summary(), meeting, ["Josh"])).toEqual({ commitments: 0, decisions: 0 });
  });
});

describe("the topic card", () => {
  const config: VaultConfig = { root: "/v", folders: ["Projects", "Meetings"], exclude: [], people: ["People"], meetings: "Meetings", self: ["josh"], cue: true };
  const note = (path: string, text: string) => {
    const parsed = parseNote(path, text, AT.getTime(), config);
    if (!parsed || "blocked" in parsed) throw new Error("fixture");
    return parsed;
  };
  const index = buildIndex([note("Projects/Atlas migration.md", "# Atlas migration\n\nMove billing to the new stack.\n")], [], ["josh"]);

  it("shows only when the tracker is told to", () => {
    const off = new RecallTracker(() => index, { cue: true, topicLines: 16 });
    expect(off.observe("How is the Atlas migration going?")).toBeNull();
    const on = new RecallTracker(() => index, { cue: true, topicLines: 16, topicCue: true });
    const cue = on.observe("How is the Atlas migration going?");
    expect(cue?.name).toBe("Atlas migration");
    expect(cue?.card).toEqual({ lead: "Move billing to the new stack.", labels: { title: "TOPIC" } });
  });
});

describe("derived sections and recall", () => {
  it("leaves the timeline and the digest out of a parsed note, and keeps commitments in", () => {
    const config: VaultConfig = { root: "/v", folders: ["People"], exclude: [], people: ["People"], meetings: "Meetings", self: ["josh"], cue: true };
    const text =
      "# Sarah Chen\n\nHead of procurement.\n\n" +
      wrapSection("timeline", "## Timeline\n\n### Open\n- [ ] Copy of a meeting task") +
      "\n\n" +
      wrapSection("commitments", "## Commitments\n\n- [ ] 2026-12-02 **Me:** Send the deck");
    const note = parseNote("People/Sarah Chen.md", text, AT.getTime(), config);
    if (!note || "blocked" in note) throw new Error("fixture");
    expect(note.tasks.join("|")).toContain("Send the deck");
    expect(note.tasks.join("|")).not.toContain("Copy of a meeting task");
  });
});
