import type { Vault } from "obsidian";
import { MailboxError, deriveKeys, mailbox, newCode, MAX_INDEX_BYTES, type Mailbox, type MailboxHttp, type MailboxKeys } from "../../src/core/mailbox";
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
  /** Set while the mailbox of an old pairing code could not be deleted yet. */
  clearError: string | null;
};

/** The mailbox of an old pairing code, still to be deleted on the relay it was on. */
export type PendingClear = { code: string; relayUrl: string };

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
  /** Old mailboxes whose delete failed, oldest first. Every upload, inbox look and new code tries them again. */
  pendingClears: PendingClear[];
  status: Status;
};

export const emptyStatus = (): Status => ({
  uploadAt: null,
  notes: 0,
  bytes: 0,
  checkAt: null,
  deliveryAt: null,
  delivered: 0,
  uploadError: null,
  inboxError: null,
  clearError: null,
});

const isPendingClear = (v: unknown): v is PendingClear =>
  !!v && typeof v === "object" && typeof (v as PendingClear).code === "string" && typeof (v as PendingClear).relayUrl === "string";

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
    pendingClears: Array.isArray(data.pendingClears) ? (data.pendingClears as unknown[]).filter(isPendingClear) : [],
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

  /** A notice per saved meeting note, counted in the status. */
  private announce(saved: { title: string }[]): void {
    const status = this.host.data.status;
    for (const one of saved) this.host.notice(`Answers saved a meeting: ${one.title}`);
    if (saved.length > 0) {
      status.deliveryAt = this.host.now();
      status.delivered += saved.length;
    }
  }

  /**
   * Saves the meeting notes still waiting in an old code's inbox, then deletes its room on the relay, so a phone
   * still paired with the old code sees nothing. Throws, leaving the room alone, while a note there could not be saved
   * for a reason that may pass (a failed write, the relay). A note this version cannot open never will, so it does not
   * hold the delete back. A room another code holds (403) is not ours to clear, so it counts as done.
   */
  private async clearOld(old: PendingClear): Promise<void> {
    const reason = unsupported();
    if (reason) throw new RelayError(reason);
    const box = mailbox(relayOrigin(old.relayUrl), await deriveKeys(old.code), this.host.http);
    try {
      const unreadable = new Set<string>();
      const last = await deliverInbox(box, this.host.vault, this.folders(), { log: this.host.log, skip: unreadable });
      this.announce(last.saved);
      const blocking = last.kept.filter((kept) => !unreadable.has(kept.id));
      if (blocking.length > 0) {
        throw new RelayError(`${blocking.length === 1 ? "A meeting note waits" : `${blocking.length} meeting notes wait`} in the old inbox. ${blocking[0]!.reason}`);
      }
      if (unreadable.size > 0) this.host.log.warn("Answers for G2: dropped notes the old code cannot open", { count: unreadable.size });
      await box.deleteRoom();
    } catch (error) {
      if (error instanceof MailboxError && error.status === 403) {
        this.host.log.warn("Answers for G2: the old mailbox belongs to another code; nothing to clear");
        return;
      }
      throw error;
    }
  }

  /** Tries again to delete the old mailboxes whose delete failed. Resolves; a problem lands in `status.clearError`. */
  private async retryClears(): Promise<void> {
    const { data } = this.host;
    let problem: unknown = null;
    for (const old of data.pendingClears) {
      try {
        await this.clearOld(old);
        data.pendingClears = data.pendingClears.filter((c) => c.code !== old.code || c.relayUrl !== old.relayUrl);
      } catch (error) {
        problem = error;
        this.host.log.warn("Answers for G2: could not clear an old mailbox", { error: String(error) });
      }
    }
    if (data.pendingClears.length === 0) data.status.clearError = null;
    else if (problem !== null) data.status.clearError = clearProblem(problem);
  }

  /** Sends the index when it changed (or always, with `force`). */
  upload(force = false): Promise<void> {
    return this.queue(async () => {
      await this.retryClears();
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
      await this.retryClears();
      const status = this.host.data.status;
      try {
        const box = await this.box();
        const result = await deliverInbox(box, this.host.vault, this.folders(), { log: this.host.log, skip: this.skip });
        this.announce(result.saved);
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
   * Switches to a new pairing code. First the meeting notes waiting in the old inbox are saved into the vault and
   * the old room is deleted, so a phone still paired with the old code stops seeing the notes. When that fails,
   * the old code joins `pendingClears` and every later sync tries again.
   */
  replaceCode(code: string): Promise<void> {
    const swap = this.queue(async () => {
      await this.retryClears();
      const { data } = this.host;
      let old: PendingClear | null = null;
      try {
        old = { code: data.code, relayUrl: relayOrigin(data.relayUrl || this.host.defaultRelay) };
      } catch (error) {
        // No usable relay address: nothing of the old code is on a relay this plugin can reach.
        this.host.log.warn("Answers for G2: no relay to clear the old mailbox on", { error: String(error) });
      }
      let pendingClears = data.pendingClears;
      let clearError = data.status.clearError;
      if (old) {
        try {
          await this.clearOld(old);
        } catch (error) {
          this.host.log.warn("Answers for G2: could not clear the old mailbox", { error: String(error) });
          pendingClears = [...pendingClears, old];
          clearError = clearProblem(error);
        }
      }
      data.code = code;
      data.sig = "";
      data.pendingClears = pendingClears;
      data.status = { ...emptyStatus(), delivered: data.status.delivered, deliveryAt: data.status.deliveryAt, clearError: pendingClears.length > 0 ? clearError : null };
      this.skip.clear();
      await this.host.save();
    });
    return swap.then(() => this.upload(true));
  }
}

/** The status line while an old mailbox waits to be deleted. */
function clearProblem(error: unknown): string {
  return `The mailbox of the old pairing code is not cleared yet. ${describe(error)} Trying again at the next sync.`;
}

/** The size the relay stores, measured the same way (gzip, then 29 bytes of header and tag). */
async function sealedSize(index: unknown): Promise<number> {
  const out = new Blob([new TextEncoder().encode(JSON.stringify(index))]).stream().pipeThrough(new CompressionStream("gzip"));
  return (await new Response(out).arrayBuffer()).byteLength + 29;
}
