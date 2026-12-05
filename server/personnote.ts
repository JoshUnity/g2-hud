import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BirthDate } from "./almanac";
import { ageOf, birthOf, type Profile } from "./lookup";
import { safeFileName } from "./notes";
import { mergeSection as mergeMarked } from "./notesection";
import { serialized } from "./writequeue";

/**
 * The note of a looked-up person in the vault. The web profile is one section between two markers.
 * A new lookup replaces only that section, so what the wearer wrote in the note stays.
 */

export const SECTION_START = "<!-- web-profile:start -->";
export const SECTION_END = "<!-- web-profile:end -->";

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Where person notes go: the first folder of RECALL_PEOPLE (default "People") in the vault. Null without a vault. */
export function peopleFolder(env: Record<string, string | undefined> = process.env): string | null {
  const vault = env.OBSIDIAN_VAULT?.trim();
  if (!vault) return null;
  const first = (env.RECALL_PEOPLE ?? "People").split(",")[0]?.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "") || "People";
  // A hidden or parent folder is never written to.
  const safe = first.split("/").some((part) => part === "" || part === ".." || part.startsWith(".")) ? "People" : first;
  return join(vault, safe);
}

/** One line of text from the web: no line breaks, no HTML comment (it could forge a marker), no table bar. */
const line = (text: string): string => text.replace(/\s+/g, " ").replace(/<!--|-->/g, "").replace(/\|/g, "/").trim();
/** The text of a Markdown link: no brackets. */
const label = (text: string): string => line(text).replace(/[[\]]/g, "");
/** A web address, or "" when it is not http or https. */
function url(text: string): string {
  const clean = text.trim();
  if (!/^https?:\/\/[^\s<>()]+$/i.test(clean)) return "";
  return clean;
}

const longDate = (at: Date): string => `${at.getDate()} ${MONTH_NAMES[at.getMonth()]} ${at.getFullYear()}`;
const birthLong = (birth: BirthDate): string => `${birth.day} ${MONTH_NAMES[birth.month - 1]}${birth.year === null ? "" : ` ${birth.year}`}`;

function list(title: string, items: string[]): string[] {
  const rows = items.map(line).filter(Boolean);
  return rows.length > 0 ? ["", `### ${title}`, ...rows.map((row) => `- ${row}`)] : [];
}

function links(title: string, items: { text: string; url: string }[]): string[] {
  const rows = items.flatMap((item) => {
    const href = url(item.url);
    return href ? [`- [${label(item.text) || href}](${href})`] : [];
  });
  return rows.length > 0 ? ["", `### ${title}`, ...rows] : [];
}

/** The web profile section, markers included. `almanac`: the Markdown of the almanac, or "". */
export function renderSection(profile: Profile, almanac: string, now: Date): string {
  const birth = birthOf(profile);
  const age = birth ? ageOf(birth, now) : null;
  const out = [
    SECTION_START,
    "## Web profile",
    "",
    `*Looked up on ${longDate(now)}. Confidence: ${profile.confidence}. From public web pages: check a fact before you rely on it.*`,
  ];
  const caveat = line(profile.caveat);
  if (caveat) out.push("", `> ${caveat}`);
  const head = [
    line(profile.headline) ? `- Role: ${line(profile.headline)}` : "",
    line(profile.location) ? `- Based in: ${line(profile.location)}` : "",
    birth ? `- Born: ${birthLong(birth)}${age === null ? "" : ` (age ${age})`}` : "",
  ].filter(Boolean);
  if (head.length > 0) out.push("", ...head);
  out.push(...list("Facts", profile.facts));
  out.push(...list("Career", profile.career));
  out.push(...list("Education", profile.education));
  out.push(...links("Links", profile.links.map((l) => ({ text: l.label, url: l.url }))));
  if (almanac.trim()) out.push("", "### Almanac", "", almanac.trim().replace(/^### /gm, "#### "));
  out.push(...links("Sources", profile.sources.map((s) => ({ text: s.title, url: s.url }))));
  out.push(SECTION_END);
  return out.join("\n");
}

/** A new person note: the headline as the first paragraph (recall reads it as the lead), then the section. */
export function renderNewNote(profile: Profile, section: string, now: Date): string {
  const lead = line(profile.headline);
  return [
    "---",
    "tags: [person]",
    'source: "web lookup"',
    `looked_up: "${now.toISOString().slice(0, 10)}"`,
    "---",
    `# ${label(profile.name)}`,
    "",
    ...(lead ? [`${lead}.`, ""] : []),
    section,
    "",
  ].join("\n");
}

/** The note with its web profile section replaced, or with the section added at the end when it has none. */
export const mergeSection = (existing: string, section: string): string => mergeMarked(existing, "web-profile", section);

/** The path of a new person note in `folder`, named after the person. */
export const personNotePath = (folder: string, name: string): string => join(folder, `${safeFileName(name)}.md`);

/** Writes the profile into the note at `path` (made when it is not there) and returns the path. Refuses a path that is not a plain file. */
export async function savePersonNote(path: string, profile: Profile, almanac: string, now: Date): Promise<string> {
  const section = renderSection(profile, almanac, now);
  // In the file's write queue: the meeting ledger writes to the same person notes (ledger.ts).
  await serialized(path, async () => {
    await mkdir(dirname(path), { recursive: true });
    let existing: string | null = null;
    try {
      const st = await lstat(path);
      if (!st.isFile()) throw new Error("The person note is not a plain file.");
      existing = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await writeFile(path, existing === null ? renderNewNote(profile, section, now) : mergeSection(existing, section));
  });
  return path;
}
