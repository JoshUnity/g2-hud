/**
 * Vault paths: which files are shared, and which paths a note from the phone may be written to. Pure.
 * Paths are vault-relative with "/" separators, the form Obsidian's `TFile.path` uses. "" is the whole vault.
 */

/** Compare form: case and Unicode composition do not count (macOS and iOS keep names as typed, often NFD). */
export const norm = (path: string): string => path.normalize("NFC").toLowerCase();

/** A folder setting in clean form: trimmed, "/" separators, no slash at either end. "/" and "." are the whole vault. */
export function cleanFolder(input: string): string {
  const folder = input.trim().replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^\/+|\/+$/g, "");
  return folder === "." ? "" : folder.normalize("NFC");
}

/** True when the path is inside the folder ("" holds every path). */
export function inFolder(path: string, folder: string): boolean {
  return folder === "" || norm(path).startsWith(norm(folder) + "/");
}

export const inFolders = (path: string, folders: readonly string[]): boolean => folders.some((folder) => inFolder(path, folder));

/** True when a part of the path is hidden (".obsidian", ".trash", ".git") or is the vault's config folder. */
export function isHidden(path: string, configDir = ".obsidian"): boolean {
  return path.split("/").some((part) => part.startsWith(".") || part === configDir);
}

/**
 * The folders the index covers: the shared folders, plus the meetings folder when no shared folder holds it
 * (so the glasses can read past meetings). A folder inside another is dropped; "" means the whole vault.
 */
export function effectiveFolders(shared: readonly string[], meetingsFolder: string): string[] {
  const all = [...shared.map(cleanFolder), cleanFolder(meetingsFolder)];
  if (all.includes("")) return [""];
  const out: string[] = [];
  for (const folder of [...new Set(all)].sort((a, b) => a.length - b.length)) {
    if (!out.some((kept) => norm(folder) === norm(kept) || inFolder(folder, kept))) out.push(folder);
  }
  return out.sort();
}

/** Characters no file name may hold on Windows, iOS or Android, and the ones Obsidian's links cannot carry. */
const BAD_CHARS = /[\\:*?"<>|\u0000-\u001f\u007f]/;

/**
 * The vault path a note from the phone may be written to, or null when it must be refused:
 * vault-relative, no "..", "." or hidden parts, a file name that ends in ".md", inside one of `allowed`.
 */
export function checkNotePath(path: string, allowed: readonly string[], configDir = ".obsidian"): string | null {
  if (typeof path !== "string" || path.length === 0 || path.length > 500) return null;
  if (BAD_CHARS.test(path) || path.startsWith("/")) return null;
  const parts = path.normalize("NFC").split("/");
  if (parts.some((part) => part === "" || part === "." || part === ".." || part !== part.trim())) return null;
  const clean = parts.join("/");
  if (isHidden(clean, configDir)) return null;
  const name = parts[parts.length - 1]!;
  if (!name.endsWith(".md") || name.length <= 3) return null;
  return inFolders(clean, allowed) ? clean : null;
}

/** The first `maxBytes` of a text in UTF-8. A cut inside a character drops that character. */
export function cutHead(text: string, maxBytes: number): string {
  // A UTF-16 unit is at most 3 UTF-8 bytes: a short text needs no encoding.
  if (text.length * 3 <= maxBytes) return text;
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= maxBytes) return text;
  let end = maxBytes;
  // Step back to the start of a character (continuation bytes are 10xxxxxx).
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return new TextDecoder().decode(bytes.subarray(0, end));
}

/** "Meetings/2026-12-04 10-30 Budget review 2.md" → "Budget review 2": the title Answers gave the meeting. */
export function noteTitle(path: string): string {
  const name = (path.split("/").pop() ?? path).replace(/\.md$/, "");
  return name.replace(/^\d{4}-\d{2}-\d{2}(?: \d{2}-\d{2})? /, "") || name;
}

/** The folder part of a path ("" for a file at the top of the vault). */
export const parentOf = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
