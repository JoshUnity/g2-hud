import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { log } from "./log";
import { buildIndex, type RecallIndex } from "./recall";
import {
  HEAD_BYTES,
  MAX_INDEX_NOTES,
  RESCAN_MS,
  SCAN_WARN_MS,
  SKIP_NAME,
  excluded,
  isBlocked,
  norm,
  parseNoteFull,
  type BlockedNote,
  type ScanStats,
  type VaultConfig,
  type VaultNote,
} from "./vaultparse";

// The parser and the types live in vaultparse.ts (no Node); everything stays importable from here.
export * from "./vaultparse";

/** `diary`: a daily note's prose, for the lens only (never in `notes` or the index). */
type Entry = { mtimeMs: number; size: number; note: VaultNote | BlockedNote | null; diary?: string[] };
type VaultOptions = { maxNotes?: number; onFile?: (relPath: string) => void | Promise<void> };

/**
 * The vault as recall sees it: the listed folders, read on the Mac, with an index rebuilt after each change.
 * No timer and no watcher: the server calls refresh() at quiet moments.
 */
export class Vault {
  private files = new Map<string, Entry>();
  private current: RecallIndex | null = null;
  private diaryMap: Map<string, string[]> | null = null;
  private lastStats: ScanStats | null = null;
  private scanning: Promise<boolean> | null = null;
  private scanStartedAt = 0;
  private lastScanAt = Number.NEGATIVE_INFINITY;
  private rerun = false;
  private warnedSlow = false;
  private rootDown = false;
  private warned = new Set<string>();
  private buffer: Buffer | null = null;

  constructor(
    readonly config: VaultConfig,
    private options: VaultOptions = {},
  ) {}

  get index(): RecallIndex | null {
    return this.current;
  }

  get stats(): ScanStats | null {
    return this.lastStats;
  }

  /** The notes of the last scan, in folder order. */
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

  /** True when the index changed. Never throws. A forced call during a scan returns false; the running scan's promise resolves after its rerun. */
  refresh(force = false): Promise<boolean> {
    if (this.scanning) {
      if (force) this.rerun = true;
      if (!this.warnedSlow && Date.now() - this.scanStartedAt > SCAN_WARN_MS) {
        this.warnedSlow = true;
        log.warn("vault scan still running; the last index stays in use", { seconds: Math.round((Date.now() - this.scanStartedAt) / 1000) });
      }
      return Promise.resolve(false);
    }
    if (!force && Date.now() - this.lastScanAt < RESCAN_MS) return Promise.resolve(false);
    this.scanning = this.scanLoop();
    return this.scanning;
  }

  private async scanLoop(): Promise<boolean> {
    let changed = false;
    try {
      do {
        this.rerun = false;
        this.warnedSlow = false;
        this.scanStartedAt = Date.now();
        if (await this.scan()) changed = true;
        this.lastScanAt = Date.now();
      } while (this.rerun);
    } catch (error) {
      log.warn("vault scan failed; the last index stays in use", { error: String(error) });
    } finally {
      this.scanning = null;
    }
    return changed;
  }

