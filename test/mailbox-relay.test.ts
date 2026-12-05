import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { startDevServer, type DevServer } from "../mailbox/dev";
import { INBOX_FULL_RETRY_S, NOTE_TTL_MS, RATE, ROOM_TTL_MS, Room, handleRequest, memoryRelay, type RoomBackend } from "../mailbox/src/relay";
import { INDEX_CHUNK_BYTES, SqlRoomStore } from "../mailbox/src/sqlstore";
import {
  MAX_INBOX,
  MAX_INDEX_BYTES,
  MAX_NOTE_BYTES,
  MailboxError,
  deriveKeys,
  fetchHttp,
  mailbox,
  newCode,
  type MailboxHttp,
  type MailboxIndex,
  type MailboxKeys,
} from "../src/core/mailbox";

const ORIGIN = "http://relay.test";
const DAY = 24 * 60 * 60 * 1000;

/** A MailboxHttp that calls a relay handler in process. */
const inProcess =
  (handle: (request: Request) => Promise<Response>): MailboxHttp =>
  async ({ method, url, headers, body }) => {
    const res = await handle(new Request(url, { method, headers, ...(body ? { body: body as Uint8Array<ArrayBuffer> } : {}) }));
    return { status: res.status, body: new Uint8Array(await res.arrayBuffer()) };
  };

/** A clock the test moves by hand. */
function fakeClock(start = Date.UTC(2026, 11, 4)) {
  let t = start;
  const now = () => t;
  now.advance = (ms: number) => void (t += ms);
  return now;
}

const index = (n = 1): MailboxIndex => ({
  v: 1,
  at: 1,
  vault: "Work",
  folders: [""],
  notes: Array.from({ length: n }, (_, i) => ({ path: `People/Person ${i}.md`, version: `v${i}`, size: 10, head: `# Person ${i}\nNotes.` })),
});
const note = (path: string) => ({ v: 1 as const, at: 1, path, text: `# ${path}\n` });

/** A raw call with the bearer of `keys`. */
function raw(handle: (r: Request) => Promise<Response>, keys: MailboxKeys, method: string, path: string, body?: Uint8Array, extra: Record<string, string> = {}): Promise<Response> {
  return handle(
    new Request(`${ORIGIN}/v1/rooms/${keys.room}${path}`, {
      method,
      headers: { Authorization: `Bearer ${keys.auth}`, ...extra },
      ...(body ? { body: body as Uint8Array<ArrayBuffer> } : {}),
    }),
  );
}
/** A blob that looks sealed to the relay: version byte, then `size - 1` bytes. */
function fakeSealed(size: number): Uint8Array {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) out[i] = (i * 31 + 7) & 255;
  out[0] = 1;
  return out;
}

