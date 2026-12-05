import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { dailyPath, fileMeeting, saveCapture } from "../server/ledger";
import type { Profile } from "../server/lookup";
import type { MeetingSummary } from "../server/notes";
import { readSection } from "../server/notesection";
import { SECTION_START, savePersonNote } from "../server/personnote";
import { queuedFiles, serialized } from "../server/writequeue";

/** Two writers on one vault note at the same time must both land: no read-merge-write may drop the other's lines. */

const AT = new Date(2026, 11, 2, 9, 5);
const dirs: string[] = [];
const tempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "g2hud-vaultwrites-"));
  dirs.push(dir);
  return dir;
};
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

const profile: Profile = {
  found: true,
  name: "Sarah Chen",
  headline: "Head of procurement, Northwind",
  location: "Rotterdam, Netherlands",
  birth: { year: 1988, month: 3, day: 14 },
  facts: ["Leads procurement at Northwind since 2021."],
  career: [],
  education: [],
  links: [],
  sources: [{ title: "Northwind team", url: "https://northwind.example/team" }],
  confidence: "medium",
  caveat: "",
};

const meeting = (task: string): MeetingSummary => ({
  title: `Sync about ${task}`,
  summary: "",
  decisions: [],
  action_items: [{ owner: "Sarah", task }],
  people: ["Sarah Chen", "Me"],
  topics: [],
});

const ref = (title: string) => ({ title, path: `Meetings/${title}.md`, at: AT });

describe("concurrent vault writes", () => {
  it("keeps both lines of two captures saved at once", async () => {
    const root = await tempDir();
    await Promise.all([
      saveCapture(root, { kind: "note", text: "Call the bank" }, AT),
      saveCapture(root, { kind: "idea", text: "A map of promises" }, AT),
    ]);
    const section = readSection(await readFile(dailyPath(root, AT), "utf8"), "captured") ?? "";
    expect(section).toContain("Call the bank");
    expect(section).toContain("A map of promises");
  });

  it("keeps all twelve of twelve captures saved at once", async () => {
    const root = await tempDir();
    await Promise.all(Array.from({ length: 12 }, (_, i) => saveCapture(root, { kind: "note", text: `Line number ${i}` }, AT)));
    const section = readSection(await readFile(dailyPath(root, AT), "utf8"), "captured") ?? "";
    for (let i = 0; i < 12; i++) expect(section).toContain(`Line number ${i}`);
  });

  it("keeps both commitments of two meetings filed on one person at once", async () => {
    const root = await tempDir();
    const people = join(root, "People");
    await mkdir(people, { recursive: true });
    await writeFile(join(people, "Sarah Chen.md"), "# Sarah Chen\n\nMy own text.\n");
    await Promise.all([
      fileMeeting(root, people, meeting("send the contract"), ref("One"), ["Me"]),
      fileMeeting(root, people, meeting("book the venue"), ref("Two"), ["Me"]),
    ]);
    const text = await readFile(join(people, "Sarah Chen.md"), "utf8");
    expect(text).toContain("My own text.");
    expect(text).toContain("send the contract");
    expect(text).toContain("book the venue");
  });

  it("keeps the web profile and the commitment when a lookup and a meeting write one person note at once", async () => {
    const root = await tempDir();
    const people = join(root, "People");
    const path = join(people, "Sarah Chen.md");
    await mkdir(people, { recursive: true });
    await writeFile(path, "# Sarah Chen\n\nMy own text.\n");
    await Promise.all([
      fileMeeting(root, people, meeting("send the contract"), ref("One"), ["Me"]),
      savePersonNote(path, profile, "", AT),
    ]);
    const text = await readFile(path, "utf8");
    expect(text).toContain("My own text.");
    expect(text).toContain("send the contract");
    expect(text).toContain(SECTION_START);
  });

  it("ends with one web profile section after two lookups of one person at once", async () => {
    const root = await tempDir();
    const path = join(root, "People", "Sarah Chen.md");
    await Promise.all([
      savePersonNote(path, profile, "", AT),
      savePersonNote(path, { ...profile, headline: "Chief procurement officer, Northwind" }, "", AT),
    ]);
    const text = await readFile(path, "utf8");
    expect(text.split(SECTION_START).length).toBe(2);
    expect(text).toContain("Chief procurement officer, Northwind");
  });
});

describe("serialized", () => {
  const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 1));

  it("runs tasks on one file in the order they came", async () => {
    const order: string[] = [];
    const task = (name: string) => async () => {
      order.push(`${name} start`);
      await tick();
      order.push(`${name} end`);
      return name;
    };
    expect(await Promise.all([serialized("/vault/a.md", task("one")), serialized("/vault/a.md", task("two"))])).toEqual(["one", "two"]);
    expect(order).toEqual(["one start", "one end", "two start", "two end"]);
  });

  it("runs the next task after one that failed, and passes the failure to its caller", async () => {
    const failed = serialized("/vault/b.md", async () => {
      throw new Error("disk full");
    });
    const next = serialized("/vault/b.md", async () => "ok");
    await expect(failed).rejects.toThrow("disk full");
    expect(await next).toBe("ok");
  });

  it("does not make tasks on other files wait, and forgets a file once its queue is idle", async () => {
    const order: string[] = [];
    let release = (): void => undefined;
    const slow = serialized("/vault/c.md", () => new Promise<void>((resolve) => (release = resolve)).then(() => void order.push("slow")));
    await serialized("/vault/d.md", async () => void order.push("other"));
    expect(order).toEqual(["other"]);
    release();
    await slow;
    await tick();
    expect(queuedFiles()).toBe(0);
  });
});
