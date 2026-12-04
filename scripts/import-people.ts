// Turns a contact list into person notes in the Obsidian vault, so Answers knows the people.
// Run as: npm run import:people -- <source> <file> [--vault <path>] [--out <folder>] [--dry]
//   contacts <file.vcf>          a vCard export (macOS Contacts: File, Export, Export vCard)
//   linkedin <Connections.csv>   LinkedIn's data export
//   instagram <file.json>        following.json or followers_1.json of Instagram's data download
// --vault: the vault (default: OBSIDIAN_VAULT). --out: the people folder in the vault (default: the first
// folder of RECALL_PEOPLE, else "People"). --dry: write nothing, print what a run would do.
// No network and no model: local files only. Phone numbers, email addresses, street addresses and card
// notes are not imported (see server/importpeople.ts).
import { lstat, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  indexNotes,
  instagramHandles,
  matchHandles,
  noteFileName,
  parseInstagram,
  parseLinkedIn,
  parseVCards,
  renderBody,
  renderInstagramBody,
  renderNewNote,
  sectionOf,
  SKIP_NO_DETAILS,
  updateNote,
  type ExistingNote,
  type Skips,
  type Source,
} from "../server/importpeople";
import { peopleFolder } from "../server/personnote";
import { fold } from "../server/recall";

export const SKIP_NOT_PLAIN = "note is not a plain file";
export const SKIP_AMBIGUOUS = "more than one note has this name";

export type ImportOptions = { source: Source; file: string; folder: string; dry: boolean };
export type ImportReport = {
  /** File names in the people folder. */
  created: string[];
  updated: string[];
  unchanged: number;
  skipped: Skips;
  /** Instagram only: handles that match no note. Null for the other sources. */
  unmatched: number | null;
};

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "ENOENT";

/** The plain Markdown files of the people folder. A link is not read. */
async function readNotes(folder: string): Promise<ExistingNote[]> {
  let entries;
  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
  const notes: ExistingNote[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/\.md$/i.test(entry.name) || entry.name.startsWith(".")) continue;
    notes.push({ file: entry.name, text: await readFile(join(folder, entry.name), "utf8") });
  }
  return notes;
}

type Outcome = "created" | "updated" | "unchanged" | "refused";

/**
 * Writes one note. `next` gets the text that is there now (null when there is no file) and gives the new text.
 * Refuses a path that is a link or not a plain file, as savePersonNote does.
 */
async function writeNote(path: string, next: (existing: string | null) => string, dry: boolean): Promise<Outcome> {
  let existing: string | null = null;
  try {
    const st = await lstat(path);
    if (!st.isFile()) return "refused";
    existing = await readFile(path, "utf8");
  } catch (error) {
    if (!missing(error)) throw error;
  }
  const text = next(existing);
  if (existing !== null && text === existing) return "unchanged";
  // "wx" for a new note: it fails when something appeared at the path, and it does not follow a link.
  if (!dry) await writeFile(path, text, existing === null ? { flag: "wx" } : {});
  return existing === null ? "created" : "updated";
}

export async function runImport(options: ImportOptions): Promise<ImportReport> {
  const { source, folder, dry } = options;
  const text = await readFile(options.file, "utf8");
  const notes = await readNotes(folder);
  const report: ImportReport = { created: [], updated: [], unchanged: 0, skipped: {}, unmatched: null };
  const skip = (reason: string): void => {
    report.skipped[reason] = (report.skipped[reason] ?? 0) + 1;
  };
  const record = (outcome: Outcome, file: string): void => {
    if (outcome === "created") report.created.push(file);
    else if (outcome === "updated") report.updated.push(file);
    else if (outcome === "unchanged") report.unchanged++;
    else skip(SKIP_NOT_PLAIN);
  };

  if (source === "instagram") {
    // Handles only, no real names: a handle is added to a note that exists. It never makes a note.
    const { byFile, unmatched } = matchHandles(parseInstagram(text), notes);
    report.unmatched = unmatched;
    for (const [file, handles] of byFile) {
      const next = (existing: string | null): string => {
        if (existing === null) throw new Error(`The note ${file} is gone.`);
        return updateNote(existing, "instagram", renderInstagramBody([...instagramHandles(existing), ...handles]));
      };
      record(await writeNote(join(folder, file), next, dry), file);
    }
    return report;
  }

  const parsed = source === "contacts" ? parseVCards(text) : parseLinkedIn(text);
  report.skipped = { ...parsed.skipped };
  const index = indexNotes(notes);
  let folderMade = false;
  for (const person of parsed.people) {
    const body = renderBody(source, person);
    if (!body) {
      skip(SKIP_NO_DETAILS);
      continue;
    }
    const match = index.get(fold(person.name));
    if (match === null) {
      skip(SKIP_AMBIGUOUS);
      continue;
    }
    const file = match ?? noteFileName(person.name);
    if (!dry && !folderMade) {
      await mkdir(folder, { recursive: true });
      folderMade = true;
    }
    const next = (existing: string | null): string => (existing === null ? renderNewNote(source, person) : updateNote(existing, sectionOf(source), body));
    record(await writeNote(join(folder, file), next, dry), file);
  }
  return report;
}

