import { log } from "./log";
import { digestBody } from "./notes";
import { fold } from "./recall";

/**
 * The part of the vault code that touches no file system and no `process`: the settings types, the note parser
 * (frontmatter, recall opt-out, extracts) and the folder rules. The Mac server scans with `fs` (vault.ts); the
 * store build's page scans a GitHub repository (src/store/vault.ts). Both feed the same `parseNote`.
 */

/** Settings of vault recall. Folder entries are vault-relative, "" is the vault root. */
export type VaultConfig = {
  root: string;
  folders: string[];
  exclude: string[];
  people: string[];
  meetings: string;
  self: string[];
  cue: boolean;
};
export type NoteKind = "person" | "meeting" | "daily" | "note";
export type VaultNote = {
  path: string;
  title: string;
  kind: NoteKind;
  date: number | null;
  mtimeMs: number;
  aliases: string[];
  people: string[];
  topics: string[];
  links: string[];
  lead: string;
  paras: string[];
  decisions: string[];
  tasks: string[];
  /**
   * The note's kept text in reading order, one paragraph or bullet a line (open tasks last, as "Open: …"): what the
   * person graph quotes around a mention. Absent on notes made before it existed (tests, old caches).
   */
  lines?: string[];
  /** Dated lines: an importer's structured bullets, and dated bullets that cite a chat or a note. Newest first. */
  items?: NoteItem[];
  /** A person note with no text of its own, only an importer's lines. */
  stub?: true;
};
/**
 * One dated line. From an importer block (`intake`: "- 2026-08-03 · Area · Who: … · Asked: … · Josh promised or did: …
 * [transcript](<path>)"), or a dated bullet elsewhere that links to a note in a folder (a timeline line, a source chat).
 */
export type NoteItem = {
  date: number | null;
  area: string;
  who: string;
  asked: string;
  did: string;
  /** The rest of the line, as plain text. */
  text: string;
  /** The chat, transcript or note the line cites: a vault-relative path without ".md", and the link's label. */
  source: { path: string; label: string } | null;
  intake: boolean;
};
/** A note marked recall: false. It holds no text, only the names that must never match. */
export type BlockedNote = { blocked: true; path: string; kind: NoteKind; names: string[] };
export type ScanStats = {
  files: number;
  read: number;
  removed: number;
  skipped: number;
  evicted: number;
  ms: number;
  buildMs: number;
  capped: boolean;
};

export const HEAD_BYTES = 65_536,
  MAX_INDEX_NOTES = 20_000,
  RESCAN_MS = 60_000,
  SCAN_WARN_MS = 30_000;

const LEAD_CHARS = 240;
const PARA_CHARS = 240;
const MAX_PARAS = 6;
const ITEM_CHARS = 120;
const MAX_DECISIONS = 5;
const MAX_TASKS = 8;
const MAX_LINES = 40;
const LINE_CHARS = 240;
const LINES_CHARS = 6_000;
const MAX_ITEMS = 40;
const FIELD_CHARS = 240;
const DISPLAY_KEYS = ["role", "company", "org", "team", "location"];
export const SKIP_NAME = /\.sync-conflict-|conflicted copy|\(recording\)/i;
const STAMP = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2})-(\d{2}))?/;

/** Path comparison form: APFS keeps names as created (sometimes NFD), and settings are usually NFC. */
export const norm = (s: string) => s.normalize("NFC").toLowerCase();

/** Trim, forward slashes, no leading or trailing slash, NFC. */
export function cleanEntry(entry: string): string {
  return entry.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").normalize("NFC");
}

