import { z } from "zod";
import { log } from "../../server/log";
import { buildIndex, type RecallIndex } from "../../server/recall";
import {
  HEAD_BYTES,
  RESCAN_MS,
  SKIP_NAME,
  excluded,
  isBlocked,
  parseNoteFull,
  vaultConfig,
  type BlockedNote,
  type VaultConfig,
  type VaultNote,
} from "../../server/vaultparse";
import { HttpError } from "../../server/open/http";
import { indexedDbKeyValue, memoryKeyValue, type KeyValue } from "./mapstore";
import type { SettingsOf } from "./settings";
import type { VaultFile, VaultStore } from "./vaultstore";

/**
 * The notes of the user's vault, read through a `VaultStore` and turned into what recall needs: the same parser
 * (`parseNote`), the same blocking and exclusion rules and the same index as the Mac server's `Vault`.
 * A rescan reads only the files whose version (blob sha) changed; parsed notes are kept in IndexedDB between visits.
 *
 * The same scan reads an Obsidian vault through the mailbox index (mailboxstore.ts): there `read` needs no call.
 *
 * The scan is capped, so a large repository cannot use up the user's GitHub quota or the phone's memory:
 *  - `MAX_NOTES`: at most this many files are indexed. Notes come first, then daily notes newest first
 *    (`scanOrder`), so a big journal never pushes people and projects out. Later ones are left out.
 *  - `MAX_READS`: at most this many files are fetched per scan. The rest wait for the next scan (a minute later),
 *    and until then are not in the index. A note that is already indexed keeps its old text meanwhile.
 *  - `MAX_BYTES`: the same limit counted in bytes (the sizes the listing gives).
 *  - `MAX_FILE_BYTES`: a file larger than this is skipped (GitHub's contents call stops at 1 MB).
 *  - `CONCURRENCY`: fetches in flight at once.
 */
export const MAX_NOTES = 1500;

/** A daily note's file name: it starts with the date. */
const DAILY_NAME = /^(\d{4}-\d{2}-\d{2})/;

/** The scan's order under the cap: other notes by path, then daily notes, newest first. */
export function scanOrder(a: { path: string }, b: { path: string }): number {
  const da = DAILY_NAME.exec(a.path.split("/").pop() ?? "")?.[1];
  const db = DAILY_NAME.exec(b.path.split("/").pop() ?? "")?.[1];
  if (!da !== !db) return da ? 1 : -1;
  if (da && db && da !== db) return da < db ? 1 : -1;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}
export const MAX_READS = 300;
export const MAX_BYTES = 12 * 1024 * 1024;
export const MAX_FILE_BYTES = 1024 * 1024;
export const CONCURRENCY = 6;
/** Bumped when parseNote makes other extracts, so notes cached by an older build are parsed again. */
export const PARSE_VERSION = 3;

export type ScanInfo = {
  /** Files in the listing that recall may use (after the caps on count). */
  files: number;
  /** Fetched from the repository in this scan. */
  fetched: number;
  /** Taken from the cache on this device. */
  cached: number;
  removed: number;
  skipped: number;
  /** Left for the next scan because of MAX_READS or MAX_BYTES. */
  deferred: number;
  /** More files than MAX_NOTES: the later ones are not indexed. */
  capped: boolean;
  /** The place is too big to list in full (GitHub cut the listing short). */
  incomplete: boolean;
};

// ---- Cache --------------------------------------------------------------------------

const Kind = z.enum(["person", "meeting", "daily", "note"]);
const NoteSchema = z.object({
  path: z.string(),
  title: z.string(),
  kind: Kind,
  date: z.number().nullable(),
  mtimeMs: z.number(),
  aliases: z.array(z.string()),
  people: z.array(z.string()),
  topics: z.array(z.string()),
  links: z.array(z.string()),
  lead: z.string(),
  paras: z.array(z.string()),
  decisions: z.array(z.string()),
  tasks: z.array(z.string()),
  lines: z.array(z.string()).optional(),
  items: z
    .array(
      z.object({
        date: z.number().nullable(),
        area: z.string(),
        who: z.string(),
        asked: z.string(),
        did: z.string(),
        text: z.string(),
        source: z.object({ path: z.string(), label: z.string() }).nullable(),
        intake: z.boolean(),
      }),
    )
    .optional(),
  stub: z.literal(true).optional(),
});
const BlockedSchema = z.object({ blocked: z.literal(true), path: z.string(), kind: Kind, names: z.array(z.string()) });
const CachedSchema = z.object({ version: z.string(), sig: z.string(), note: z.union([NoteSchema, BlockedSchema]).nullable(), diary: z.array(z.string()).optional() });

type Parsed = VaultNote | BlockedNote | null;
type Cached = z.infer<typeof CachedSchema>;

/** Parsed notes by file, so a rescan on a new visit reads only the files that changed. */
export type NoteCache = {
  get(key: string): Promise<Cached | null>;
  set(key: string, value: Cached): Promise<void>;
};

