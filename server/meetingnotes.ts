import { digestBody } from "./notes";
import { parseFrontmatter, recallOff } from "./vaultparse";

/**
 * The rules for the meeting notes this app wrote, with no file system: which file names count, which notes
 * recall may read, and the digest that goes into the prompt. The Mac server reads the folder with `fs`
 * (meetings.ts); the store build's page reads it from the notes vault (src/store/vault.ts).
 */

export const DRAFT_MARK = "(recording)";
/** File names of finished notes: "2026-11-23 14-05 <title>.md". */
export const NOTE_NAME = /^\d{4}-\d{2}-\d{2} \d{2}-\d{2} .+\.md$/;

/** True for a note this app wrote. Tolerant of Obsidian rewriting the YAML (quotes removed). */
export function isOwnNote(front: string): boolean {
  return /^source:\s*["']?Even G2["']?\s*$/m.test(front);
}

/** The file names of finished notes, newest first. */
export function finishedNoteNames(names: string[]): string[] {
  return names.filter((name) => NOTE_NAME.test(name) && !name.includes(DRAFT_MARK)).sort().reverse();
}

/**
 * Digests of the most recent finished notes, newest first, for recall.
 * Only notes this app wrote count; other notes in the folder are never read into a prompt.
 * A note marked `recall: false` in its frontmatter is skipped and does not count toward the limit,
 * and so is a note whose frontmatter is not closed (it cannot be checked).
 * The opt-out test is recallOff from vaultparse.ts, the same rule that keeps the note out of the recall index.
 * Never rejects: an unreadable entry is skipped (`onSkip` hears of it).
 */
export async function collectDigests(
  names: string[],
  read: (name: string) => Promise<string>,
  limit: number,
  maxChars: number,
  onSkip: (name: string, error: unknown) => void = () => undefined,
): Promise<string> {
  const parts: string[] = [];
  let used = 0;
  let own = 0;
  for (const name of finishedNoteNames(names)) {
    if (own >= limit) break;
    let markdown: string;
    try {
      markdown = await read(name);
    } catch (error) {
      onSkip(name, error);
      continue;
    }
    const { front, body, closed } = parseFrontmatter(markdown);
    if (!closed || !isOwnNote(front) || recallOff(front)) continue;
    own++;
    const text = `### ${name.replace(/\.md$/, "")}\n${digestBody(body)}`;
    // One large note does not push out the older ones.
    if (used + text.length > maxChars) continue;
    parts.push(text);
    used += text.length;
  }
  return parts.join("\n\n");
}
