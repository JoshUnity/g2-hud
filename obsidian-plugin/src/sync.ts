import type { Vault } from "obsidian";
import { MailboxError, deriveKeys, mailbox, newCode, MAILBOX_VERSION, MAX_INDEX_BYTES, type Mailbox, type MailboxHttp, type MailboxKeys } from "../../src/core/mailbox";
import { deliverInbox, type InboxLog } from "./inbox";
import { effectiveFolders } from "./paths";
import { IndexTooBig, biggestFolders, buildIndex, headSizes, planIndex } from "./vaultindex";

/** Upload after the last change in a shared folder, then this quiet time. */
export const DEBOUNCE_MS = 30_000;
/** A look at the shared folders even when no event came (a sync app may write without Obsidian seeing it at once). */
export const CHECK_MS = 10 * 60_000;
/**
 * A look at the inbox while Obsidian is open, besides on load, on Sync now and when Obsidian comes back to the
 * front. Every user shares the relay's request quota, so this stays slow.
 */
export const INBOX_MS = 5 * 60_000;
/** Coming back to Obsidian looks at the inbox at most this often. */
export const FOCUS_GAP_MS = 60_000;
/** Longest wait for one relay call. */
export const TIMEOUT_MS = 60_000;

export type Status = {
  /** Last index upload that the relay took. */
  uploadAt: number | null;
  notes: number;
  /** Size of the sealed index. */
  bytes: number;
  /** Last look at the shared folders (an upload, or a check that found nothing new). */
  checkAt: number | null;
  /** Last time a meeting note from the inbox was saved, and how many in all. */
  deliveryAt: number | null;
  delivered: number;
  /** The last problem of each kind, in plain words; null once that kind works again. */
  uploadError: string | null;
  inboxError: string | null;
};

export type PluginData = {
  /** The pairing code (canonical form). Made on first load. */
  code: string;
  /** Shared folders; null until the defaults are chosen (after the vault has loaded). [""] is the whole vault. */
  folders: string[] | null;
  meetingsFolder: string;
  /** The relay origin; "" uses the one built in. */
  relayUrl: string;
  /** Hash of the last uploaded index plan. */
  sig: string;
  status: Status;
};

export const emptyStatus = (): Status => ({ uploadAt: null, notes: 0, bytes: 0, checkAt: null, deliveryAt: null, delivered: 0, uploadError: null, inboxError: null });

/** Settings read from disk, with every field present. A new code when there is none. */
export function loadData(raw: unknown): PluginData {
  const data = (raw && typeof raw === "object" ? raw : {}) as Partial<PluginData>;
  const strings = (v: unknown): string[] | null => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : null);
  return {
    code: typeof data.code === "string" && data.code.length > 0 ? data.code : newCode(),
    folders: strings(data.folders),
    meetingsFolder: typeof data.meetingsFolder === "string" ? data.meetingsFolder : "Meetings",
    relayUrl: typeof data.relayUrl === "string" ? data.relayUrl : "",
    sig: typeof data.sig === "string" ? data.sig : "",
    status: { ...emptyStatus(), ...(data.status && typeof data.status === "object" ? data.status : {}) },
  };
}

// ---- Relay calls ------------------------------------------------------------------------

export class RelayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RelayError";
  }
}

/** The origin of the relay address, or a RelayError in plain words. https only, except a relay on this device. */
export function relayOrigin(input: string): string {
  const text = input.trim();
  if (!text) throw new RelayError("No relay address is set. Add one under Advanced.");
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new RelayError("The relay address is not a web address. It starts with https://.");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new RelayError("The relay address must start with https://.");
  return url.origin;
}

/** The request shape of Obsidian's `requestUrl` (passed in, so the tests need no Obsidian). */
export type RequestUrl = (request: { url: string; method: string; headers: Record<string, string>; body?: ArrayBuffer; contentType?: string; throw: boolean }) => Promise<{ status: number; arrayBuffer: ArrayBuffer }>;