  private warnOnce(key: string, message: string, fields: Record<string, unknown>): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    log.warn(message, fields);
  }

  /** Finds a configured folder below the root by its on-disk names. Refuses symlinks and files. */
  private async resolveFolder(root: string, folder: string): Promise<string | null> {
    let rel = "";
    for (const part of folder.split("/")) {
      const dir = rel ? join(root, rel) : root;
      let found: string | null = null;
      try {
        const entries = await readdir(dir, { withFileTypes: true });
        const match = entries.find((e) => norm(e.name) === norm(part));
        if (match) {
          if (!match.isDirectory()) {
            this.warnOnce("folder:" + folder, "recall folder skipped: not a folder or a symlink", { folder });
            return null;
          }
          found = match.name;
        }
      } catch {
        found = null;
      }
      if (!found) {
        this.warnOnce("folder:" + folder, "recall folder skipped: not found", { folder });
        return null;
      }
      rel = rel ? rel + "/" + found : found;
    }
    // Last check on the full path, in case it changed between the listing and now.
    try {
      const st = await lstat(join(root, rel));
      if (st.isSymbolicLink() || !st.isDirectory()) {
        this.warnOnce("folder:" + folder, "recall folder skipped: not a folder or a symlink", { folder });
        return null;
      }
    } catch {
      return null;
    }
    this.warned.delete("folder:" + folder);
    return rel;
  }

  private async scan(): Promise<boolean> {
    const started = performance.now();
    let root: string;
    try {
      root = await realpath(this.config.root);
      await readdir(root);
    } catch (error) {
      if (!this.rootDown) log.warn("vault not reachable; recall keeps its last index", { error: (error as NodeJS.ErrnoException).code ?? String(error) });
      this.rootDown = true;
      return false;
    }
    if (this.rootDown) log.info("vault reachable again");
    this.rootDown = false;

    const max = this.options.maxNotes ?? MAX_INDEX_NOTES;
    const seen = new Set<string>();
    const counts = { read: 0, skipped: 0, evicted: 0 };
    let capped = false;

    const readFileAt = async (abs: string, rel: string): Promise<void> => {
      let st;
      try {
        st = await lstat(abs);
      } catch {
        counts.skipped++;
        return;
      }
      if (!st.isFile()) {
        counts.skipped++;
        return;
      }
      seen.add(rel);
      const prev = this.files.get(rel);
      if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) return;
      if (st.size > 0 && st.blocks === 0) {
        // iCloud placeholder, not downloaded: never forces a download.
        counts.evicted++;
        if (!prev) seen.delete(rel);
        return;
      }
      counts.read++;
      try {
        const handle = await open(abs, constants.O_RDONLY | constants.O_NOFOLLOW);
        let head: { text: string; mtimeMs: number; size: number } | null;
        try {
          const fst = await handle.stat();
          const buffer = (this.buffer ??= Buffer.alloc(HEAD_BYTES));
          const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
          const bytes = buffer.subarray(0, bytesRead);
          if (bytes.includes(0)) {
            head = null;
          } else {
            let text = bytes.toString("utf8");
            if (bytesRead === HEAD_BYTES && fst.size > HEAD_BYTES) text = text.replace(/�+$/, "");
            // A short read means the file changed while it was read: use it, but read it again next time.
            const size = bytesRead === Math.min(fst.size, HEAD_BYTES) ? fst.size : -1;
            head = { text, mtimeMs: fst.mtimeMs, size };
          }
          if (!head) {
            counts.skipped++;
            this.files.set(rel, { mtimeMs: fst.mtimeMs, size: fst.size, note: null });
          }
        } finally {
          await handle.close();
        }
        if (head) {
          const { note, diary } = parseNoteFull(rel, head.text, head.mtimeMs, this.config);
          this.files.set(rel, { mtimeMs: head.mtimeMs, size: head.size, note, ...(diary.length > 0 ? { diary } : {}) });
        }
      } catch (error) {
        counts.skipped++;
        this.files.set(rel, { mtimeMs: st.mtimeMs, size: st.size, note: null });
        log.debug("vault note skipped", { path: rel, error: (error as NodeJS.ErrnoException).code ?? String(error) });
      }
      await this.options.onFile?.(rel);
    };

    const walk = async (abs: string, rel: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(abs, { withFileTypes: true });
      } catch (error) {
        log.debug("vault folder skipped", { path: rel, error: (error as NodeJS.ErrnoException).code ?? String(error) });
        return;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) {
        if (capped) return;
        if (entry.name.startsWith(".")) continue;
        const childRel = rel ? rel + "/" + entry.name : entry.name;
        if (excluded(childRel, this.config.exclude)) continue;
        if (entry.isDirectory()) {
          await walk(join(abs, entry.name), childRel);
        } else if (entry.isFile()) {
          const lower = entry.name.toLowerCase();
          if (!lower.endsWith(".md") || lower.endsWith(".excalidraw.md") || SKIP_NAME.test(entry.name)) continue;
          if (seen.has(childRel)) continue;
          if (seen.size >= max) {
            capped = true;
            this.warnOnce("cap", "vault recall note cap reached; later folders are not indexed", { max });
            return;
          }
          await readFileAt(join(abs, entry.name), childRel);
        }
        // Anything else (a symlink, a socket) is never followed.
      }
    };

    for (const folder of this.config.folders) {
      if (capped) break;
      const rel = folder === "" ? "" : await this.resolveFolder(root, folder);
      if (rel === null) continue;
      await walk(rel ? join(root, rel) : root, rel);
    }

    let removed = 0;
    for (const path of [...this.files.keys()]) {
      if (!seen.has(path)) {
        this.files.delete(path);
        removed++;
      }
    }
    const changed = counts.read > 0 || removed > 0 || this.current === null;
    let buildMs = 0;
    if (changed) {
      this.diaryMap = null;
      const buildStart = performance.now();
      this.current = buildIndex(this.notes, this.blocked, this.config.self);
      buildMs = Math.round(performance.now() - buildStart);
    }
    this.lastStats = {
      files: seen.size,
      read: counts.read,
      removed,
      skipped: counts.skipped,
      evicted: counts.evicted,
      ms: Math.round(performance.now() - started),
      buildMs,
      capped,
    };
    if (changed) {
      log.info("vault indexed", {
        notes: this.current?.notes ?? 0,
        subjects: this.current?.subjects.size ?? 0,
        read: counts.read,
        removed,
        skipped: counts.skipped,
        evicted: counts.evicted,
        ms: this.lastStats.ms,
        buildMs,
      });
    }
    return changed;
  }
}
