import { MAILBOX_VERSION, MAX_INBOX, MAX_INDEX_BYTES, MAX_NOTE_BYTES } from "../../src/core/mailbox";

/**
 * The mailbox relay: the request handling, free of Cloudflare and Node, so the Worker, the local dev server and
 * the tests run the same code. The API is the one in src/core/mailbox.ts, plus `DELETE /v1/rooms/{room}`, which
 * wipes the room now.
 *
 * Two layers:
 * - `handleRequest` checks what needs no storage (CORS preflight, /healthz, path, method, bearer present), then
 *   hands the request to the room's backend. On Cloudflare that backend is the room's Durable Object.
 * - `Room` serves one room over a `RoomStore`. Every check-then-write runs in a synchronous section after the
 *   last `await`, so two requests to one room cannot interleave inside it (a Durable Object runs one event at a time
 *   between awaits; the SQLite API is synchronous).
 *
 * Logging: one line per request with the method, the route kind, the status and the first 6 characters of the
 * room id. Never the bearer, a body or an IP address.
 */

const DAY = 24 * 60 * 60 * 1000;
/** An inbox note this old is deleted. */
export const NOTE_TTL_MS = 30 * DAY;
/** A room that no call has touched for this long is deleted. */
export const ROOM_TTL_MS = 180 * DAY;
/** The stored "touched" time moves at most once a day, so reads do not cost a write each. */
export const TOUCH_EVERY_MS = DAY;
/** Per-room token bucket: up to `burst` calls at once, then `perSecond`. Kept in memory, not stored. */
export const RATE = { burst: 120, perSecond: 1 } as const;
/** A PUT of the index costs this many tokens (it writes up to 7 rows of 4 MiB). */
export const INDEX_COST = 10;
/** Retry-After, in seconds, when the inbox holds MAX_INBOX notes. */
export const INBOX_FULL_RETRY_S = 300;
/** Retry-After, in seconds, when the storage behind the relay fails (for example a daily free-plan limit). */
export const BACKEND_RETRY_S = 60;
/** The smallest sealed blob: version byte, 12-byte IV, 16-byte GCM tag. */
const MIN_SEALED_BYTES = 1 + 12 + 16;

export const ROOM_RE = /^[0-9a-f]{32}$/;
export const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const BEARER_RE = /^Bearer ([A-Za-z0-9_-]{16,128})$/;

export type InboxItem = { id: string; size: number; at: number };
export type RoomMeta = { authHash: string; touched: number };

/** The storage of one room. Synchronous, like the SQLite API of a Durable Object. */
export interface RoomStore {
  meta(): RoomMeta | null;
  setMeta(meta: RoomMeta): void;
  index(): Uint8Array | null;
  putIndex(bytes: Uint8Array): void;
  /** Oldest first. */
  inbox(): InboxItem[];
  inboxCount(): number;
  oldestNoteAt(): number | null;
  note(id: string): Uint8Array | null;
  addNote(item: InboxItem, bytes: Uint8Array): void;
  deleteNote(id: string): void;
  /** Deletes every note with `at <= cutoff`. */
  dropNotesUpTo(cutoff: number): void;
  /** Deletes everything, the claim included. */
  wipe(): void;
}

export type Clock = () => number;
export type RoomBackend = (room: string, request: Request) => Promise<Response>;
export type RelayLog = (line: { room: string; method: string; route: string; status: number; error?: string }) => void;

export type Route =
  | { kind: "room"; room: string }
  | { kind: "index"; room: string }
  | { kind: "inbox"; room: string }
  | { kind: "note"; room: string; id: string };

const METHODS: Record<Route["kind"], readonly string[]> = {
  room: ["DELETE"],
  index: ["GET", "PUT"],
  inbox: ["GET", "POST"],
  note: ["GET", "DELETE"],
};

/** The route of a path, or the status to answer: 404 for an unknown path, 400 for a bad room or note id. */
export function parseRoute(pathname: string): Route | { status: 400 | 404; message: string } {
  const parts = pathname.replace(/\/+$/, "").split("/");
  if (parts[0] !== "" || parts[1] !== "v1" || parts[2] !== "rooms" || parts.length < 4 || parts.length > 6) return { status: 404, message: "Not found." };
  const room = parts[3]!;
  if (!ROOM_RE.test(room)) return { status: 400, message: "Bad room id." };
  const [what, rawId] = parts.slice(4);
  if (what === undefined) return { kind: "room", room };
  if (what === "index" && rawId === undefined) return { kind: "index", room };
  if (what === "inbox" && rawId === undefined) return { kind: "inbox", room };
  if (what === "inbox" && rawId !== undefined) {
    let id: string;
    try {
      id = decodeURIComponent(rawId);
    } catch {
      return { status: 400, message: "Bad note id." };
    }
    return ID_RE.test(id) ? { kind: "note", room, id } : { status: 400, message: "Bad note id." };
  }
  return { status: 404, message: "Not found." };
}

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Expose-Headers": "Retry-After",
};
const PREFLIGHT: Record<string, string> = {
  ...CORS,
  "Access-Control-Allow-Methods": "GET, PUT, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400",
};

