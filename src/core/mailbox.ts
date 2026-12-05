import { z } from "zod";

/**
 * The vault mailbox: how Answers on the phone and the Obsidian plugin trade notes through a relay that cannot
 * read them. The plugin and the app share one pairing code. Everything the relay stores is sealed with a key
 * derived from that code, so the relay sees only a room id, sizes and times.
 *
 * Shared by the store build of Answers, the Obsidian plugin and the relay's tests. Uses only WebCrypto,
 * CompressionStream and fetch, which exist in the Even WebView, Obsidian (desktop and mobile) and Node 22.
 *
 * HTTP API on the relay origin, every call with `Authorization: Bearer <auth>`:
 * | Call | Body | Answer |
 * |---|---|---|
 * | `PUT /v1/rooms/{room}/index` | sealed index | 204 |
 * | `GET /v1/rooms/{room}/index` | | 200 sealed index, or 404 |
 * | `POST /v1/rooms/{room}/inbox` | sealed note | 201 `{"id"}` |
 * | `GET /v1/rooms/{room}/inbox` | | 200 `{"items":[{"id","size","at"}]}`, oldest first |
 * | `GET /v1/rooms/{room}/inbox/{id}` | | 200 sealed note, or 404 |
 * | `DELETE /v1/rooms/{room}/inbox/{id}` | | 204 |
 * | `DELETE /v1/rooms/{room}` | | 204: index, inbox and claim are gone |
 * The first call to a room claims it: the relay keeps a hash of `auth`, and a later call with another `auth` gets 403.
 */

export const MAILBOX_VERSION = 1;
/** Largest sealed index the relay takes. */
export const MAX_INDEX_BYTES = 25 * 1024 * 1024;
/** Largest sealed note the relay takes. */
export const MAX_NOTE_BYTES = 1024 * 1024;
/** Most notes waiting in one inbox. */
export const MAX_INBOX = 200;
/** Each note in the index carries at most this much of its text (the head the recall scan reads). */
export const HEAD_BYTES = 65_536;

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LENGTH = 20;

/** A new pairing code: 20 Crockford base32 characters (100 bits), from the system's secure random source. */
export function newCode(): string {
  const out: string[] = [];
  while (out.length < CODE_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(32))) {
      // 256 is a multiple of 32, so a byte masked to 5 bits has no bias.
      if (out.length < CODE_LENGTH) out.push(ALPHABET[byte & 31]!);
    }
  }
  return out.join("");
}

/** The code as people read it: XXXXX-XXXXX-XXXXX-XXXXX. */
export const formatCode = (code: string): string => code.match(/.{1,5}/g)?.join("-") ?? code;

/** A typed code in canonical form, or null. Ignores case, spaces and dashes; reads O as 0 and I, L as 1. */
export function normalizeCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (code.length !== CODE_LENGTH) return null;
  return [...code].every((ch) => ALPHABET.includes(ch)) ? code : null;
}

export type MailboxKeys = { room: string; auth: string; key: CryptoKey };

const SALT = new TextEncoder().encode("g2hud mailbox v1");
const hex = (bytes: Uint8Array): string => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const base64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** The room id, the bearer secret and the sealing key of a code (HKDF-SHA-256, one `info` per output). */
export async function deriveKeys(code: string): Promise<MailboxKeys> {
  const canonical = normalizeCode(code);
  if (!canonical) throw new Error("Not a valid pairing code.");
  const ikm = await crypto.subtle.importKey("raw", new TextEncoder().encode(canonical), "HKDF", false, ["deriveBits", "deriveKey"]);
  const bits = async (info: string, length: number): Promise<Uint8Array> =>
    new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: SALT, info: new TextEncoder().encode(info) }, ikm, length));
  const key = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: SALT, info: new TextEncoder().encode("key") },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  return { room: hex(await bits("room", 128)), auth: base64url(await bits("auth", 256)), key };
}

/** The index the plugin uploads: the head of every shared note, so the phone can scan the vault as if it read the files. */
export const IndexSchema = z.object({
  v: z.literal(MAILBOX_VERSION),
  /** When the plugin built it, ms since 1970. */
  at: z.number(),
  /** The vault's name in Obsidian, for the set-up screen. */
  vault: z.string().max(200),
  /** The folders shared, vault-relative ("" is the whole vault). */
  folders: z.array(z.string().max(300)).max(50),
  notes: z
    .array(
      z.object({
        path: z.string().min(1).max(500),
        /** Changes when the file changes (the plugin uses mtime and size). */
        version: z.string().min(1).max(100),
        size: z.number().int().min(0),
        head: z.string(),
      }),
    )
    .max(20_000),
});
export type MailboxIndex = z.infer<typeof IndexSchema>;

/** A note the app sends for the plugin to write into the vault. */
export const NoteSchema = z.object({
  v: z.literal(MAILBOX_VERSION),
  at: z.number(),
  path: z.string().min(1).max(500),
  text: z.string(),
});
export type MailboxNote = z.infer<typeof NoteSchema>;

export type Kind = "index" | "note";

/** The same bytes, typed as backed by a plain ArrayBuffer (WebCrypto and Blob ask for that type). */
const plain = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => bytes as Uint8Array<ArrayBuffer>;

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([plain(bytes)]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

/** JSON, gzipped, then AES-GCM with the room and kind as associated data: version byte, 12-byte IV, ciphertext. */
export async function seal(keys: MailboxKeys, kind: Kind, value: unknown): Promise<Uint8Array> {
  const gz = await pipe(new TextEncoder().encode(JSON.stringify(value)), new CompressionStream("gzip"));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode(`${keys.room}|${kind}`);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, keys.key, plain(gz)));
  const out = new Uint8Array(1 + iv.length + cipher.length);
  out[0] = MAILBOX_VERSION;
  out.set(iv, 1);
  out.set(cipher, 1 + iv.length);
  return out;
}