export function noteCacheOver(kv: KeyValue): NoteCache {
  return {
    async get(key) {
      const parsed = CachedSchema.safeParse(await kv.get(key));
      return parsed.success ? parsed.data : null;
    },
    async set(key, value) {
      try {
        await kv.put(key, value);
      } catch (error) {
        log.warn("note cache not written", { error: String(error) });
      }
    },
  };
}

export const memoryNoteCache = (): NoteCache => noteCacheOver(memoryKeyValue());
/** IndexedDB; in memory only (with a warning) when the browser does not allow it. */
export const browserNoteCache = (): NoteCache => noteCacheOver(indexedDbKeyValue("g2hud-vault", "notes", "note cache"));

/** "People, Projects/Work" as the folders it names: trimmed, no slashes at the ends, "." and "/" for the whole repository. */
export function splitFolders(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(",").map((f) => f.trim()).filter(Boolean)) {
    const folder = raw === "." ? "" : raw.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!out.includes(folder)) out.push(folder);
  }
  return out;
}

// ---- Settings → recall configuration ---------------------------------------------------

/** The recall settings of the user's choices, by the server's own rules (`vaultConfig`). Null: recall is off. */
export function recallConfigFor(settings: SettingsOf<"answers">): VaultConfig | null {
  const vault = settings.vault;
  if (vault?.kind === "obsidian") {
    // The plugin shares only the folders the user picked there: by default recall uses all of them (".").
    return vaultConfig({
      RECALL_FOLDERS: vault.recallFolders.length > 0 ? vault.recallFolders.join(",") : ".",
      OBSIDIAN_VAULT: "obsidian",
      HUD_USER_NAME: settings.userName,
      MEETINGS_FOLDER: vault.meetingsFolder || "Meetings",
    });
  }
  if (vault?.kind !== "github" || vault.recallFolders.length === 0) return null;
  return vaultConfig({
    RECALL_FOLDERS: vault.recallFolders.join(","),
    OBSIDIAN_VAULT: vault.repo,
    HUD_USER_NAME: settings.userName,
    MEETINGS_FOLDER: vault.meetingsFolder || "Meetings",
  });
}

// ---- The scan ------------------------------------------------------------------------

/** `diary`: a daily note's prose, for the lens only (never in `notes` or the index). */
type Entry = { version: string; note: Parsed; diary?: string[] };
export type RemoteVaultOptions = {
  /** Keeps the notes of one repository apart from another's in a shared cache. */
  scope: string;
  maxNotes?: number;
  maxReads?: number;
  maxBytes?: number;
  now?: () => number;
  /** A scan failed for a reason the user can fix (token, repository). The last index stays in use. */
  onProblem?: (error: unknown) => void;
};

/** The vault as recall sees it, read through a store. Same shape as the server's `Vault`. */
export class RemoteVault {
  private files = new Map<string, Entry>();
  private current: RecallIndex | null = null;
  private diaryMap: Map<string, string[]> | null = null;
  private lastInfo: ScanInfo | null = null;
  private scanning: Promise<boolean> | null = null;
  private lastScanAt = Number.NEGATIVE_INFINITY;
  private rerun = false;
  private readonly sig: string;

  constructor(
    readonly config: VaultConfig,
    private store: VaultStore,
    private cache: NoteCache,
    private options: RemoteVaultOptions,
  ) {
    // The parser's version and every setting it reads: a cached note made by another parser or settings is read again.
    this.sig = JSON.stringify([PARSE_VERSION, config.people, config.meetings, config.exclude]);
  }

  get index(): RecallIndex | null {
    return this.current;
  }

  get info(): ScanInfo | null {
    return this.lastInfo;
  }

  /** The notes of the last scan, in path order. */
  get notes(): VaultNote[] {
    const out: VaultNote[] = [];
    for (const entry of this.files.values()) if (entry.note && !isBlocked(entry.note)) out.push(entry.note);
    return out;
  }

  /** The prose of the daily notes of the last scan, by path: for the lens's person graph only, never for Claude. */
  get diary(): ReadonlyMap<string, string[]> {
    if (!this.diaryMap) {
      this.diaryMap = new Map();
      for (const [path, entry] of this.files) if (entry.diary && entry.diary.length > 0 && entry.note && !isBlocked(entry.note)) this.diaryMap.set(path, entry.diary);
    }
    return this.diaryMap;
  }

  get blocked(): BlockedNote[] {
    const out: BlockedNote[] = [];
    for (const entry of this.files.values()) if (entry.note && isBlocked(entry.note)) out.push(entry.note);
    return out;
  }

