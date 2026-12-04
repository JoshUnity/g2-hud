import { log } from "../../server/log";
import { collectDigests, DRAFT_MARK } from "../../server/meetingnotes";
import { fileStamp, renderNote, safeFileName, type MeetingSummary, type NoteAnswer, type NoteLine } from "../../server/notes";
import { HEAD_BYTES } from "../../server/vaultparse";
import type { VaultStore } from "./vaultstore";

/**
 * Meeting notes in the user's notes place: the page's version of the server's `MeetingRecorder` and
 * `recentMeetings` (server/meetings.ts). The note has the same file name and the same content.
 *
 * One difference: the server appends to a draft file as people speak. Here every write to GitHub is a commit
 * (and every write to the Obsidian mailbox a new note), so nothing is written until the conversation ends.
 * The conversation waits in the page's memory.
 */

/** The notes place did not take the note. The recorder keeps the conversation in memory, so a later save can work. */
export class VaultWriteError extends Error {}

export class MeetingRecorder {
  private lines: NoteLine[] = [];
  private answers: NoteAnswer[] = [];
  /** Vault notes quoted to Claude in this conversation (vault-relative paths), for the audit section of the note. */
  private recalled = new Set<string>();

  constructor(
    private store: VaultStore,
    /** Where meeting notes go, as a path in the repository. */
    private folder: string,
  ) {}

  get lastActivity(): number {
    return this.lines[this.lines.length - 1]?.at.getTime() ?? 0;
  }

  get hasLines(): boolean {
    return this.lines.length > 0;
  }

  add(line: NoteLine): void {
    this.lines.push(line);
  }

  addAnswer(answer: NoteAnswer): void {
    if (this.lines.length > 0) this.answers.push(answer);
  }

  /** Records the vault notes quoted in a request. Like answers, only while a conversation is being recorded. */
  addRecalled(paths: string[]): void {
    if (this.lines.length === 0) return;
    for (const path of paths) this.recalled.add(path);
  }

  /**
   * The notes already in the folder. A place that names clashing files itself (the mailbox) needs the list only
   * for a nicer name: when it cannot list (no index yet, offline), the note is still written.
   */
  private async takenNames(): Promise<{ path: string }[]> {
    if (!this.store.resolvesClashes) return this.store.list([this.folder]);
    try {
      return await this.store.list([this.folder]);
    } catch (error) {
      log.debug("meeting folder not listed; the notes place resolves name clashes", { error: String(error) });
      return [];
    }
  }

  /**
   * Ends the conversation and writes the note. New lines that arrive meanwhile start a new note.
   * Returns null when there was nothing to save. Throws `VaultWriteError` when the note could not be written.
   */
  async finish(summarize: (lines: NoteLine[]) => Promise<MeetingSummary | null>): Promise<{ title: string; path: string } | null> {
    const { lines, answers, recalled } = this;
    this.lines = [];
    this.answers = [];
    this.recalled = new Set();
    const first = lines[0];
    if (!first) return null;

    const summary = await summarize(lines).catch((error: unknown) => {
      log.warn("summary failed; saving transcript only", { error: String(error) });
      return null;
    });
    const title = summary?.title.trim() || "Conversation";
    const base = `${fileStamp(first.at)} ${safeFileName(title)}`;
    try {
      // A note with this name is never replaced: a second one gets " 2".
      const taken = new Set((await this.takenNames()).map((f) => f.path.toLowerCase()));
      const at = (n: number): string => `${this.folder ? this.folder + "/" : ""}${base}${n > 1 ? ` ${n}` : ""}.md`;
      let n = 1;
      while (taken.has(at(n).toLowerCase())) n++;
      const path = at(n);
      await this.store.write(path, renderNote(title, summary, lines, answers, [...recalled].sort()));
      log.debug("meeting saved", { path });
      return { title, path };
    } catch (error) {
      // Nothing is saved: put the conversation back so a later save can work.
      this.lines = [...lines, ...this.lines];
      this.answers = [...answers, ...this.answers];
      this.recalled = new Set([...recalled, ...this.recalled]);
      throw new VaultWriteError(String(error), { cause: error });
    }
  }
}

/**
 * Digests of the most recent finished notes this app wrote, newest first, for recall (the rules of
 * `collectDigests`: only own notes, never `recall: false`, never an unclosed frontmatter). Never rejects.
 */
export async function recentMeetings(store: VaultStore, folder: string, limit = 8, maxChars = 12_000): Promise<string> {
  let names: string[];
  try {
    const prefix = folder ? folder + "/" : "";
    // Only the files directly in the folder, like the server's readdir; a draft is not a finished note.
    names = (await store.list([folder])).map((f) => f.path).filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/") && !p.includes(DRAFT_MARK)).map((p) => p.slice(prefix.length));
  } catch (error) {
    log.warn("could not list meeting notes; no past meetings for recall", { error: String(error) });
    return "";
  }
  return collectDigests(names, (name) => store.read(`${folder ? folder + "/" : ""}${name}`, HEAD_BYTES), limit, maxChars, (name, error) =>
    log.warn("could not read meeting note; skipped for recall", { name, error: String(error) }),
  );
}