export function list(value: string | undefined): string[] {
  return (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

/** Reads the recall settings. Null (recall off) unless the vault, the folders and the wearer's name are all set. */
export function vaultConfig(env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {}): VaultConfig | null {
  const raw = env.RECALL_FOLDERS?.trim();
  if (!raw) return null;
  const root = env.OBSIDIAN_VAULT?.trim();
  if (!root) {
    log.warn("vault recall off: RECALL_FOLDERS needs OBSIDIAN_VAULT");
    return null;
  }
  const user = env.HUD_USER_NAME?.trim();
  if (!user) {
    log.warn("vault recall off: RECALL_FOLDERS needs HUD_USER_NAME");
    return null;
  }
  const folders: string[] = [];
  for (const entry of list(raw)) {
    const slashed = entry.replace(/\\/g, "/");
    if (slashed.startsWith("/") || /^[A-Za-z]:/.test(slashed) || slashed.startsWith("~")) {
      log.warn("RECALL_FOLDERS entry ignored: absolute path", { entry });
      continue;
    }
    const clean = cleanEntry(slashed);
    if (clean === ".") {
      folders.push("");
      continue;
    }
    if (!clean) continue;
    if (clean.split("/").some((part) => part === ".." || part.startsWith("."))) {
      log.warn("RECALL_FOLDERS entry ignored: hidden or parent folder", { entry });
      continue;
    }
    folders.push(clean);
  }
  if (folders.length === 0) {
    log.warn("vault recall off: no valid RECALL_FOLDERS entry");
    return null;
  }
  const people = list(env.RECALL_PEOPLE ?? "People").map(cleanEntry).filter(Boolean);
  return {
    root,
    folders,
    exclude: excludeEntries(list(env.RECALL_EXCLUDE), root),
    people,
    meetings: cleanEntry(env.MEETINGS_FOLDER ?? "Meetings"),
    self: [fold(user)],
    cue: env.RECALL_CUE?.trim().toLowerCase() !== "off",
  };
}

/** RECALL_EXCLUDE entries in vault-relative form. An entry that can never match is dropped with a warning. */
function excludeEntries(entries: string[], root: string): string[] {
  const rootClean = cleanEntry(root);
  const out: string[] = [];
  for (const entry of entries) {
    let slashed = entry.replace(/\\/g, "/").replace(/^(?:\.\/+)+/, "");
    if (slashed.startsWith("/")) {
      const clean = cleanEntry(slashed);
      if (rootClean && norm(clean).startsWith(norm(rootClean) + "/")) slashed = clean.slice(rootClean.length + 1);
    }
    slashed = slashed.replace(/\/\*{1,2}$/, "");
    const clean = cleanEntry(slashed);
    if (!clean) continue;
    if (/[*?[]/.test(clean) || slashed.startsWith("/") || slashed.startsWith("~") || /^[A-Za-z]:/.test(slashed) || clean.split("/").some((part) => part === ".." || part === ".")) {
      log.warn("RECALL_EXCLUDE entry cannot match", { entry });
      continue;
    }
    out.push(clean);
  }
  return out;
}


/**
 * True when a vault-relative path is inside an excluded folder. An entry with a "/" is a path prefix;
 * an entry without one matches a folder of that name at any depth. NFC and lower case on both sides.
 */
export function excluded(relPath: string, exclude: string[]): boolean {
  const path = norm(cleanEntry(relPath));
  const parts = path.split("/");
  for (const raw of exclude) {
    const entry = norm(cleanEntry(raw));
    if (!entry) continue;
    if (entry.includes("/")) {
      if (path === entry || path.startsWith(entry + "/")) return true;
    } else if (parts.includes(entry)) {
      return true;
    }
  }
  return false;
}

/** One frontmatter item: no quotes, no [[ ]], no |alias part, no leading #. */
function cleanItem(item: string): string {
  let s = item.trim();
  if (/^".*"$|^'.*'$/.test(s)) s = s.slice(1, -1).trim();
  s = s.replace(/^\[\[/, "").replace(/\]\]$/, "");
  const bar = s.indexOf("|");
  if (bar >= 0) s = s.slice(0, bar);
  return s.replace(/^#/, "").trim();
}

function parseValue(value: string): string[] {
  const v = value.trim();
  if (!v) return [];
  if (v.startsWith("[") && v.endsWith("]") && !v.startsWith("[[")) {
    try {
      const parsed: unknown = JSON.parse(v);
      if (Array.isArray(parsed)) return parsed.map((x) => cleanItem(String(x))).filter(Boolean);
    } catch {
      // not JSON: a YAML flow list
    }
    return v.slice(1, -1).split(",").map(cleanItem).filter(Boolean);
  }
  if (/^"[^"]*"$|^'[^']*'$/.test(v)) return [cleanItem(v)].filter(Boolean);
  return v.split(",").map(cleanItem).filter(Boolean);
}

/**
 * A shallow frontmatter reader (no YAML dependency). Keys are lower case; every value is a list.
 * front is the raw text of the block, for recallOff.
 * An unclosed block loses its lines up to the first blank line, and the note has no meta; front holds those lines
 * and closed is false.
 */
export function parseFrontmatter(text: string): { meta: Record<string, string[]>; body: string; front: string; closed: boolean } {
  const clean = text.replace(/^﻿/, "").replace(/\r\n/g, "\n");
  const lines = clean.split("\n");
  const meta: Record<string, string[]> = {};
  if (lines[0]?.trim() !== "---") return { meta, body: clean, front: "", closed: true };
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === "---") {
      end = i;
      break;
    }
  }
  if (end < 0) {
    const blank = lines.findIndex((line) => line.trim() === "");
    const front = lines.slice(1, blank < 0 ? lines.length : blank).join("\n");
    return { meta, body: blank < 0 ? "" : lines.slice(blank + 1).join("\n"), front, closed: false };
  }
  for (let i = 1; i < end; i++) {
    const match = /^["']?([A-Za-z_][\w-]*)["']?\s*:\s*(.*)$/.exec(lines[i] ?? "");
    if (!match) continue;
    const key = (match[1] ?? "").toLowerCase();
    const value = match[2] ?? "";
    if (value.trim()) {
      meta[key] = parseValue(value);
      continue;
    }
    const items: string[] = [];
    while (i + 1 < end) {
      const item = /^\s*-\s+(.*)$/.exec(lines[i + 1] ?? "");
      if (!item) break;
      const cleaned = cleanItem(item[1] ?? "");
      if (cleaned) items.push(cleaned);
      i++;
    }
    meta[key] = items;
  }
  return { meta, body: lines.slice(end + 1).join("\n"), front: lines.slice(1, end).join("\n"), closed: true };
}

const RECALL_KEY = /^\s*["']?recall["']?\s*:(.*)$/i;

/** A value without a YAML tag such as "!!bool". */
const untag = (s: string) => s.trim().replace(/^!!\w+(?:\s+|$)/, "").trim();

/**
 * True when frontmatter text opts the note out of recall ("recall: false"). The one rule for the index
 * (parseNote) and the past-meeting notes (recentMeetings). It errs towards blocking: any case, quotes,
 * a trailing comment, a flow list, a block list, a quoted or indented key, and any of several recall lines.
 */
export function recallOff(front: string): boolean {
  const lines = front.split(/\r?\n/);
  return lines.some((line, i) => {
    const key = RECALL_KEY.exec(line);
    if (!key) return false;
    let value = untag(key[1] ?? "");
    // An empty value, a comment, an open "[" or a block scalar header: the value is on a later line.
    for (let j = i + 1; (!value || value.startsWith("#") || /^(?:\[|[|>][-+\d]*)$/.test(value)) && j < lines.length; j++) {
      const next = lines[j] ?? "";
      if (!next.trim() || /^\s*#/.test(next)) continue;
      const item = /^\s*-(?:\s+(.*))?$/.exec(next);
      if (item) {
        value = untag(item[1] ?? "");
        continue;
      }
      // A plain scalar on an indented next line ("recall:\n  false") is the value too.
      const cont = /^\s+([^\s#-].*)$/.exec(next);
      if (cont) value = untag(cont[1] ?? "");
      break;
    }
    return /^[[\s"']*false\b/i.test(value);
  });
}

/** Markdown to plain text: link targets, URLs, tags, block ids and emphasis go; "<" and ">" never stay. */
export function flatten(line: string): string {
  return line
    .replace(/!?\[\[([^\]|#]*)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_m, target: string, alias: string | undefined) => alias ?? target)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\b(?:https?|ftp|file|obsidian|mailto):\/?\/?\S+/gi, "")
    .replace(/\bwww\.\S+/gi, "")
    .replace(/<\/?[A-Za-z][^>]*>/g, "")
    .replace(/[<>]/g, "")
    .replace(/(^|\s)\^[A-Za-z0-9-]+(?=\s|$)/g, "$1")
    .replace(/\*+|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const FIELD = /^\s*(?:[-*+]\s+)?([\p{L}\w][\p{L}\w .'’-]{0,30})::?\s/u;
const EMAIL = /\S+@\S+\.\w+/;
const PHONE = /\+?\d(?:[ ().-]{0,2}\d){8,}/;
const SECRET = /\b(pass(word|code|phrase)?|pwd|secret|api[ _-]?key|token|pin|iban|cvv|ssn)\b\s*[:=]|[A-Za-z0-9_\-]{32,}/i;

/** The line filter (best effort): false for field-shaped lines, Dataview fields, emails, phone numbers and secrets. */
export function keepLine(line: string): boolean {
  const field = FIELD.exec(line);
  if (field && !DISPLAY_KEYS.includes((field[1] ?? "").trim().toLowerCase())) return false;
  if (line.includes("::")) return false;
  if (EMAIL.test(line)) return false;
  const noDates = line.replace(/\b\d{4}-\d{2}-\d{2}(?: \d{2}-\d{2})?\b/g, " ").replace(/\b\d{1,2}:\d{2}\b/g, " ");
  if (PHONE.test(noDates)) return false;
  if (SECRET.test(line)) return false;
  return true;
}

/** A fresh copy, so a kept extract does not keep the 64 KB head alive. */
const copy = (s: string) => (" " + s).slice(1);

/** Cuts on a word boundary, with "…", to at most max characters. */
function cut(s: string, max: number): string {
  if (s.length <= max) return copy(s);
  const head = s.slice(0, max - 1);
  const space = head.lastIndexOf(" ");
  return copy((space > max / 2 ? head.slice(0, space) : head).trimEnd() + "…");
}

type Block = { section: string; text: string };
type Body = { paragraphs: Block[]; bullets: Block[]; tasks: string[]; links: string[]; items: NoteItem[] };

/**
 * An importer's or a model's note about its own text, not a fact: "*Added on 2026-12-04. Check a fact before you rely
 * on it.*", "*Mined from 3 chats on …*", "*Summarised by … Check a fact …*", "*4 older chats are not listed.*".
 */
const BOILERPLATE =
  /^([*_])(?:(?:Added|Mined|Summari[sz]ed|Imported|Generated)\b[^*_]*|[^*_]*\bcheck a fact before you rely on it\b[^*_]*|\d+ older chats? (?:are|is) not listed\.?)\1$/i;
/** An importer block: its bullets are read as dated items, never as the note's prose. */
const INTAKE_BLOCK = /<!-- ([a-z0-9-]*intake):start -->([\s\S]*?)<!-- \1:end -->/g;
/** A date (and a time) at the start of a bullet, then an optional "·". */
const DATED = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2})[:-](\d{2}))?(?=\s|$)\s*(?:·\s*)?/;
/** A Markdown link: "[label](<target>)" or "[label](target)". */
const MD_LINK = /\[([^\]]*)\]\((?:<([^>]*)>|([^)\s]*))\)/g;
const WIKI_LINK = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g;
const SCHEME = /^[a-z][\w+.-]*:/i;

/** A link target as a vault-relative path without ".md", or null for a web address, a hidden, parent or excluded path. */
function sourcePath(target: string, exclude: string[]): string | null {
  let path = target.trim();
  if (!path || SCHEME.test(path)) return null;
  try {
    path = decodeURI(path);
  } catch {
    // not encoded
  }
  path = path.replace(/#.*$/, "").replace(/\\/g, "/").replace(/^(?:\.\/+|\/+)+/, "").replace(/\.md$/i, "").normalize("NFC").trim();
  if (!path || path.split("/").some((part) => part === "" || part === ".." || part.startsWith("."))) return null;
  if (excluded(path, exclude)) return null;
  return path;
}

/** One field of a dated line as plain text, or "" when the line filter refuses it. */
function itemField(raw: string): string {
  const flat = flatten(raw);
  return flat && keepLine(raw) && keepLine(flat) ? cut(flat, FIELD_CHARS) : "";
}

/**
 * A dated bullet's text (without the bullet) as an item. `intake`: from an importer block, with "Label: text" parts.
 * Null without a date, and for a line outside a block that cites nothing.
 */
function datedItem(text: string, intake: boolean, exclude: string[], links: Set<string>): NoteItem | null {
  const m = DATED.exec(text);
  if (!m) return null;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0)).getTime();
  let rest = text.slice(m[0].length);
  let source: NoteItem["source"] = null;
  // A link to a file in the vault is the source, never text; a web link keeps its label.
  rest = rest.replace(MD_LINK, (all: string, label: string, angled: string | undefined, plain: string | undefined) => {
    const target = angled ?? plain ?? "";
    if (SCHEME.test(target.trim())) return all;
    const path = sourcePath(target, exclude);
    if (path && !source) source = { path, label: flatten(label) };
    return "";
  });
  let cited = "";
  for (const link of rest.matchAll(WIKI_LINK)) {
    const target = link[1] ?? "";
    links.add(baseName(target));
    const path = sourcePath(target, exclude);
    if (path && !source && (!intake || path.includes("/"))) {
      source = { path, label: flatten(link[2] ?? baseName(target)) };
      cited = link[0];
    }
  }
  // The cited link is the source, not text.
  if (cited) rest = rest.replace(cited, "");
  if (!intake && !source) return null;
  const item: NoteItem = { date, area: "", who: "", asked: "", did: "", text: "", source, intake };
  const other: string[] = [];
  const parts = rest.split(/\s+·\s+|^·\s+|\s+·$/).map((part) => part.trim()).filter(Boolean);
  parts.forEach((part, i) => {
    const label = /^([\p{L}][\p{L} ]{0,40}?):\s+(.*)$/u.exec(part);
    const key = (label?.[1] ?? "").trim().toLowerCase();
    if (label && key === "who") item.who ||= itemField(label[2] ?? "");
    else if (label && key === "asked") item.asked ||= itemField(label[2] ?? "");
    else if (label && /\bpromised or did$/.test(key)) item.did ||= itemField(label[2] ?? "");
    else if (i === 0 && parts.length > 1 && !label && part.length <= 40 && !/\[\[/.test(part)) item.area = itemField(part);
    else {
      const field = itemField(part);
      if (field) other.push(field);
    }
  });
  item.text = cut(other.join(" · "), FIELD_CHARS);
  if (!item.who && !item.asked && !item.did && !item.text && !source) return null;
  return item;
}

/** The importer blocks of a note's text as items, and the text without them. */
function intakeBlocks(text: string, exclude: string[], links: Set<string>): { text: string; items: NoteItem[] } {
  const items: NoteItem[] = [];
  const rest = text.replace(INTAKE_BLOCK, (_all, _id: string, block: string) => {
    for (const line of block.split(/\r?\n/)) {
      if (!BULLET.test(line) || ANY_TASK.test(line)) continue;
      const item = datedItem(line.replace(BULLET, ""), true, exclude, links);
      if (item) items.push(item);
    }
    return "";
  });
  return { text: rest, items };
}

/** Newest first, at most MAX_ITEMS. */
const newestItems = (items: NoteItem[]): NoteItem[] => [...items].sort((a, b) => (b.date ?? -Infinity) - (a.date ?? -Infinity)).slice(0, MAX_ITEMS);

const TASK = /^\s*[-*+] \[ \] (.+)$/;
const ANY_TASK = /^\s*[-*+] \[.\]/;
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+/;

/** Leading container markers of a line: any mix of blockquote markers and list markers. */
const PREFIX = /^(?:\s*(?:>|(?:[-*+]|\d+[.)])(?=\s))\s*)*/;
/** A fence opener after the prefix. A backtick fence has no backtick in its info string ("```npm i```" is inline code). */
const FENCE_OPEN = /^\s*(?:(`{3,})(?!.*`)|(~{3,}))/;

/** Display width of s, with tab stops every 4 columns as in CommonMark. */
function width(s: string): number {
  let col = 0;
  for (const ch of s) col = ch === "\t" ? col + 4 - (col % 4) : col + 1;
  return col;
}

/** The number of blockquote markers that start a line, before any other text. */
const quoteDepth = (s: string) => (/^(?:\s*>)*/.exec(s)?.[0].match(/>/g) ?? []).length;

/** Length of the first n blockquote markers of s (">" and one optional space each), or -1 when s has fewer. */
function quoteEnd(s: string, n: number): number {
  let at = 0;
  for (let k = 0; k < n; k++) {
    const m = /^\s*>[ \t]?/.exec(s.slice(at));
    if (!m) return -1;
    at += m[0].length;
  }
  return at;
}

/** One pass over the body: paragraphs and bullets by section, open tasks and wikilinks, all filtered. */
function readBody(body: string, kind: NoteKind, exclude: string[] = [], links = new Set<string>()): Body {
  const paragraphs: Block[] = [];
  const bullets: Block[] = [];
  const tasks: string[] = [];
  const items: NoteItem[] = [];
  let section = "";
  let current: string[] = [];
  const close = () => {
    if (current.length > 0) paragraphs.push({ section, text: current.join(" ") });
    current = [];
  };
  let fence: string | null = null;
  // The opener's container: its quote depth, whether it sat on a list item, and the column where the
  // container's content starts. A line outside that container ends the fence; a closer sits inside it,
  // indented at most 3 more.
  let fenceDepth = 0;
  let fenceList = false;
  let fenceCol = 0;
  let inComment = false;
  let inHtmlComment = false;
  for (const raw of body.split("\n")) {
    if (fence) {
      // CommonMark: a fenced block ends with its container. A line with fewer quote markers (a blank line
      // too), or a non-blank line indented less than the list item's content, ends the fence, and the line
      // is read again as a normal line, because it may open a new fence.
      const at = fenceDepth > 0 && quoteDepth(raw) < fenceDepth ? -1 : quoteEnd(raw, fenceDepth);
      const inner = at < 0 ? "" : raw.slice(at);
      const col = width(raw.slice(0, at) + (/^\s*/.exec(inner)?.[0] ?? ""));
      if (at >= 0 && !(fenceList && inner.trim() && col < fenceCol)) {
        // Close on the same character, at least as long, nothing after it, inside the same container.
        const closer = new RegExp("^\\s*" + fence[0] + "{" + fence.length + ",}\\s*$");
        if (col <= fenceCol + 3 && closer.test(inner)) fence = null;
        continue;
      }
      fence = null;
    }
    // A fence inside a blockquote, a callout or a list item, or after any mix of them, is a fence too.
    const prefix = PREFIX.exec(raw)?.[0] ?? "";
    const fenceOpen = FENCE_OPEN.exec(raw.slice(prefix.length));
    if (fenceOpen && !inComment && !inHtmlComment) {
      fence = fenceOpen[1] ?? fenceOpen[2] ?? null;
      fenceDepth = (prefix.match(/>/g) ?? []).length;
      fenceList = /[^\s>]/.test(prefix);
      // Content column: after the list marker when the prefix ends with one, else after the last quote marker.
      const quoteTail = /^(?:[^>]*>)*[ \t]?/.exec(prefix)?.[0].length ?? 0;
      fenceCol = fenceList && /[^\s>]\s*$/.test(prefix) ? width(prefix) : fenceDepth > 0 ? width(prefix.slice(0, quoteTail)) : 0;
      continue;
    }
    let line = raw;
    // %% comments %% and <!-- comments -->, inline or across lines.
    let out = "";
    let rest = line;
    while (rest) {
      if (inComment) {
        const end = rest.indexOf("%%");
        if (end < 0) { rest = ""; break; }
        inComment = false;
        rest = rest.slice(end + 2);
        continue;
      }
      if (inHtmlComment) {
        const end = rest.indexOf("-->");
        if (end < 0) { rest = ""; break; }
        inHtmlComment = false;
        rest = rest.slice(end + 3);
        continue;
      }
      const pct = rest.indexOf("%%");
      const html = rest.indexOf("<!--");
      if (pct < 0 && html < 0) { out += rest; break; }
      if (html < 0 || (pct >= 0 && pct < html)) {
        out += rest.slice(0, pct);
        inComment = true;
        rest = rest.slice(pct + 2);
      } else {
        out += rest.slice(0, html);
        inHtmlComment = true;
        rest = rest.slice(html + 4);
      }
    }
    const touched = out !== line;
    line = out;
    if (!line.trim()) {
      // A line emptied by a comment is skipped, not blank: it does not split a paragraph.
      if (!touched) close();
      continue;
    }
    if (BOILERPLATE.test(line.trim())) {
      close();
      continue;
    }
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      close();
      section = flatten(heading[1] ?? "");
      continue;
    }
    if (/^\s*\|/.test(line) || /^\s*([-*_])(\s*\1){2,}\s*$/.test(line) || /^\s*>\s*\[!/.test(line) || line.includes("![[")) continue;
    const task = TASK.exec(line);
    if (task) {
      const text = task[1] ?? "";
      const flat = flatten(text);
      // The filter sees the flattened text too; only an app-written action item keeps its "**Owner:**" prefix:
      // in a meeting note, and a dated line of the commitments ledger in a person note ("2026-12-02 **Owner:** task").
      const prefix = kind === "meeting" ? /^\*\*[^*]{1,30}:\*\*\s*/ : kind === "person" ? /^\d{4}-\d{2}-\d{2}\s+\*\*[^*]{1,30}:\*\*\s*/ : null;
      const ownerless = prefix ? flatten(text.replace(prefix, "")) : flat;
      if (keepLine(text) && keepLine(ownerless) && tasks.length < MAX_TASKS) {
        if (flat) tasks.push(cut(flat, ITEM_CHARS));
        for (const m of text.matchAll(/\[\[([^\]|#]+)/g)) links.add(baseName(m[1] ?? ""));
      }
      continue;
    }
    if (ANY_TASK.test(line)) continue;
    const quoted = line.replace(/^\s*(?:>\s*)+/, "");
    if (BULLET.test(quoted) && DATED.test(quoted.replace(BULLET, ""))) {
      const item = datedItem(quoted.replace(BULLET, ""), false, exclude, links);
      if (item) items.push(item);
    }
    const flat = flatten(quoted);
    if (!keepLine(quoted) || !keepLine(flat) || !flat) continue;
    for (const m of quoted.matchAll(/\[\[([^\]|#]+)/g)) links.add(baseName(m[1] ?? ""));
    if (BULLET.test(quoted)) {
      close();
      const text = flatten(quoted.replace(BULLET, ""));
      if (text) {
        bullets.push({ section, text });
        current.push(text);
      }
      close();
      continue;
    }
    current.push(flat);
  }
  close();
  return { paragraphs, bullets, tasks, links: [...links].filter(Boolean), items };
}

function baseName(target: string): string {
  const name = target.trim().split("/").pop() ?? "";
  return name.replace(/\.md$/i, "");
}

/** Local time of a "YYYY-MM-DD[ HH-mm]" stamp, or of a frontmatter date (date-only is local midnight). */
function parseDate(value: string | undefined): number | null {
  if (!value) return null;
  const stamp = STAMP.exec(value.trim());
  if (stamp && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return new Date(Number(stamp[1]), Number(stamp[2]) - 1, Number(stamp[3])).getTime();
  }
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function stampDate(title: string): number | null {
  const m = STAMP.exec(title);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0)).getTime();
}

function under(dir: string, entries: string[]): boolean {
  return dir !== "" && excluded(dir, entries);
}

/**
 * Turns one Markdown file into the extracts recall may use. Pure.
 * Null for a draft (status: recording); a BlockedNote for recall: false.
 */
/** Sections the nightly digest writes (notesection.ts): left out of recall, so a task or a line is never counted twice. */
const DERIVED_SECTIONS = /<!-- (timeline|digest):start -->[\s\S]*?<!-- \1:end -->/g;

export function parseNote(
  path: string,
  text: string,
  mtimeMs: number,
  config: Pick<VaultConfig, "people" | "meetings"> & { exclude?: string[] },
): VaultNote | BlockedNote | null {
  return parseNoteFull(path, text, mtimeMs, config).note;
}

/**
 * parseNote, and the prose of a daily note apart from it (`diary`, empty for any other note). Diary lines are for
 * the lens only (the person graph's lines): they are never part of a VaultNote, the recall index or <vault_notes>.
 */
export function parseNoteFull(
  path: string,
  text: string,
  mtimeMs: number,
  config: Pick<VaultConfig, "people" | "meetings"> & { exclude?: string[] },
): { note: VaultNote | BlockedNote | null; diary: string[] } {
  const exclude = config.exclude ?? [];
  const found = new Set<string>();
  // The timeline and the digest repeat what meeting notes already say: recall reads the source, not the copy.
  // An importer block is read as dated items, apart from the note's own text.
  const intake = intakeBlocks(text.replace(DERIVED_SECTIONS, ""), exclude, found);
  const { meta, body, front } = parseFrontmatter(intake.text);
  const slash = path.lastIndexOf("/");
  const dir = slash >= 0 ? path.slice(0, slash) : "";
  const title = path.slice(slash + 1).replace(/\.md$/i, "");
  const tags = [...(meta.tags ?? []), ...(meta.tag ?? [])].map((t) => t.toLowerCase());
  const type = (meta.type?.[0] ?? "").toLowerCase();
  const meetingsDir = norm(config.meetings);
  let kind: NoteKind;
  if (tags.includes("meeting") || (meetingsDir !== "" && (norm(dir) === meetingsDir || norm(dir).startsWith(meetingsDir + "/")))) {
    kind = "meeting";
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(title)) {
    kind = "daily";
  } else if (under(dir, config.people) || tags.includes("person") || tags.includes("people") || type === "person") {
    kind = "person";
  } else {
    kind = "note";
  }
  const aliases = [...(meta.aliases ?? []), ...(meta.alias ?? [])].map(copy);
  if (recallOff(front)) {
    const names = [title, ...aliases];
    const first = title.split(/\s+/)[0];
    if (kind === "person" && first && first !== title) names.push(first);
    return { note: { blocked: true, path: copy(path), kind, names: names.map(copy) }, diary: [] };
  }
  if ((meta.status?.[0] ?? "").toLowerCase() === "recording") return { note: null, diary: [] };

  const parsed = readBody(kind === "meeting" ? digestBody(body) : body, kind, exclude, found);
  const items = kind === "daily" ? [] : newestItems([...intake.items, ...parsed.items]);
  let lead = "";
  let paras: string[] = [];
  let decisions: string[] = [];
  let stub = false;
  if (kind === "meeting") {
    lead = cut(parsed.paragraphs.filter((p) => /^summary$/i.test(p.section)).map((p) => p.text).join(" "), LEAD_CHARS);
    decisions = parsed.bullets
      .filter((b) => /^decision/i.test(b.section))
      .slice(0, MAX_DECISIONS)
      .map((b) => cut(b.text, ITEM_CHARS));
  } else if (kind !== "daily") {
    const facts = DISPLAY_KEYS.flatMap((key) => meta[key] ?? []).map(flatten).filter((v) => v && keepLine(v));
    const prose = parsed.paragraphs.map((p) => p.text);
    const head = facts.length > 0 ? facts.join(", ") + ". " : "";
    // Hand-written text wins; without any, the newest importer line that says who the person is.
    const who = items.find((item) => item.intake && item.who)?.who ?? "";
    // A person note that holds only an importer's lines: recall may merge it into a richer note of the same person.
    stub = kind === "person" && prose.length === 0 && facts.length === 0 && parsed.tasks.length === 0 && items.some((item) => item.intake);
    lead = cut((head + (prose[0] ?? (head ? "" : who))).trim(), LEAD_CHARS);
    paras = prose.slice(1, 1 + MAX_PARAS).map((p) => cut(p, PARA_CHARS));
    // The importer's lines fill what room is left, newest first.
    for (const item of items) {
      if (paras.length >= MAX_PARAS) break;
      if (!item.intake) continue;
      const line = itemLine(item);
      if (line) paras.push(cut(line, PARA_CHARS));
    }
  }
  // A daily note is a diary: recall keeps only its open tasks and its links, never its prose. The prose goes apart,
  // to the lens only.
  const prose = parsed.paragraphs.map((p) => p.text);
  const lines = capLines([...(kind === "daily" ? [] : prose), ...parsed.tasks.map((t) => "Open: " + t)]);
  const diary = kind === "daily" ? capLines(prose) : [];
  let date: number | null = null;
  if (kind === "meeting" || kind === "daily") {
    date = stampDate(title) ?? parseDate(meta.date?.[0]) ?? parseDate(meta.started?.[0]);
  }
  const people = (meta.people ?? []).map(copy);
  const links = kind === "meeting" ? parsed.links : [...new Set([...parsed.links, ...people])].filter(Boolean);
  const note: VaultNote = {
    path: copy(path),
    title: copy(title),
    kind,
    date,
    mtimeMs,
    aliases,
    people,
    topics: (meta.topics ?? []).map(copy),
    links: links.map(copy),
    lead,
    paras,
    decisions,
    tasks: parsed.tasks,
    lines,
    items,
  };
  if (stub) note.stub = true;
  return { note, diary };
}

/** At most MAX_LINES lines of at most LINE_CHARS, LINES_CHARS in all. */
function capLines(texts: string[]): string[] {
  const lines: string[] = [];
  let chars = 0;
  for (const text of texts) {
    const line = cut(text, LINE_CHARS);
    if (lines.length >= MAX_LINES || chars + line.length > LINES_CHARS) break;
    lines.push(line);
    chars += line.length;
  }
  return lines;
}

const ISO = (ms: number) => {
  const d = new Date(ms);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
};

/** An item as one plain line: "2026-08-03 · Area · Who: … · Asked: … · Did: … · text". "" when it says nothing. */
export function itemLine(item: NoteItem): string {
  const parts = [
    item.who && "Who: " + item.who,
    item.asked && "Asked: " + item.asked,
    item.did && "Did: " + item.did,
    item.text,
  ].filter(Boolean);
  if (parts.length === 0) return "";
  return [...(item.date === null ? [] : [ISO(item.date)]), ...(item.area ? [item.area] : []), ...parts].join(" · ");
}

export const isBlocked = (note: VaultNote | BlockedNote): note is BlockedNote => "blocked" in note;