  /** True when the index changed. Never throws. A forced call during a scan returns false; the scan runs again after it. */
  refresh(force = false): Promise<boolean> {
    if (this.scanning) {
      if (force) this.rerun = true;
      return Promise.resolve(false);
    }
    if (!force && (this.options.now ?? Date.now)() - this.lastScanAt < RESCAN_MS) return Promise.resolve(false);
    this.scanning = this.scanLoop();
    return this.scanning;
  }

  private async scanLoop(): Promise<boolean> {
    let changed = false;
    try {
      do {
        this.rerun = false;
        if (await this.scan()) changed = true;
        this.lastScanAt = (this.options.now ?? Date.now)();
      } while (this.rerun);
    } catch (error) {
      log.warn("vault scan failed; the last index stays in use", { error: String(error) });
      this.lastScanAt = (this.options.now ?? Date.now)();
      this.options.onProblem?.(error);
    } finally {
      this.scanning = null;
    }
    return changed;
  }

  private key(path: string): string {
    return `${this.options.scope}:${path}`;
  }

  private async scan(): Promise<boolean> {
    const maxNotes = this.options.maxNotes ?? MAX_NOTES;
    const maxReads = this.options.maxReads ?? MAX_READS;
    const maxBytes = this.options.maxBytes ?? MAX_BYTES;
    const listed = await this.store.list(this.config.folders);
    // The same filters as the server's folder walk: no hidden folders or files, no sync conflicts, no drawings.
    const usable = listed
      .filter((f) => !f.path.split("/").some((part) => part.startsWith(".")) && !excluded(f.path, this.config.exclude))
      .filter((f) => {
        const name = f.path.split("/").pop() ?? f.path;
        return !name.toLowerCase().endsWith(".excalidraw.md") && !SKIP_NAME.test(name);
      })
      .sort(scanOrder);
    const capped = usable.length > maxNotes;
    if (capped) log.warn("vault recall note cap reached; later notes are not indexed", { max: maxNotes });
    const wanted = usable.slice(0, maxNotes);

    const next = new Map<string, Entry>();
    const counts = { fetched: 0, cached: 0, skipped: 0, deferred: 0 };
    const toRead: VaultFile[] = [];
    let bytes = 0;
    for (const file of wanted) {
      const prev = this.files.get(file.path);
      if (prev?.version === file.version) {
        next.set(file.path, prev);
        continue;
      }
      if (file.size > MAX_FILE_BYTES) {
        counts.skipped++;
        next.set(file.path, { version: file.version, note: null });
        continue;
      }
      const hit = await this.cache.get(this.key(file.path));
      if (hit && hit.version === file.version && hit.sig === this.sig) {
        counts.cached++;
        next.set(file.path, { version: file.version, note: hit.note, ...(hit.diary ? { diary: hit.diary } : {}) });
        continue;
      }
      if (toRead.length >= maxReads || bytes + file.size > maxBytes) {
        // Waits for the next scan. A note indexed before keeps its old text until then.
        counts.deferred++;
        if (prev) next.set(file.path, prev);
        continue;
      }
      bytes += file.size;
      toRead.push(file);
    }

    let at = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const file = toRead[at++];
        if (!file) return;
        let text: string;
        try {
          text = await this.store.read(file.path, HEAD_BYTES);
        } catch (error) {
          // A refusal or a used-up quota ends the scan; one unreadable file is skipped and tried again next time.
          if (error instanceof HttpError && (error.status === 401 || error.status === 403 || error.status === 429)) throw error;
          counts.skipped++;
          log.debug("vault note skipped", { path: file.path, error: String(error) });
          const prev = this.files.get(file.path);
          if (prev) next.set(file.path, prev);
          continue;
        }
        counts.fetched++;
        // A binary file is no note.
        const { note, diary } = text.includes("\0") ? { note: null, diary: [] } : parseNoteFull(file.path, text, 0, this.config);
        next.set(file.path, { version: file.version, note, ...(diary.length > 0 ? { diary } : {}) });
        await this.cache.set(this.key(file.path), { version: file.version, sig: this.sig, note, ...(diary.length > 0 ? { diary } : {}) });
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, toRead.length) }, worker));

    // Keep the path order of the listing, so one repository gives one index.
    const ordered = new Map<string, Entry>();
    for (const file of wanted) {
      const entry = next.get(file.path);
      if (entry) ordered.set(file.path, entry);
    }
    let removed = 0;
    for (const path of this.files.keys()) if (!ordered.has(path)) removed++;
    const changed = counts.fetched > 0 || counts.cached > 0 || removed > 0 || this.current === null || [...ordered].some(([path, e]) => this.files.get(path)?.version !== e.version);
    this.files = ordered;
    if (changed) this.diaryMap = null;
    if (changed) this.current = buildIndex(this.notes, this.blocked, this.config.self);
    this.lastInfo = { files: ordered.size, ...counts, removed, capped, incomplete: this.store.incomplete?.() ?? false };
    if (changed) log.debug("vault indexed", { notes: this.current?.notes ?? 0, ...this.lastInfo });
    return changed;
  }
}
