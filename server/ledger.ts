import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { safeFileName, type MeetingSummary } from "./notes";
import { mergeSection, oneLine, readSection, wrapSection } from "./notesection";
import { fold } from "./recall";
import { serialized } from "./writequeue";

/**
 * What the vault keeps by itself:
 *  - captured lines: the wearer says "note to self …" or "new idea …" and the line lands in today's daily note;
 *  - the commitments ledger: each action item of a saved meeting is filed on the note of the person it is with;
 *  - the decision log: each decision of a saved meeting is filed on the note of the project it is about.
 * Every write goes into a marked section (notesection.ts), so the wearer's own text stays.
 */

const pad = (n: number): string => String(n).padStart(2, "0");
export const isoDay = (at: Date): string => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;

export type Capture = { kind: "note" | "idea"; text: string };

const CAPTURE = /^\W*(?:(?:hey|ok|okay|please)\W+)*(note to self|take a note|make a note|quick note|new idea|idea for later)\b[\s,:.\-–]*(.+?)\s*$/i;

/** The line a wearer wants kept, or null. Only a line that starts with one of the fixed phrases counts. */
export function captureCommand(text: string): Capture | null {
  const match = CAPTURE.exec(text.trim());
  const body = match?.[2]?.replace(/^(?:that|to)\s+/i, "").trim() ?? "";
  if (!match?.[1] || body.split(/\s+/).length < 2) return null;
  return { kind: /idea/i.test(match[1]) ? "idea" : "note", text: body.charAt(0).toUpperCase() + body.slice(1) };
}

/** Reads a note, or null when it is not there. Refuses anything that is not a plain file (a link could lead out of the vault). */
async function readNote(path: string): Promise<string | null> {
  try {
    const st = await lstat(path);
    if (!st.isFile()) throw new Error(`Not a plain file: ${basename(path)}`);
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Adds lines to a note's section (made when missing), skipping lines the section already has. Returns the lines added.
 * The read-merge-write runs in the file's write queue, so a concurrent write to the same note cannot be lost.
 */
function appendToSection(path: string, id: string, heading: string, lines: string[], fresh: () => string): Promise<number> {
  return serialized(path, async () => {
    const existing = await readNote(path);
    const note = existing ?? fresh();
    const body = readSection(note, id);
    const have = new Set((body ?? "").split("\n").map((line) => line.trim()));
    const added = lines.filter((line) => !have.has(line.trim()));
    if (added.length === 0 && existing !== null) return 0;
    const next = [body ?? `## ${heading}\n`, ...added].join("\n");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, mergeSection(note, id, wrapSection(id, next)));
    return added.length;
  });
}

/** The daily note of a day: `<vault>/Daily/YYYY-MM-DD.md`. */
export const dailyPath = (vaultRoot: string, at: Date): string => join(vaultRoot, "Daily", `${isoDay(at)}.md`);
const freshDaily = (at: Date) => (): string => `---\ntags: [daily]\n---\n# ${isoDay(at)}\n`;

/** Puts a captured line into today's daily note. Returns the path. */
export async function saveCapture(vaultRoot: string, capture: Capture, at: Date): Promise<string> {
  const path = dailyPath(vaultRoot, at);
  const line = `- ${pad(at.getHours())}:${pad(at.getMinutes())} ${capture.kind === "idea" ? "**Idea:** " : ""}${oneLine(capture.text)}`;
  await appendToSection(path, "captured", "Captured", [line], freshDaily(at));
  return path;
}

export type MeetingRef = { title: string; path: string; at: Date };

/** The people an action item is filed under: its owner when that is someone else, else the people the task names, else the one other person in the meeting. */
export function itemPeople(item: { owner: string; task: string }, people: string[], self: string[]): string[] {
  const mine = new Set(["me", ...self.map(fold)]);
  const others = people.filter((name) => !mine.has(fold(name)) && fold(name).split(" ").length >= 2);
  const owner = fold(item.owner);
  const byOwner = others.filter((name) => fold(name) === owner || fold(name).split(" ")[0] === owner);
  if (byOwner.length === 1) return byOwner;
  const words = new Set(fold(item.task).split(" "));
  const named = others.filter((name) => fold(item.task).includes(fold(name)) || words.has(fold(name).split(" ")[0] ?? ""));
  if (named.length > 0) return named;
  return mine.has(owner) && others.length === 1 ? others : [];
}

/** The file in `folder` whose name (without .md) folds to the same text as `title`, or null. */
async function findNote(folder: string, title: string): Promise<string | null> {
  try {
    const key = fold(title);
    const hit = (await readdir(folder)).find((name) => name.toLowerCase().endsWith(".md") && fold(name.slice(0, -3)) === key);
    return hit ? join(folder, hit) : null;
  } catch {
    return null;
  }
}

/**
 * Files a saved meeting: action items on the people's notes (a person with a full name and no note gets one),
 * decisions on the notes of the projects it names (only projects that already have a note).
 * `meeting.path` is the note's path inside the vault, for the link.
 */
export async function fileMeeting(
  vaultRoot: string,
  peopleDir: string,
  summary: MeetingSummary,
  meeting: MeetingRef,
  self: string[],
): Promise<{ commitments: number; decisions: number }> {
  const link = `[[${meeting.path.replace(/\.md$/, "")}|${oneLine(meeting.title).replace(/[[\]|]/g, " ")}]]`;
  const day = isoDay(meeting.at);

  const perPerson = new Map<string, string[]>();
  for (const item of summary.action_items) {
    const line = `- [ ] ${day} **${oneLine(item.owner).replace(/\*/g, "")}:** ${oneLine(item.task)} (${link})`;
    for (const name of itemPeople(item, summary.people, self)) perPerson.set(name, [...(perPerson.get(name) ?? []), line]);
  }
  let commitments = 0;
  for (const [name, lines] of perPerson) {
    const clean = oneLine(name).replace(/[[\]<>]/g, "");
    const path = (await findNote(peopleDir, clean)) ?? join(peopleDir, `${safeFileName(clean)}.md`);
    commitments += await appendToSection(path, "commitments", "Commitments", lines, () => `---\ntags: [person]\nsource: "meetings"\n---\n# ${clean}\n`);
  }

  let decisions = 0;
  if (summary.decisions.length > 0) {
    const lines = summary.decisions.map((decision) => `- ${day} ${oneLine(decision)} (${link})`);
    for (const topic of new Set(summary.topics.map((t) => oneLine(t)))) {
      const path = await findNote(join(vaultRoot, "Projects"), topic);
      if (path) decisions += await appendToSection(path, "decisions", "Decisions", lines, () => "");
    }
  }
  return { commitments, decisions };
}