/** The final report as text. A dry run lists the notes; a real run gives the counts. */
export function formatReport(report: ImportReport, options: ImportOptions): string {
  const out: string[] = [];
  const will = options.dry ? "Would create" : "Created";
  const willUpdate = options.dry ? "Would update" : "Updated";
  if (options.dry) {
    out.push(`Dry run: nothing is written. People folder: ${options.folder}`);
    for (const file of report.created) out.push(`  create  ${file}`);
    for (const file of report.updated) out.push(`  update  ${file}`);
  } else out.push(`People folder: ${options.folder}`);
  out.push(`${will}: ${report.created.length}`, `${willUpdate}: ${report.updated.length}`, `Unchanged: ${report.unchanged}`);
  const reasons = Object.entries(report.skipped);
  out.push(`Skipped: ${reasons.reduce((sum, [, count]) => sum + count, 0)}`);
  for (const [reason, count] of reasons) out.push(`  ${reason}: ${count}`);
  if (report.unmatched !== null) out.push(`Handles with no person note: ${report.unmatched}`);
  return out.join("\n") + "\n";
}

const USAGE = "Usage: npm run import:people -- <contacts|linkedin|instagram> <file> [--vault <path>] [--out <folder>] [--dry]";

/** The options of a command line. Throws with a clear message when it is not usable. */
export function parseArgs(argv: string[], env: Record<string, string | undefined> = process.env): ImportOptions & { vault: string } {
  const plain: string[] = [];
  let vault = env.OBSIDIAN_VAULT?.trim() ?? "";
  let out = "";
  let dry = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--dry") dry = true;
    else if (arg === "--vault" || arg === "--out") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error(`${arg} needs a value.\n${USAGE}`);
      if (arg === "--vault") vault = value;
      else out = value;
    } else if (arg.startsWith("--")) throw new Error(`Unknown option: ${arg}\n${USAGE}`);
    else plain.push(arg);
  }
  const [source, file] = plain;
  if (plain.length !== 2 || !file || (source !== "contacts" && source !== "linkedin" && source !== "instagram")) throw new Error(USAGE);
  if (!vault) throw new Error("No vault: set OBSIDIAN_VAULT or give --vault <path>.");
  const root = resolve(vault);
  let folder = peopleFolder({ ...env, OBSIDIAN_VAULT: root }) ?? join(root, "People");
  if (out) {
    const parts = out.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").split("/");
    if (isAbsolute(out) || parts.some((part) => part === "" || part === ".." || part.startsWith("."))) {
      throw new Error("--out is a folder in the vault, such as People or CRM/People. It cannot be hidden or outside the vault.");
    }
    folder = join(root, ...parts);
  }
  return { source, file: resolve(file), folder, dry, vault: root };
}

async function main(): Promise<void> {
  try {
    const options = parseArgs(process.argv.slice(2));
    const vault = await stat(options.vault).catch(() => null);
    if (!vault?.isDirectory()) throw new Error(`The vault is not a folder: ${options.vault}`);
    process.stdout.write(formatReport(await runImport(options), options));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