/** The same bytes, typed as backed by a plain ArrayBuffer (Response asks for that type). */
const plain = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => bytes as Uint8Array<ArrayBuffer>;

function reply(status: number, body: Uint8Array | string | null, headers: Record<string, string> = {}): Response {
  const all = { ...CORS, "Cache-Control": "no-store", ...headers };
  return new Response(body === null ? null : typeof body === "string" ? body : plain(body), { status, headers: all });
}
const json = (status: number, value: unknown, headers: Record<string, string> = {}): Response =>
  reply(status, JSON.stringify(value), { "Content-Type": "application/json", ...headers });
const fail = (status: number, message: string, headers: Record<string, string> = {}): Response => json(status, { error: message }, headers);
const blob = (bytes: Uint8Array): Response => reply(200, bytes, { "Content-Type": "application/octet-stream" });

const bearer = (request: Request): string | null => BEARER_RE.exec(request.headers.get("Authorization") ?? "")?.[1] ?? null;

/** The front door: everything that needs no room storage, then the room's backend. */
export async function handleRequest(request: Request, backend: RoomBackend, log: RelayLog = () => {}): Promise<Response> {
  const { method } = request;
  if (method === "OPTIONS") return new Response(null, { status: 204, headers: PREFLIGHT });
  const { pathname } = new URL(request.url);
  if (pathname === "/healthz") return method === "GET" ? reply(200, "ok", { "Content-Type": "text/plain" }) : fail(405, "Method not allowed.", { Allow: "GET" });
  const route = parseRoute(pathname);
  if ("status" in route) return fail(route.status, route.message);
  const allowed = METHODS[route.kind];
  if (!allowed.includes(method)) return fail(405, "Method not allowed.", { Allow: [...allowed, "OPTIONS"].join(", ") });
  if (!bearer(request)) return fail(401, "Missing bearer.");
  const line = { room: route.room.slice(0, 6), method, route: route.kind };
  try {
    const res = await backend(route.room, request);
    log({ ...line, status: res.status });
    return res;
  } catch (error) {
    log({ ...line, status: 503, error: error instanceof Error ? error.name : "unknown" });
    return fail(503, "The relay storage is not available. Try again later.", { "Retry-After": String(BACKEND_RETRY_S) });
  }
}

async function sha256hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Compares two strings in time that does not depend on where they differ. */
export function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