describe("mailbox relay, through the real client", () => {
  it("claims a room on the first call and refuses another code with 403", async () => {
    const relay = memoryRelay();
    const a = await deriveKeys(newCode());
    const other = { ...(await deriveKeys(newCode())), room: a.room };
    const box = mailbox(ORIGIN, a, inProcess(relay.handle));
    expect(await box.getIndex()).toBeNull();
    const intruder = mailbox(ORIGIN, other, inProcess(relay.handle));
    await expect(intruder.getIndex()).rejects.toMatchObject({ status: 403 });
    await expect(intruder.listInbox()).rejects.toBeInstanceOf(MailboxError);
    expect(await box.listInbox()).toEqual([]);
  });

  it("round-trips the index and replaces it on the next PUT", async () => {
    const relay = memoryRelay();
    const keys = await deriveKeys(newCode());
    const box = mailbox(ORIGIN, keys, inProcess(relay.handle));
    await box.putIndex(index(3));
    expect(await box.getIndex()).toEqual(index(3));
    await box.putIndex(index(5));
    expect((await box.getIndex())?.notes).toHaveLength(5);
  });

  it("posts, lists oldest first, gets and deletes inbox notes", async () => {
    const now = fakeClock();
    const relay = memoryRelay(now);
    const keys = await deriveKeys(newCode());
    const box = mailbox(ORIGIN, keys, inProcess(relay.handle));
    const ids: string[] = [];
    for (const path of ["a.md", "b.md", "c.md"]) {
      ids.push(await box.postNote(note(path)));
      now.advance(1000);
    }
    ids.push(await box.postNote(note("d.md"))); // same ms as the next one
    ids.push(await box.postNote(note("e.md")));
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(new Set(ids).size).toBe(5);
    const list = await box.listInbox();
    expect(list.map((item) => item.id)).toEqual(ids);
    expect(list[0]!.at).toBeLessThan(list[1]!.at);
    expect(list[0]!.size).toBeGreaterThan(29);
    expect(await box.getNote(ids[1]!)).toEqual(note("b.md"));
    await box.deleteNote(ids[1]!);
    await box.deleteNote(ids[1]!); // idempotent
    expect(await box.getNote(ids[1]!)).toBeNull();
    expect((await box.listInbox()).map((item) => item.id)).toEqual([ids[0], ids[2], ids[3], ids[4]]);
  });

  it("deleteRoom wipes the index, the inbox and the claim", async () => {
    const relay = memoryRelay();
    const keys = await deriveKeys(newCode());
    const box = mailbox(ORIGIN, keys, inProcess(relay.handle));
    await box.putIndex(index());
    await box.postNote(note("a.md"));
    await box.deleteRoom();
    const other = mailbox(ORIGIN, { ...(await deriveKeys(newCode())), room: keys.room }, inProcess(relay.handle));
    expect(await other.getIndex()).toBeNull();
    expect(await other.listInbox()).toEqual([]);
  });

  it("deleteRoom sends DELETE /v1/rooms/{room} with the bearer, and counts a 404 as done", async () => {
    const keys = await deriveKeys(newCode());
    const seen: Parameters<MailboxHttp>[0][] = [];
    const http: MailboxHttp = async (request) => {
      seen.push(request);
      return { status: 404, body: new Uint8Array() };
    };
    await mailbox(ORIGIN, keys, http).deleteRoom();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "DELETE", url: `${ORIGIN}/v1/rooms/${keys.room}`, headers: { Authorization: `Bearer ${keys.auth}` } });
  });

  it("deleteRoom throws a MailboxError on another error", async () => {
    const keys = await deriveKeys(newCode());
    const answer =
      (status: number): MailboxHttp =>
      async () => ({ status, body: new Uint8Array() });
    await expect(mailbox(ORIGIN, keys, answer(500)).deleteRoom()).rejects.toMatchObject({ name: "MailboxError", status: 500 });
    await expect(mailbox(ORIGIN, keys, answer(403)).deleteRoom()).rejects.toBeInstanceOf(MailboxError);
  });
});

