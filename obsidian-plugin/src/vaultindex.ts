import type { TFile, Vault } from "obsidian";
import { HEAD_BYTES, IndexSchema, MAILBOX_VERSION, type MailboxIndex } from "../../src/core/mailbox";
import { SKIP_NAME, parseFrontmatter, recallOff } from "../../server/vaultparse";
import { cutHead, inFolders, isHidden, norm } from "./paths";

/** The schema's own limits, checked before the index is sealed so the error can name the folders. */
export const MAX_NOTES = 20_000;
export const MAX_FOLDERS = 50;
const MAX_PATH = 500;

export type IndexPlan = {
  /** The shared Markdown files, in path order. */
  files: TFile[];
  /** Changes when a shared file, the folder list, the vault name or the mailbox changes. */
  sig: string;
};

/** A version that changes when the file changes. */
export const versionOf = (file: TFile): string => `${file.stat.mtime}-${file.stat.size}`;

/** Every Markdown file the index carries: inside a shared folder, not hidden, not a sync conflict or a drawing. */
export function sharedFiles(vault: Vault, folders: readonly string[]): TFile[] {
  const configDir = vault.configDir;
  return vault
    .getMarkdownFiles()
    .filter((file) => {
      if (file.path.length > MAX_PATH || !inFolders(file.path, folders) || isHidden(file.path, configDir)) return false;
      const name = file.name.toLowerCase();
      return !name.endsWith(".excalidraw.md") && !SKIP_NAME.test(file.name);
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

async function sha256(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** What would be uploaded, without reading a file: the files and a hash of their paths and versions. */
export async function planIndex(vault: Vault, folders: readonly string[], scope: string): Promise<IndexPlan> {
  const files = sharedFiles(vault, folders);
  const sig = await sha256(JSON.stringify([scope, vault.getName(), folders, files.map((f) => [f.path, versionOf(f)])]));
  return { files, sig };
}

/**
 * The part of a note the index carries. A note marked `recall: false` carries only its frontmatter: Answers
 * needs its title, aliases and kind to keep those names out of recall, and never its text.
 */
export function headOf(text: string): string {
  const { front, closed } = parseFrontmatter(text);
  if (front && recallOff(front)) {
    const lines = text.replace(/^﻿/, "").replace(/\r\n/g, "\n").split("\n");
    // The opening "---", the block, and the closing "---" when there is one.
    return cutHead(lines.slice(0, front.split("\n").length + (closed ? 2 : 1)).join("\n"), HEAD_BYTES);
  }
  return cutHead(text, HEAD_BYTES);
}

/** The index of the planned files. Reads each through Obsidian's cache. */
export async function buildIndex(vault: Vault, plan: IndexPlan, folders: readonly string[], now: number): Promise<MailboxIndex> {
  if (folders.length > MAX_FOLDERS) throw new IndexTooBig(`More than ${MAX_FOLDERS} shared folders. Share fewer folders, or a folder that holds them.`);
  if (plan.files.length > MAX_NOTES) {
    throw new IndexTooBig(`The shared folders hold ${plan.files.length} notes; the limit is ${MAX_NOTES}. ${biggestFolders(plan.files.map((f) => ({ path: f.path, size: 1 })), "notes")}`);
  }
  const notes: MailboxIndex["notes"] = [];
  for (const file of plan.files) {
    const text = await vault.cachedRead(file);
    notes.push({ path: file.path, version: versionOf(file), size: file.stat.size, head: headOf(text) });
  }
  return IndexSchema.parse({ v: MAILBOX_VERSION, at: now, vault: vault.getName().slice(0, 200), folders: [...folders], notes });
}

export class IndexTooBig extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IndexTooBig";
  }
}

const mb = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;

/** "Biggest folders: People (12 MB), Projects (8.4 MB)." Counted by top-level folder (and second level under one shared folder). */
export function biggestFolders(items: { path: string; size: number }[], unit: "bytes" | "notes" = "bytes", top = 3): string {
  const sizes = new Map<string, { name: string; size: number }>();
  for (const item of items) {
    const parts = item.path.split("/");
    const name = parts.length > 1 ? parts[0]! : "(top of the vault)";
    const key = norm(name);
    const entry = sizes.get(key) ?? { name, size: 0 };
    entry.size += item.size;
    sizes.set(key, entry);
  }
  let list = [...sizes.values()];
  // One folder holds everything: show the folders inside it instead.
  if (list.length === 1 && items.some((i) => i.path.split("/").length > 2)) {
    const inner = new Map<string, { name: string; size: number }>();
    for (const item of items) {
      const parts = item.path.split("/");
      const name = parts.length > 2 ? `${parts[0]}/${parts[1]}` : parts[0]!;
      const entry = inner.get(norm(name)) ?? { name, size: 0 };
      entry.size += item.size;
      inner.set(norm(name), entry);
    }
    list = [...inner.values()];
  }
  const shown = list
    .sort((a, b) => b.size - a.size)
    .slice(0, top)
    .map((e) => `${e.name} (${unit === "bytes" ? mb(e.size) : `${e.size} notes`})`);
  return shown.length ? `Biggest folders: ${shown.join(", ")}.` : "";
}

/** Bytes of the heads, by path: what fills the index. */
export const headSizes = (index: MailboxIndex): { path: string; size: number }[] =>
  index.notes.map((n) => ({ path: n.path, size: new TextEncoder().encode(n.head).length }));
