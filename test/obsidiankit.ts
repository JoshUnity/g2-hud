import { deriveKeys, mailbox, newCode, seal, type MailboxHttp, type MailboxIndex, type MailboxKeys } from "../src/core/mailbox";

/** The relay origin of the tests. Nothing listens there: every call goes to a fake. */
export const ORIGIN = "https://mailbox.test";

type Room = { auth: string; index?: Uint8Array; inbox: { id: string; body: Uint8Array; at: number }[] };

/**
 * A relay in memory with the HTTP API of src/core/mailbox.ts: rooms claimed by the first bearer, 403 for another,
 * 404 for no index. `down` makes every call fail like a phone with no network; `failRoomDelete` makes
 * `DELETE /v1/rooms/{room}` answer 500. Every call is recorded.
 */
export function fakeRelay() {
  const rooms = new Map<string, Room>();
  const calls: { method: string; path: string }[] = [];
  let ids = 0;
  const state = { down: false, failRoomDelete: false };
  const reply = (status: number, body: Uint8Array | string = new Uint8Array()) => ({ status, body: typeof body === "string" ? new TextEncoder().encode(body) : body });

  const http: MailboxHttp = async ({ method, url, headers, body }) => {
    const path = new URL(url).pathname;
    calls.push({ method, path });
    if (state.down) throw new TypeError("Failed to fetch");
    const auth = (headers.Authorization ?? "").replace(/^Bearer /, "");
    const whole = /^\/v1\/rooms\/([0-9a-f]{32})$/.exec(path);
    if (whole) {
      if (method !== "DELETE") return reply(405);
      const room = rooms.get(whole[1]!);
      if (room && room.auth !== auth) return reply(403, '{"error":"This room belongs to another code."}');
      if (state.failRoomDelete) return reply(500, '{"error":"Storage failed."}');
      rooms.delete(whole[1]!);
      return reply(204);
    }
    const m = /^\/v1\/rooms\/([0-9a-f]{32})\/(index|inbox)(?:\/([A-Za-z0-9_-]+))?$/.exec(path);
    if (!m) return reply(404);
    const [, id, kind, item] = m;
    let room = rooms.get(id!);
    if (!room) rooms.set(id!, (room = { auth, inbox: [] }));
    else if (room.auth !== auth) return reply(403, '{"error":"This room belongs to another code."}');
    if (kind === "index" && method === "GET") return room.index ? reply(200, room.index) : reply(404);
    if (kind === "index" && method === "PUT") {
      room.index = body;
      return reply(204);
    }
    if (kind === "inbox" && method === "POST") {
      const note = { id: `n${++ids}`, body: body ?? new Uint8Array(), at: Date.now() };
      room.inbox.push(note);
      return reply(201, JSON.stringify({ id: note.id }));
    }
    if (kind === "inbox" && method === "GET" && !item) return reply(200, JSON.stringify({ items: room.inbox.map((n) => ({ id: n.id, size: n.body.length, at: n.at })) }));
    if (kind === "inbox" && method === "GET") {
      const note = room.inbox.find((n) => n.id === item);
      return note ? reply(200, note.body) : reply(404);
    }
    if (kind === "inbox" && method === "DELETE") {
      room.inbox = room.inbox.filter((n) => n.id !== item);
      return reply(204);
    }
    return reply(405);
  };

  /** The same relay as `fetch`, for the engine and the Test button. Other origins go to `rest`. */
  const fetchOver =
    (rest: typeof fetch = async () => new Response("no", { status: 404 })): typeof fetch =>
    async (input, init) => {
      const url = String(input);
      if (!url.startsWith(ORIGIN)) return rest(input, init);
      const body = init?.body instanceof Uint8Array ? init.body : undefined;
      const res = await http({ method: init?.method ?? "GET", url, headers: (init?.headers ?? {}) as Record<string, string>, ...(body ? { body } : {}) });
      return new Response(res.status === 204 ? null : (res.body as Uint8Array<ArrayBuffer>), { status: res.status });
    };

  return {
    http,
    fetchOver,
    rooms,
    calls,
    state,
    /** Same as `state.down`. */
    get down(): boolean {
      return state.down;
    },
    set down(value: boolean) {
      state.down = value;
    },
  };
}

/** A pairing code and what the plugin does with it: upload an index, read the inbox. */
export async function plugin(http: MailboxHttp, code = newCode()) {
  const keys: MailboxKeys = await deriveKeys(code);
  const box = mailbox(ORIGIN, keys, http);
  return {
    code,
    keys,
    box,
    /** Uploads an index of these notes (path → text), as the plugin does. */
    async share(notes: Record<string, string>, over: Partial<MailboxIndex> = {}): Promise<MailboxIndex> {
      const index: MailboxIndex = {
        v: 1,
        at: over.at ?? Date.now(),
        vault: over.vault ?? "Work",
        folders: over.folders ?? [""],
        notes: Object.entries(notes).map(([path, text]) => ({ path, version: `v-${text.length}-${hash(text)}`, size: new TextEncoder().encode(text).length, head: text })),
      };
      await box.putIndex(index);
      return index;
    },
    /** Every note waiting in the inbox, opened. */
    async inbox() {
      const items = await box.listInbox();
      return Promise.all(items.map(async (item) => (await box.getNote(item.id))!));
    },
  };
}

/** An index sealed with another code's key, put straight into this code's room (data that does not open). */
export async function foreignIndex(relay: ReturnType<typeof fakeRelay>, keys: MailboxKeys): Promise<void> {
  const other = await deriveKeys(newCode());
  relay.rooms.set(keys.room, { auth: keys.auth, inbox: [], index: await seal(other, "index", { v: 1, at: 0, vault: "x", folders: [], notes: [] }) });
}

function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}
