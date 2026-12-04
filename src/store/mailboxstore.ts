import { log } from "../../server/log";
import { deriveKeys, fetchHttp, mailbox, MailboxError, MAILBOX_VERSION, type Mailbox, type MailboxHttp, type MailboxIndex } from "../core/mailbox";
import { MAILBOX_ORIGIN } from "../core/mailboxorigin";
import { describeError } from "./errors";
import { indexedDbKeyValue, memoryKeyValue, type KeyValue } from "./mapstore";
import type { VaultFile, VaultStore } from "./vaultstore";

/**
 * The user's Obsidian vault, through the vault mailbox (src/core/mailbox.ts). The Answers for G2 plugin in
 * Obsidian uploads an encrypted index: the head of every shared note. This store reads the vault from that index
 * and sends meeting notes to the mailbox's inbox, where the plugin picks them up and writes them into the vault.
 *
 *  - `list` downloads the index, at most once per `freshMs` (one scan), and keeps the same object while the plugin
 *    has not sent a newer one. The last good index is kept on the phone, so recall works when the phone is offline.
 *  - `read` answers from the index in memory: no call.
 *  - `write` posts the note to the inbox. The plugin never replaces a note: a clash gets a new name there, so a
 *    write does not depend on the listing being up to date (`resolvesClashes`).
 */

export const NO_INDEX_MESSAGE = "No notes yet. Open Obsidian so the plugin can send them, and check the code matches the plugin.";
export const WRONG_CODE_MESSAGE = "This code belongs to another vault. Copy the code again from the plugin.";

/** A downloaded index is used again for this long: one scan lists the vault and the meetings folder close together. */
export const FRESH_MS = 20_000;

export type MailboxIndexInfo = {
  /** The vault's name in Obsidian. */
  vault: string;
  /** When the plugin built the index, ms since 1970. */
  at: number;
  notes: number;
  folders: string[];
  /** True when the relay could not be reached and the copy kept on the phone is in use. */
  offline: boolean;
};

export type MailboxStore = VaultStore & {
  /** The plugin decides the final file name, so a stale listing cannot make a write fail or replace a note. */
  readonly resolvesClashes: true;
  /** Downloads the index now, for the Test button. Throws like `list`, with no offline copy. */
  check(): Promise<MailboxIndexInfo>;
  /** The index in use, or null before the first `list`. */
  indexInfo(): MailboxIndexInfo | null;
};

export type MailboxStoreOptions = {
  /** The relay. Default: the origin of this build. */
  origin?: string;
  /** Default: `fetch`. */
  http?: MailboxHttp;
  /** Keeps the last good index between visits. Default: IndexedDB. */
  cache?: KeyValue;
  now?: () => number;
  freshMs?: number;
};

/** The index is kept by room id, so a new code never shows the notes of another vault. */
const cacheKey = (room: string): string => `index:${room}`;

/** The first `maxBytes` of a text, without half a character at the end. */
function head(text: string, maxBytes: number): string {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= maxBytes) return text;
  return new TextDecoder().decode(bytes.subarray(0, maxBytes)).replace(/�+$/, "");
}

const fold = (path: string): string => path.normalize("NFC").toLowerCase();
const under = (path: string, folders: string[]): boolean => {
  const p = fold(path);
  return folders.some((f) => f === "" || p.startsWith(fold(f).replace(/\/+$/, "") + "/"));
};

/** The relay said who it is, or the data is not ours: the copy on the phone must not hide that. */
const isFinal = (error: unknown): boolean => error instanceof MailboxError && (error.status === undefined || error.status === 403 || error.status === 404 || error.status === 413);

const isIndex = (value: unknown): value is MailboxIndex =>
  typeof value === "object" && value !== null && (value as MailboxIndex).v === MAILBOX_VERSION && Array.isArray((value as MailboxIndex).notes);

