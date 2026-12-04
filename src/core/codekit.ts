import type { CodeView } from "./protocol";

/**
 * The parts of the Code app that the Mac server (server/coder.ts) and the store engine (src/store/code.ts) share:
 * limits, notes and the pure text helpers for what the glasses show. Nothing here needs Node.
 */

export const MAX_TABS = 6;
/** A hold that lasts this long is thrown away: its release was lost. Above the page's own limit (MAX_HOLD_MS). */
export const MAX_RECORDING_MS = 90_000;
export const DISCARD_NOTE = "Recording stopped. Nothing was sent. Hold and speak again.";
export const CAP_NOTE = `Recording stopped after ${MAX_RECORDING_MS / 1000} seconds. Nothing was sent. Hold and speak again.`;

/**
 * An allow for a request that went on show less than this long ago is ignored, whatever client sends it:
 * a second click on the phone page must not allow the next queued request unread. As MIN_SEEN_MS on the glasses.
 */
export const MIN_SHOWN_MS = 700;
/** Approval text longer than this is denied: nobody can review it on the glasses. */
export const APPROVAL_TEXT_MAX = 3000;
/** The most files a view lists, and the most top-level folders in its file map (the schema in src/core/protocol.ts refuses more). */
export const MAX_FILES = 24;
export const MAX_FOLDERS = 12;
/** The longest path a view may carry. */
export const MAX_PATH = 120;
/** Lines of the log a view keeps. */
export const LOG_LINES = 40;

export const clip = (text: string, max: number): string => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? one.slice(0, max - 1) + "…" : one;
};

/** The lines of a text: none for "", else the number of lines (a final line break does not start another). */
export const lineCount = (text: unknown): number => (typeof text === "string" && text !== "" ? text.replace(/\n$/, "").split("\n").length : 0);

/** The lines a file edit adds and removes, from its input (Edit, MultiEdit, Write, NotebookEdit); 0 and 0 for anything else. */
export function editedLines(tool: string, input: Record<string, unknown>): { added: number; removed: number } {
  switch (tool) {
    case "Edit":
      return { added: lineCount(input.new_string), removed: lineCount(input.old_string) };
    case "MultiEdit": {
      const edits = Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]) : [];
      let added = 0;
      let removed = 0;
      for (const e of edits) {
        added += lineCount(e?.new_string);
        removed += lineCount(e?.old_string);
      }
      return { added, removed };
    }
    case "Write":
      return { added: lineCount(input.content), removed: 0 };
    case "NotebookEdit":
      return { added: lineCount(input.new_source), removed: 0 };
    default:
      return { added: 0, removed: 0 };
  }
}

/**
 * Every character the glasses can draw; the rest is shown as \u{…}, because the font drops unknown glyphs silently.
 * The firmware font has no backtick (U+0060), so a backtick (shell command substitution) shows as \u{60}.
 * A real backslash that starts what looks like such an escape ("\u{") shows as \u{5c}, so typed text can never pass for
 * an escape: every "\u{" the wearer reads is one this function wrote.
 */
export const visible = (text: string): string =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    .replace(/\\(?=u\{)/g, "\\u{5c}")
    .replace(/[^\x20-\x5f\x61-\x7e\n]/gu, (ch) => `\\u{${ch.codePointAt(0)!.toString(16)}}`);

/** A fresh tab at rest: nothing was asked, shown or answered yet. A double tap there has nothing to stop or deny. */
export const isFreshView = (view: CodeView): boolean => view.state === "idle" && view.prompt === "" && view.log.length === 0 && view.result === "" && view.approval === null;