describe("mailbox relay limits", () => {
  it("answers 413 for an index or note over the limit, and 400 for a body that is not sealed", async () => {
    const relay = memoryRelay();
    const keys = await deriveKeys(newCode());
    expect((await raw(relay.handle, keys, "PUT", "/index", fakeSealed(MAX_INDEX_BYTES + 1))).status).toBe(413);
    expect((await raw(relay.handle, keys, "PUT", "/index", fakeSealed(MAX_INDEX_BYTES))).status).toBe(204);
    expect((await raw(relay.handle, keys, "POST", "/inbox", fakeSealed(MAX_NOTE_BYTES + 1))).status).toBe(413);
    expect((await raw(relay.handle, keys, "POST", "/inbox", fakeSealed(MAX_NOTE_BYTES))).status).toBe(201);
    const v2 = fakeSealed(100);
    v2[0] = 2;
    expect((await raw(relay.handle, keys, "POST", "/inbox", v2)).status).toBe(400);
    expect((await raw(relay.handle, keys, "PUT", "/index", fakeSealed(10))).status).toBe(400);
    expect((await raw(relay.handle, keys, "PUT", "/index")).status).toBe(400);
  });

  it("answers 413 from a declared Content-Length without reading the body", async () => {
    const relay = memoryRelay();
    const keys = await deriveKeys(newCode());
    const res = await raw(relay.handle, keys, "POST", "/inbox", fakeSealed(100), { "Content-Length": String(MAX_NOTE_BYTES + 1) });
    expect(res.status).toBe(413);
  });

  it(`holds at most ${MAX_INBOX} notes, then answers 429 with Retry-After`, async () => {
    const now = fakeClock();
    const relay = memoryRelay(now);
    const keys = await deriveKeys(newCode());
    for (let i = 0; i < MAX_INBOX; i++) {
      now.advance(2000); // stay under the rate limit
      expect((await raw(relay.handle, keys, "POST", "/inbox", fakeSealed(40))).status).toBe(201);
    }
    now.advance(2000);
    const full = await raw(relay.handle, keys, "POST", "/inbox", fakeSealed(40));
    expect(full.status).toBe(429);
    expect(full.headers.get("Retry-After")).toBe(String(INBOX_FULL_RETRY_S));
    const box = mailbox(ORIGIN, keys, inProcess(relay.handle));
    const [first] = await box.listInbox();
    await box.deleteNote(first!.id);
    expect((await raw(relay.handle, keys, "POST", "/inbox", fakeSealed(40))).status).toBe(201);
  });

  it("rate-limits one room with 429 and Retry-After, and refills over time", async () => {
    const now = fakeClock();
    const relay = memoryRelay(now);
    const keys = await deriveKeys(newCode());
    const other = await deriveKeys(newCode());
    for (let i = 0; i < RATE.burst; i++) expect((await raw(relay.handle, keys, "GET", "/inbox")).status).toBe(200);
    const limited = await raw(relay.handle, keys, "GET", "/inbox");
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    expect(limited.headers.get("Access-Control-Expose-Headers")).toContain("Retry-After");
    await expect(mailbox(ORIGIN, keys, inProcess(relay.handle)).listInbox()).rejects.toMatchObject({ status: 429 });
    expect((await raw(relay.handle, other, "GET", "/inbox")).status).toBe(200); // per room
    now.advance(1000);
    expect((await raw(relay.handle, keys, "GET", "/inbox")).status).toBe(200);
  });

  it("does not spend the owner's tokens on calls with the wrong bearer", async () => {
    const relay = memoryRelay(fakeClock());
    const keys = await deriveKeys(newCode());
    const intruder = { ...(await deriveKeys(newCode())), room: keys.room };
    expect((await raw(relay.handle, keys, "GET", "/inbox")).status).toBe(200);
    for (let i = 0; i < RATE.burst + 10; i++) expect((await raw(relay.handle, intruder, "GET", "/inbox")).status).toBe(403);
    expect((await raw(relay.handle, keys, "GET", "/inbox")).status).toBe(200);
  });
});

describe("mailbox relay HTTP surface", () => {
  it("answers the CORS preflight and sets CORS on every answer", async () => {
    const relay = memoryRelay();
    const keys = await deriveKeys(newCode());
    const pre = await relay.handle(
      new Request(`${ORIGIN}/v1/rooms/${keys.room}/index`, {
        method: "OPTIONS",
        headers: { Origin: "https://example.app", "Access-Control-Request-Method": "PUT", "Access-Control-Request-Headers": "authorization, content-type" },
      }),
    );
    expect(pre.status).toBe(204);
    expect(pre.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(pre.headers.get("Access-Control-Allow-Methods")).toBe("GET, PUT, POST, DELETE, OPTIONS");
    expect(pre.headers.get("Access-Control-Allow-Headers")).toBe("Authorization, Content-Type");
    expect(pre.headers.get("Access-Control-Allow-Credentials")).toBeNull();
    for (const res of [await raw(relay.handle, keys, "GET", "/index"), await relay.handle(new Request(`${ORIGIN}/v1/rooms/nope/index`))]) {
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    }
  });

  it("answers /healthz, and 400, 401, 404 and 405 for bad calls", async () => {
    const relay = memoryRelay();
    const keys = await deriveKeys(newCode());
    const call = (method: string, path: string, auth = true) =>
      relay.handle(new Request(`${ORIGIN}${path}`, { method, headers: auth ? { Authorization: `Bearer ${keys.auth}` } : {} }));
    const health = await call("GET", "/healthz", false);
    expect(health.status).toBe(200);
    expect(await health.text()).toBe("ok");
    for (const room of ["ABCDEF0123456789abcdef0123456789", "abc", `${keys.room}0`, "g".repeat(32), "%2F"]) expect((await call("GET", `/v1/rooms/${room}/index`)).status).toBe(400);
    expect((await call("GET", `/v1/rooms/${keys.room}/inbox/bad.id`)).status).toBe(400);
    expect((await call("GET", `/v1/rooms/${keys.room}/inbox/${"x".repeat(65)}`)).status).toBe(400);
    expect((await call("GET", `/v1/rooms/${keys.room}/other`)).status).toBe(404);
    expect((await call("GET", `/v2/rooms/${keys.room}/index`)).status).toBe(404);
    expect((await call("GET", "/")).status).toBe(404);
    expect((await call("GET", `/v1/rooms/${keys.room}/index`, false)).status).toBe(401);
    const basic = await relay.handle(new Request(`${ORIGIN}/v1/rooms/${keys.room}/index`, { headers: { Authorization: `Basic ${keys.auth}` } }));
    expect(basic.status).toBe(401);
    const wrong = await call("POST", `/v1/rooms/${keys.room}/index`);
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("Allow")).toBe("GET, PUT, OPTIONS");
    expect(relay.rooms.size).toBe(0); // none of these reached a room
  });

  it("logs only the first 6 characters of the room id, never the bearer", async () => {
    const lines: string[] = [];
    const relay = memoryRelay(Date.now, (line) => lines.push(JSON.stringify(line)));
    const keys = await deriveKeys(newCode());
    await mailbox(ORIGIN, keys, inProcess(relay.handle)).postNote(note("x.md"));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toEqual({ room: keys.room.slice(0, 6), method: "POST", route: "inbox", status: 201 });
    expect(lines[0]).not.toContain(keys.auth);
    expect(lines[0]).not.toContain(keys.room);
  });

  it("answers 503 with Retry-After when the room backend throws", async () => {
    const keys = await deriveKeys(newCode());
    const res = await handleRequest(new Request(`${ORIGIN}/v1/rooms/${keys.room}/index`, { headers: { Authorization: `Bearer ${keys.auth}` } }), () =>
      Promise.reject(new Error("SQLITE_FULL")),
    );
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("60");
  });

  it("wipes a room on DELETE /v1/rooms/{room}, so another code can claim it", async () => {
    const relay = memoryRelay();
    const keys = await deriveKeys(newCode());
    const box = mailbox(ORIGIN, keys, inProcess(relay.handle));
    await box.putIndex(index());
    await box.postNote(note("a.md"));
    expect((await raw(relay.handle, keys, "DELETE", "")).status).toBe(204);
    const other = { ...(await deriveKeys(newCode())), room: keys.room };
    const otherBox = mailbox(ORIGIN, other, inProcess(relay.handle));
    expect(await otherBox.getIndex()).toBeNull();
    expect(await otherBox.listInbox()).toEqual([]);
  });
});