const newId = (): string =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** The body, or "too-big" as soon as it passes `max` bytes (the rest is not read). */
async function readCapped(request: Request, max: number): Promise<Uint8Array | "too-big"> {
  const declared = Number(request.headers.get("Content-Length") ?? NaN);
  if (declared > max) return "too-big";
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return "too-big";
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/** One room: claim, auth, expiry, rate limit and the calls. */
export class Room {
  private tokens: number = RATE.burst;
  private refilledAt = -Infinity;

  constructor(
    readonly store: RoomStore,
    private readonly now: Clock = Date.now,
  ) {}

  /** Deletes what has expired at `now`: the whole room when untouched for ROOM_TTL_MS, else notes older than NOTE_TTL_MS. */
  expire(now: number = this.now()): void {
    const meta = this.store.meta();
    if (!meta) return;
    if (now - meta.touched >= ROOM_TTL_MS) this.store.wipe();
    else this.store.dropNotesUpTo(now - NOTE_TTL_MS);
  }

  /** When the next thing in this room expires, or null when the room holds nothing (it can be deleted). */
  nextExpiry(): number | null {
    const meta = this.store.meta();
    if (!meta) return null;
    const oldest = this.store.oldestNoteAt();
    const roomEnd = meta.touched + ROOM_TTL_MS;
    return oldest === null ? roomEnd : Math.min(roomEnd, oldest + NOTE_TTL_MS);
  }

  /** Seconds to wait, or 0 when the call may go ahead (and its tokens are spent). */
  private take(cost: number, now: number): number {
    if (now > this.refilledAt) {
      this.tokens = Math.min(RATE.burst, this.tokens + ((now - this.refilledAt) / 1000) * RATE.perSecond);
      this.refilledAt = now;
    }
    if (this.tokens >= cost) {
      this.tokens -= cost;
      return 0;
    }
    return Math.max(1, Math.ceil((cost - this.tokens) / RATE.perSecond));
  }

  private owns(hash: string): boolean {
    const meta = this.store.meta();
    return meta !== null && safeEqual(meta.authHash, hash);
  }

  async handle(request: Request): Promise<Response> {
    const route = parseRoute(new URL(request.url).pathname);
    if ("status" in route) return fail(route.status, route.message);
    if (!METHODS[route.kind].includes(request.method)) return fail(405, "Method not allowed.");
    const auth = bearer(request);
    if (!auth) return fail(401, "Missing bearer.");
    const hash = await sha256hex(auth);

    // Synchronous from here to the next await: expiry, claim, auth, touch, rate limit.
    const now = this.now();
    this.expire(now);
    const meta = this.store.meta();
    if (!meta) this.store.setMeta({ authHash: hash, touched: now });
    else if (!safeEqual(meta.authHash, hash)) return fail(403, "This room belongs to another code.");
    else if (now - meta.touched >= TOUCH_EVERY_MS) this.store.setMeta({ ...meta, touched: now });
    const wait = this.take(route.kind === "index" && request.method === "PUT" ? INDEX_COST : 1, now);
    if (wait > 0) return fail(429, "Too many requests.", { "Retry-After": String(wait) });

    switch (`${request.method} ${route.kind}`) {
      case "GET index": {
        const bytes = this.store.index();
        return bytes ? blob(bytes) : fail(404, "No index yet.");
      }
      case "PUT index": {
        const body = await this.sealedBody(request, MAX_INDEX_BYTES);
        if (body instanceof Response) return body;
        if (!this.owns(hash)) return fail(409, "The room changed. Try again.");
        this.store.putIndex(body);
        return reply(204, null);
      }
      case "GET inbox":
        return json(200, { items: this.store.inbox() });
      case "POST inbox": {
        const full = (): Response => fail(429, "The inbox is full.", { "Retry-After": String(INBOX_FULL_RETRY_S) });
        if (this.store.inboxCount() >= MAX_INBOX) return full();
        const body = await this.sealedBody(request, MAX_NOTE_BYTES);
        if (body instanceof Response) return body;
        if (!this.owns(hash)) return fail(409, "The room changed. Try again.");
        if (this.store.inboxCount() >= MAX_INBOX) return full();
        const item = { id: newId(), size: body.byteLength, at: this.now() };
        this.store.addNote(item, body);
        return json(201, { id: item.id });
      }
      case "GET note": {
        const bytes = this.store.note((route as { id: string }).id);
        return bytes ? blob(bytes) : fail(404, "No such note.");
      }
      case "DELETE note":
        this.store.deleteNote((route as { id: string }).id);
        return reply(204, null);
      case "DELETE room":
        this.store.wipe();
        return reply(204, null);
      default:
        return fail(405, "Method not allowed.");
    }
  }

  /** The body when it is a sealed blob no bigger than `max`, else the error to answer. */
  private async sealedBody(request: Request, max: number): Promise<Uint8Array | Response> {
    const body = await readCapped(request, max);
    if (body === "too-big") return fail(413, "Too big.");
    if (body.byteLength < MIN_SEALED_BYTES || body[0] !== MAILBOX_VERSION) return fail(400, "Not a sealed mailbox blob.");
    return body;
  }
}

/** A room store in memory: the dev server and the tests. */
export class MemoryRoomStore implements RoomStore {
  private _meta: RoomMeta | null = null;
  private _index: Uint8Array | null = null;
  private notes = new Map<string, { item: InboxItem; bytes: Uint8Array }>();

  meta(): RoomMeta | null {
    return this._meta && { ...this._meta };
  }
  setMeta(meta: RoomMeta): void {
    this._meta = { ...meta };
  }
  index(): Uint8Array | null {
    return this._index;
  }
  putIndex(bytes: Uint8Array): void {
    this._index = bytes.slice();
  }
  inbox(): InboxItem[] {
    // Map keeps insertion order and sort is stable, so equal times stay in arrival order.
    return [...this.notes.values()].map(({ item }) => ({ ...item })).sort((a, b) => a.at - b.at);
  }
  inboxCount(): number {
    return this.notes.size;
  }
  oldestNoteAt(): number | null {
    return this.inbox()[0]?.at ?? null;
  }
  note(id: string): Uint8Array | null {
    return this.notes.get(id)?.bytes ?? null;
  }
  addNote(item: InboxItem, bytes: Uint8Array): void {
    this.notes.set(item.id, { item: { ...item }, bytes: bytes.slice() });
  }
  deleteNote(id: string): void {
    this.notes.delete(id);
  }
  dropNotesUpTo(cutoff: number): void {
    for (const [id, { item }] of this.notes) if (item.at <= cutoff) this.notes.delete(id);
  }
  wipe(): void {
    this._meta = null;
    this._index = null;
    this.notes.clear();
  }
}

export type MemoryRelay = {
  /** The whole relay as one function: what the dev server serves and what tests call. */
  handle: (request: Request) => Promise<Response>;
  backend: RoomBackend;
  rooms: Map<string, Room>;
  /** Runs expiry on every room and forgets the empty ones (the Worker does this with alarms). */
  sweep: () => void;
};

/** The relay over in-memory rooms, with an optional fake clock. */
export function memoryRelay(now: Clock = Date.now, log?: RelayLog): MemoryRelay {
  const rooms = new Map<string, Room>();
  const backend: RoomBackend = (id, request) => {
    let room = rooms.get(id);
    if (!room) rooms.set(id, (room = new Room(new MemoryRoomStore(), now)));
    return room.handle(request);
  };
  return {
    handle: (request) => handleRequest(request, backend, log),
    backend,
    rooms,
    sweep() {
      for (const [id, room] of rooms) {
        room.expire();
        if (room.nextExpiry() === null) rooms.delete(id);
      }
    },
  };
}