export class MailboxError extends Error {
  constructor(
    message: string,
    /** The HTTP status, when the relay answered. */
    readonly status?: number,
  ) {
    super(message);
    this.name = "MailboxError";
  }
}

/** Opens a sealed blob. Throws `MailboxError` when the code is wrong, the blob was changed, or the content does not fit the schema. */
export async function open<T>(keys: MailboxKeys, kind: Kind, blob: Uint8Array, schema: z.ZodType<T>): Promise<T> {
  if (blob.length < 1 + 12 + 16 || blob[0] !== MAILBOX_VERSION) throw new MailboxError("The mailbox holds data this version cannot read.");
  const aad = new TextEncoder().encode(`${keys.room}|${kind}`);
  let clear: Uint8Array;
  try {
    clear = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: plain(blob.subarray(1, 13)), additionalData: aad }, keys.key, plain(blob.subarray(13))));
  } catch {
    throw new MailboxError("The mailbox data does not open with this code.");
  }
  // A blob that decrypts but is not gzip or not JSON (a newer or broken writer) is unreadable data, not a crash.
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(await pipe(clear, new DecompressionStream("gzip"))));
  } catch {
    throw new MailboxError("The mailbox holds data this version cannot read.");
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new MailboxError("The mailbox holds data this version cannot read.");
  return parsed.data;
}

const InboxListSchema = z.object({ items: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), size: z.number(), at: z.number() })) });
const PostSchema = z.object({ id: z.string() });

export type Mailbox = {
  putIndex(index: MailboxIndex): Promise<void>;
  /** The index, or null when the plugin has not uploaded one yet. */
  getIndex(): Promise<MailboxIndex | null>;
  postNote(note: MailboxNote): Promise<string>;
  listInbox(): Promise<{ id: string; size: number; at: number }[]>;
  /** The note, or null when it is gone. */
  getNote(id: string): Promise<MailboxNote | null>;
  deleteNote(id: string): Promise<void>;
  /** Deletes the whole room: index, inbox and claim. Done when the room is gone already. */
  deleteRoom(): Promise<void>;
};

/** A small HTTP shape both `fetch` and Obsidian's `requestUrl` can fill. */
export type MailboxHttp = (request: { method: string; url: string; headers: Record<string, string>; body?: Uint8Array }) => Promise<{ status: number; body: Uint8Array }>;

/** `MailboxHttp` over the standard `fetch`. */
export const fetchHttp =
  (fetchFn: typeof fetch = fetch, timeoutMs = 30_000): MailboxHttp =>
  async ({ method, url, headers, body }) => {
    const res = await fetchFn(url, { method, headers, body: body as BodyInit | undefined, signal: AbortSignal.timeout(timeoutMs) });
    return { status: res.status, body: new Uint8Array(await res.arrayBuffer()) };
  };

/** The mailbox of one code on one relay origin (`https://…`, no path). */
export function mailbox(origin: string, keys: MailboxKeys, http: MailboxHttp): Mailbox {
  const base = `${origin.replace(/\/+$/, "")}/v1/rooms/${keys.room}`;
  const call = async (method: string, path: string, body?: Uint8Array, contentType?: string): Promise<{ status: number; body: Uint8Array }> => {
    const headers: Record<string, string> = { Authorization: `Bearer ${keys.auth}` };
    if (contentType) headers["Content-Type"] = contentType;
    const res = await http({ method, url: `${base}${path}`, headers, ...(body ? { body } : {}) });
    if (res.status === 404) return res;
    if (res.status === 403) throw new MailboxError("This pairing code belongs to another vault.", 403);
    if (res.status === 413) throw new MailboxError("Too much to send at once.", 413);
    if (res.status === 429) throw new MailboxError("Too many requests. Waiting.", 429);
    if (res.status < 200 || res.status >= 300) throw new MailboxError(`The mailbox had an error (HTTP ${res.status}).`, res.status);
    return res;
  };
  const json = (bytes: Uint8Array): unknown => JSON.parse(new TextDecoder().decode(bytes));
  const sealedBody = "application/octet-stream";
  return {
    async putIndex(index) {
      const blob = await seal(keys, "index", IndexSchema.parse(index));
      if (blob.length > MAX_INDEX_BYTES) throw new MailboxError("The shared folders are too big. Share fewer folders.", 413);
      await call("PUT", "/index", blob, sealedBody);
    },
    async getIndex() {
      const res = await call("GET", "/index");
      return res.status === 404 ? null : open(keys, "index", res.body, IndexSchema);
    },
    async postNote(note) {
      const blob = await seal(keys, "note", NoteSchema.parse(note));
      if (blob.length > MAX_NOTE_BYTES) throw new MailboxError("The note is too big to send.", 413);
      return PostSchema.parse(json((await call("POST", "/inbox", blob, sealedBody)).body)).id;
    },
    async listInbox() {
      const res = await call("GET", "/inbox");
      return res.status === 404 ? [] : InboxListSchema.parse(json(res.body)).items;
    },
    async getNote(id) {
      const res = await call("GET", `/inbox/${encodeURIComponent(id)}`);
      return res.status === 404 ? null : open(keys, "note", res.body, NoteSchema);
    },
    async deleteNote(id) {
      await call("DELETE", `/inbox/${encodeURIComponent(id)}`);
    },
    async deleteRoom() {
      // `call` returns a 404 as is: a room that is gone already counts as deleted.
      await call("DELETE", "");
    },
  };
}