/** `MailboxHttp` over Obsidian's `requestUrl`: no CORS on desktop or mobile, and a time limit it does not have itself. */
export function requestHttp(request: RequestUrl, timeoutMs = TIMEOUT_MS): MailboxHttp {
  return async ({ method, url, headers, body }) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new RelayError("The relay did not answer in time.")), timeoutMs);
    });
    try {
      const contentType = headers["Content-Type"];
      const res = await Promise.race([
        request({
          url,
          method,
          headers,
          throw: false,
          ...(body ? { body: body.slice().buffer as ArrayBuffer } : {}),
          ...(contentType ? { contentType } : {}),
        }),
        timeout,
      ]);
      return { status: res.status, body: new Uint8Array(res.arrayBuffer ?? new ArrayBuffer(0)) };
    } catch (error) {
      if (error instanceof RelayError) throw error;
      throw new RelayError("No connection to the relay.");
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Null when this device has what sealing needs, else the reason in plain words. */
export function unsupported(): string | null {
  if (typeof CompressionStream === "undefined" || typeof DecompressionStream === "undefined" || !globalThis.crypto?.subtle) {
    return "This device cannot seal notes. Answers for G2 needs iOS or iPadOS 16.4 or later, or an up-to-date Android System WebView.";
  }
  return null;
}

/** An error in words for the status block. Never the raw stack. */
export function describe(error: unknown): string {
  if (error instanceof RelayError || error instanceof IndexTooBig) return error.message;
  // fetch and requestUrl fail with a TypeError (or their own error) when there is no network.
  if (error instanceof TypeError) return "No connection to the relay.";
  if (error instanceof MailboxError) {
    if (error.status === 403) return "This pairing code belongs to another vault. Make a new code.";
    if (error.status === 429) return "The relay is busy or the inbox is full. Trying again soon.";
    return error.message;
  }
  return `Something went wrong: ${error instanceof Error ? error.message : String(error)}`;
}

// ---- Debounce ---------------------------------------------------------------------------

/** Runs `fn` once, `ms` after the last `trigger`. */
export class Debouncer {
  private timer: ReturnType<typeof setTimeout> | null = null;
  constructor(
    private readonly ms: number,
    private readonly fn: () => void,
  ) {}
  trigger(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.fn();
    }, this.ms);
  }
  get pending(): boolean {
    return this.timer !== null;
  }
  cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}

// ---- The sync engine --------------------------------------------------------------------

export type SyncHost = {
  vault: Vault;
  data: PluginData;
  save(): Promise<void>;
  http: MailboxHttp;
  /** The relay built into this release ("" when none). */
  defaultRelay: string;
  now(): number;
  notice(message: string): void;
  /** The status changed: redraw what shows it. */
  changed(): void;
  log: InboxLog;
};

/** Uploads the index and empties the inbox, one call at a time. Every method resolves; problems land in the status. */
export class Syncer {
  private chain: Promise<unknown> = Promise.resolve();
  private keys: { code: string; keys: MailboxKeys } | null = null;
  /** Inbox notes this code cannot open: left alone until Obsidian restarts. */
  private readonly skip = new Set<string>();
  private busy = 0;

  constructor(private readonly host: SyncHost) {}

  get running(): boolean {
    return this.busy > 0;
  }

  /** The folders the index covers. */
  folders(): string[] {
    return effectiveFolders(this.host.data.folders ?? [], this.host.data.meetingsFolder);
  }