describe("mailbox relay expiry", () => {
  it(`deletes notes ${NOTE_TTL_MS / DAY} days old`, async () => {
    const now = fakeClock();
    const relay = memoryRelay(now);
    const keys = await deriveKeys(newCode());
    const box = mailbox(ORIGIN, keys, inProcess(relay.handle));
    const old = await box.postNote(note("old.md"));
    now.advance(10 * DAY);
    const young = await box.postNote(note("young.md"));
    const room = relay.rooms.get(keys.room)!;
    expect(room.nextExpiry()).toBe(now() - 10 * DAY + NOTE_TTL_MS);
    now.advance(20 * DAY - 1);
    expect((await box.listInbox()).map((i) => i.id)).toEqual([old, young]);
    now.advance(1);
    expect((await box.listInbox()).map((i) => i.id)).toEqual([young]);
    expect(await box.getNote(old)).toBeNull();
    now.advance(10 * DAY);
    room.expire();
    expect(room.store.inboxCount()).toBe(0);
    expect(room.nextExpiry()).toBe(room.store.meta()!.touched + ROOM_TTL_MS);
  });

  it(`deletes a room untouched for ${ROOM_TTL_MS / DAY} days, and a call keeps it alive`, async () => {
    const now = fakeClock();
    const relay = memoryRelay(now);
    const keys = await deriveKeys(newCode());
    const box = mailbox(ORIGIN, keys, inProcess(relay.handle));
    await box.putIndex(index());
    now.advance(100 * DAY);
    expect(await box.getIndex()).not.toBeNull(); // touches the room
    now.advance(ROOM_TTL_MS - DAY);
    relay.sweep();
    expect(relay.rooms.has(keys.room)).toBe(true);
    now.advance(DAY);
    relay.sweep();
    expect(relay.rooms.has(keys.room)).toBe(false);
    // Gone, so another code may claim the id.
    const other = { ...(await deriveKeys(newCode())), room: keys.room };
    expect(await mailbox(ORIGIN, other, inProcess(relay.handle)).getIndex()).toBeNull();
  });

  it("expires a stale room on the next call even before an alarm or sweep runs", async () => {
    const now = fakeClock();
    const relay = memoryRelay(now);
    const keys = await deriveKeys(newCode());
    await mailbox(ORIGIN, keys, inProcess(relay.handle)).putIndex(index());
    now.advance(ROOM_TTL_MS);
    const other = { ...(await deriveKeys(newCode())), room: keys.room };
    expect(await mailbox(ORIGIN, other, inProcess(relay.handle)).getIndex()).toBeNull();
  });
});