export function mailboxStore(code: string, options: MailboxStoreOptions = {}): MailboxStore {
  const origin = options.origin ?? MAILBOX_ORIGIN;
  const http = options.http ?? fetchHttp();
  const cache = options.cache ?? indexedDbKeyValue("g2hud-mailbox", "index", "notes index cache");
  const now = options.now ?? Date.now;
  const freshMs = options.freshMs ?? FRESH_MS;

  let opened: Promise<{ box: Mailbox; room: string }> | null = null;
  let current: MailboxIndex | null = null;
  let offline = false;
  let fetchedAt = Number.NEGATIVE_INFINITY;
  let loading: Promise<MailboxIndex> | null = null;
  /** Notes sent in this visit: listed and readable until the index holds a note at that path. */
  const sent = new Map<string, { text: string; at: number }>();

  const open = (): Promise<{ box: Mailbox; room: string }> => {
    opened ??= deriveKeys(code).then((keys) => ({ box: mailbox(origin, keys, http), room: keys.room }));
    // A bad code fails the same way next time; nothing to retry.
    return opened;
  };

  async function download(): Promise<MailboxIndex> {
    const { box } = await open();
    const index = await box.getIndex();
    if (!index) throw new MailboxError(NO_INDEX_MESSAGE, 404);
    return index;
  }

  async function keep(index: MailboxIndex): Promise<void> {
    try {
      await cache.put(cacheKey((await open()).room), index);
    } catch (error) {
      log.warn("notes index not kept on the phone", { error: String(error) });
    }
  }

  async function kept(): Promise<MailboxIndex | null> {
    try {
      const value = await cache.get(cacheKey((await open()).room));
      return isIndex(value) ? value : null;
    } catch {
      return null;
    }
  }

  function load(): Promise<MailboxIndex> {
    if (loading) return loading;
    if (current && now() - fetchedAt < freshMs) return Promise.resolve(current);
    loading = (async () => {
      try {
        const fresh = await download();
        // The same index as before: keep the same object, so nothing downstream sees a change.
        if (!current || current.at !== fresh.at || current.notes.length !== fresh.notes.length) {
          current = fresh;
          void keep(fresh);
        }
        offline = false;
        fetchedAt = now();
        return current;
      } catch (error) {
        if (isFinal(error)) throw error;
        // No relay (no network, a timeout, a relay error): the copy on the phone keeps recall going.
        const old = current ?? (await kept());
        if (!old) throw error;
        log.warn("notes mailbox not reached; using the index kept on the phone", { error: String(error) });
        current = old;
        offline = true;
        fetchedAt = now();
        return old;
      }
    })().finally(() => {
      loading = null;
    });
    return loading;
  }

  const info = (index: MailboxIndex, isOffline: boolean): MailboxIndexInfo => ({ vault: index.vault, at: index.at, notes: index.notes.length, folders: index.folders, offline: isOffline });

  return {
    resolvesClashes: true,

    async list(folders) {
      const index = await load();
      const files: VaultFile[] = [];
      const seen = new Set<string>();
      for (const note of index.notes) {
        if (!/\.md$/i.test(note.path) || !under(note.path, folders) || seen.has(note.path)) continue;
        seen.add(note.path);
        files.push({ path: note.path, version: note.version, size: note.size });
      }
      for (const [path, note] of sent) {
        if (seen.has(path)) {
          sent.delete(path);
          continue;
        }
        if (under(path, folders)) files.push({ path, version: `sent:${note.at}`, size: new TextEncoder().encode(note.text).length });
      }
      return files;
    },

    async read(path, maxBytes) {
      const index = current ?? (await load());
      const note = index.notes.find((n) => n.path === path);
      if (note) return head(note.head, maxBytes);
      const mine = sent.get(path);
      if (mine) return head(mine.text, maxBytes);
      throw new Error(`No note at ${path} in the shared folders.`);
    },

    async write(path, text) {
      const { box } = await open();
      const at = now();
      await box.postNote({ v: MAILBOX_VERSION, at, path, text });
      sent.set(path, { text, at });
    },

    async check() {
      const index = await download();
      current = index;
      offline = false;
      fetchedAt = now();
      void keep(index);
      return info(index, false);
    },

    indexInfo: () => (current ? info(current, offline) : null),
  };
}

/** A memory-only store for tests and a page without IndexedDB. */
export const memoryIndexCache = (): KeyValue => memoryKeyValue();

/** "just now", "3 min ago", "2 h ago", "4 days ago". */
export function describeAge(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

/** True when the mailbox said the code is wrong or the plugin has sent nothing: it stays so until the user acts. */
export function isLastingMailbox(error: unknown): boolean {
  return error instanceof MailboxError && (error.status === 403 || error.status === 404 || (error.status === undefined && /does not open/.test(error.message)));
}

/** A failed call to the mailbox in plain words, for the lens and the Test button. */
export function describeMailboxError(error: unknown): string {
  if (error instanceof MailboxError) {
    if (error.status === 404) return NO_INDEX_MESSAGE;
    if (error.status === 403 || (error.status === undefined && /does not open/.test(error.message))) return WRONG_CODE_MESSAGE;
    if (error.status === 429) return "Too many notes mailbox requests. Waiting.";
    if (error.status === 413) return error.message;
    if (error.status !== undefined) return `The notes mailbox had an error (HTTP ${error.status}).`;
    return error.message;
  }
  if (error instanceof Error && error.message === "Not a valid pairing code.") return "This is not a pairing code. Copy it again from the plugin.";
  return describeError(error, "The notes mailbox");
}