  private queue(task: () => Promise<void>): Promise<void> {
    this.busy++;
    this.host.changed();
    const next = this.chain.then(task).finally(() => {
      this.busy--;
      this.host.changed();
    });
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async box(): Promise<Mailbox> {
    const reason = unsupported();
    if (reason) throw new RelayError(reason);
    const origin = relayOrigin(this.host.data.relayUrl || this.host.defaultRelay);
    const code = this.host.data.code;
    if (this.keys?.code !== code) this.keys = { code, keys: await deriveKeys(code) };
    return mailbox(origin, this.keys.keys, this.host.http);
  }

  /** Sends the index when it changed (or always, with `force`). */
  upload(force = false): Promise<void> {
    return this.queue(async () => {
      const { data } = this.host;
      const status = data.status;
      try {
        const box = await this.box();
        const folders = this.folders();
        const now = this.host.now();
        const plan = await planIndex(this.host.vault, folders, `${relayOrigin(data.relayUrl || this.host.defaultRelay)}|${this.keys!.keys.room}`);
        // Nothing changed since the last upload the relay took: no relay call at all.
        if (!force && plan.sig === data.sig) {
          status.checkAt = now;
          await this.host.save();
          return;
        }
        const index = await buildIndex(this.host.vault, plan, folders, now);
        try {
          await box.putIndex(index);
        } catch (error) {
          if (error instanceof MailboxError && error.status === 413) {
            throw new IndexTooBig(`The shared folders are too big to send (the limit is ${MAX_INDEX_BYTES / 1024 / 1024} MB sealed). ${biggestFolders(headSizes(index))} Share fewer folders.`);
          }
          throw error;
        }
        data.sig = plan.sig;
        Object.assign(status, { uploadAt: now, checkAt: now, notes: index.notes.length, bytes: await sealedSize(index), uploadError: null });
      } catch (error) {
        status.uploadError = describe(error);
        this.host.log.warn("Answers for G2: upload failed", { error: String(error) });
      }
      await this.host.save();
    });
  }

  private inboxAt = Number.NEGATIVE_INFINITY;

  /** Looks at the inbox unless that happened less than `gapMs` ago (for focus and visibility events). */
  inboxIfDue(gapMs = FOCUS_GAP_MS): Promise<void> {
    return this.host.now() - this.inboxAt < gapMs ? Promise.resolve() : this.inbox();
  }

  /** Saves the notes waiting in the inbox into the vault. */
  inbox(): Promise<void> {
    this.inboxAt = this.host.now();
    return this.queue(async () => {
      const status = this.host.data.status;
      try {
        const box = await this.box();
        const result = await deliverInbox(box, this.host.vault, this.folders(), { log: this.host.log, skip: this.skip });
        for (const saved of result.saved) this.host.notice(`Answers saved a meeting: ${saved.title}`);
        if (result.saved.length > 0) {
          status.deliveryAt = this.host.now();
          status.delivered += result.saved.length;
        }
        status.inboxError = result.kept.length > 0 ? `${result.kept.length === 1 ? "A meeting note waits" : `${result.kept.length} meeting notes wait`} in the inbox. ${result.kept[0]!.reason}` : null;
      } catch (error) {
        status.inboxError = describe(error);
        this.host.log.warn("Answers for G2: inbox failed", { error: String(error) });
      }
      await this.host.save();
    });
  }

  /** Both, now. */
  async syncNow(): Promise<void> {
    await Promise.all([this.upload(true), this.inbox()]);
  }

  /**
   * Switches to a new pairing code. First (best effort) the old inbox is emptied into the vault and the old
   * mailbox gets an empty index, so a phone still paired with the old code stops seeing the notes.
   */
  replaceCode(code: string): Promise<void> {
    const swap = this.queue(async () => {
      try {
        const old = await this.box();
        // Meeting notes still waiting for the old code are saved first.
        const last = await deliverInbox(old, this.host.vault, this.folders(), { log: this.host.log, skip: this.skip });
        for (const saved of last.saved) this.host.notice(`Answers saved a meeting: ${saved.title}`);
        await old.putIndex({ v: MAILBOX_VERSION, at: this.host.now(), vault: this.host.vault.getName().slice(0, 200), folders: [], notes: [] });
      } catch (error) {
        this.host.log.warn("Answers for G2: could not clear the old mailbox", { error: String(error) });
      }
      const { data } = this.host;
      data.code = code;
      data.sig = "";
      data.status = { ...emptyStatus(), delivered: data.status.delivered, deliveryAt: data.status.deliveryAt };
      this.skip.clear();
      await this.host.save();
    });
    return swap.then(() => this.upload(true));
  }
}

/** The size the relay stores, measured the same way (gzip, then 29 bytes of header and tag). */
async function sealedSize(index: unknown): Promise<number> {
  const out = new Blob([new TextEncoder().encode(JSON.stringify(index))]).stream().pipeThrough(new CompressionStream("gzip"));
  return (await new Response(out).arrayBuffer()).byteLength + 29;
}
