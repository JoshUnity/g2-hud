import { TFile, TFolder, normalizePath, type TAbstractFile, type Vault } from "obsidian";
import { MailboxError, type Mailbox } from "../../src/core/mailbox";
import { checkNotePath, norm, noteTitle, parentOf } from "./paths";

export type Delivery = {
  /** Notes written into the vault, in inbox order. */
  saved: { path: string; title: string }[];
  /** Notes refused for their path, and removed from the inbox. */
  refused: string[];
  /** Notes left in the inbox for the next run, with the reason in plain words. */
  kept: { id: string; reason: string }[];
};

export type InboxLog = { warn(message: string, fields?: Record<string, unknown>): void };

/** A child of a folder by name, ignoring case and Unicode form (the file systems of macOS, iOS and Windows do too). */
function child(folder: TFolder, name: string): TAbstractFile | null {
  const want = norm(name);
  return folder.children.find((c) => norm(c.name) === want) ?? null;
}

/** The folder at `path`, made where missing. An existing folder keeps its own spelling. */
async function ensureFolder(vault: Vault, path: string): Promise<TFolder> {
  let folder = vault.getRoot();
  for (const part of path ? path.split("/") : []) {
    const found = child(folder, part);
    if (found instanceof TFolder) {
      folder = found;
      continue;
    }
    if (found) throw new Error(`A file is in the way of the folder "${part}".`);
    const next = folder.isRoot() ? part : `${folder.path}/${part}`;
    folder = await vault.createFolder(normalizePath(next));
  }
  return folder;
}

/**
 * Writes a note without replacing anything: at its own name when that is free, else "<name> 2.md", "<name> 3.md", …
 * A file there with the same text means an earlier run wrote it already (and the inbox delete then failed): that
 * path is the answer and nothing is written twice.
 */
export async function writeNote(vault: Vault, path: string, text: string): Promise<{ path: string; created: boolean }> {
  const folder = await ensureFolder(vault, parentOf(path));
  const base = (path.split("/").pop() ?? path).replace(/\.md$/, "");
  for (let n = 1; n < 1000; n++) {
    const name = `${base}${n > 1 ? ` ${n}` : ""}.md`;
    const existing = child(folder, name);
    if (existing instanceof TFile) {
      if ((await vault.read(existing)) === text) return { path: existing.path, created: false };
      continue;
    }
    if (existing) continue;
    const file = await vault.create(normalizePath(folder.isRoot() ? name : `${folder.path}/${name}`), text);
    return { path: file.path, created: true };
  }
  throw new Error("Too many notes with this name.");
}

/**
 * Moves every note waiting in the inbox into the vault. A note leaves the inbox only after it was written,
 * or when its path is refused. One bad note does not stop the others. Throws only when the inbox cannot be listed.
 */
export async function deliverInbox(
  box: Mailbox,
  vault: Vault,
  allowed: readonly string[],
  options: { log: InboxLog; skip?: Set<string> } = { log: console },
): Promise<Delivery> {
  const result: Delivery = { saved: [], refused: [], kept: [] };
  const items = await box.listInbox();
  for (const item of items) {
    if (options.skip?.has(item.id)) continue;
    let note;
    try {
      note = await box.getNote(item.id);
    } catch (error) {
      // A note this code cannot open stays in the inbox (it may be for a newer version); it is not tried again until restart.
      if (error instanceof MailboxError && error.status === undefined) options.skip?.add(item.id);
      result.kept.push({ id: item.id, reason: error instanceof Error ? error.message : String(error) });
      continue;
    }
    if (!note) continue;
    const path = checkNotePath(note.path, allowed, vault.configDir);
    if (!path) {
      options.log.warn("Answers for G2: refused a note with a path outside the shared folders", { path: note.path });
      try {
        await box.deleteNote(item.id);
        result.refused.push(note.path);
      } catch (error) {
        result.kept.push({ id: item.id, reason: error instanceof Error ? error.message : String(error) });
      }
      continue;
    }
    let written: { path: string; created: boolean };
    try {
      written = await writeNote(vault, path, note.text);
    } catch (error) {
      result.kept.push({ id: item.id, reason: `Could not save "${noteTitle(path)}": ${error instanceof Error ? error.message : String(error)}` });
      continue;
    }
    // Written by an earlier run whose delete failed: no second notice.
    if (written.created) result.saved.push({ path: written.path, title: noteTitle(path) });
    try {
      await box.deleteNote(item.id);
    } catch (error) {
      // Saved, but still in the inbox: the next run finds the same text at that path and only deletes it.
      result.kept.push({ id: item.id, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
}