describe("mailbox relay on SQLite (the Durable Object store, on node:sqlite)", () => {
  function sqlRelay(now: () => number) {
    const db = new DatabaseSync(":memory:");
    const sql = {
      exec(query: string, ...bindings: unknown[]) {
        const args = bindings.map((b) => (b instanceof ArrayBuffer ? new Uint8Array(b) : b)) as (string | number | Uint8Array | null)[];
        const rows = db.prepare(query).all(...args) as Record<string, unknown>[];
        return { toArray: () => rows };
      },
    };
    const transaction = <T>(fn: () => T): T => {
      db.exec("BEGIN");
      try {
        const out = fn();
        db.exec("COMMIT");
        return out;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    };
    const store = new SqlRoomStore(sql, transaction);
    const room = new Room(store, now);
    const backend: RoomBackend = (_id, request) => room.handle(request);
    return { db, store, room, handle: (r: Request) => handleRequest(r, backend) };
  }

  it("runs the whole API and stores the index in chunks", async () => {
    const now = fakeClock();
    const { db, store, room, handle } = sqlRelay(now);
    const keys = await deriveKeys(newCode());
    const box = mailbox(ORIGIN, keys, inProcess(handle));
    expect(await box.getIndex()).toBeNull();
    await box.putIndex(index(4));
    expect(await box.getIndex()).toEqual(index(4));

    const big = fakeSealed(2 * INDEX_CHUNK_BYTES + 123);
    expect((await raw(handle, keys, "PUT", "/index", big)).status).toBe(204);
    expect((db.prepare("SELECT COUNT(*) AS n FROM index_chunk").get() as { n: number }).n).toBe(3);
    expect(new Uint8Array(await (await raw(handle, keys, "GET", "/index")).arrayBuffer())).toEqual(big);

    const a = await box.postNote(note("a.md"));
    now.advance(5);
    const b = await box.postNote(note("b.md"));
    expect((await box.listInbox()).map((i) => i.id)).toEqual([a, b]);
    expect(await box.getNote(b)).toEqual(note("b.md"));
    await box.deleteNote(a);
    expect((await box.listInbox()).map((i) => i.id)).toEqual([b]);

    const intruder = { ...(await deriveKeys(newCode())), room: keys.room };
    await expect(mailbox(ORIGIN, intruder, inProcess(handle)).getIndex()).rejects.toMatchObject({ status: 403 });

    now.advance(NOTE_TTL_MS);
    room.expire();
    expect(store.inboxCount()).toBe(0);
    now.advance(ROOM_TTL_MS);
    room.expire();
    expect(store.meta()).toBeNull();
    expect(store.index()).toBeNull();
    expect(room.nextExpiry()).toBeNull();
  });
});

describe("mailbox relay dev server", () => {
  let server: DevServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it("serves the API over real HTTP on loopback", async () => {
    server = await startDevServer({ port: 0 });
    expect(server.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await (await fetch(`${server.origin}/healthz`)).text()).toBe("ok");
    const keys = await deriveKeys(newCode());
    const box = mailbox(server.origin, keys, fetchHttp());
    await box.putIndex(index(2));
    expect(await box.getIndex()).toEqual(index(2));
    const id = await box.postNote(note("Meetings/2026-12-04.md"));
    expect((await box.listInbox()).map((i) => i.id)).toEqual([id]);
    expect(await box.getNote(id)).toEqual(note("Meetings/2026-12-04.md"));
    await box.deleteNote(id);
    expect(await box.listInbox()).toEqual([]);
    const pre = await fetch(`${server.origin}/v1/rooms/${keys.room}/inbox`, { method: "OPTIONS" });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe("*");
    const big = await fetch(`${server.origin}/v1/rooms/${keys.room}/inbox`, {
      method: "POST",
      headers: { Authorization: `Bearer ${keys.auth}` },
      body: fakeSealed(MAX_NOTE_BYTES + 1) as Uint8Array<ArrayBuffer>,
    });
    expect(big.status).toBe(413);
  });
});
