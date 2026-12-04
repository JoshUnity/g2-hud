import type { InboxItem, RoomMeta, RoomStore } from "./relay";

/**
 * A room store on SQLite: the storage of a Durable Object (`ctx.storage.sql`). Kept to a small structural type so
 * the tests can run it on Node's own `node:sqlite`.
 *
 * A Durable Object caps a string, BLOB or row at 8 MB, so the index (up to 25 MiB) is stored in 4 MiB chunks.
 * A note (up to 1 MiB) fits in one row.
 */

/** The part of a Durable Object's `SqlStorage` this store uses. BLOBs bind as ArrayBuffer and come back as ArrayBuffer. */
export interface SqlLike {
  exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] };
}
/** Runs `fn` in one transaction (a Durable Object's `ctx.storage.transactionSync`). */
export type Transaction = <T>(fn: () => T) => T;

export const INDEX_CHUNK_BYTES = 4 * 1024 * 1024;

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS room (id INTEGER PRIMARY KEY CHECK (id = 1), auth_hash TEXT NOT NULL, touched INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS index_chunk (seq INTEGER PRIMARY KEY, data BLOB NOT NULL)",
  "CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, at INTEGER NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL)",
  "CREATE INDEX IF NOT EXISTS inbox_at ON inbox (at)",
];

function bytesOf(value: unknown): Uint8Array {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (value instanceof Uint8Array) return value;
  throw new TypeError("Expected a BLOB.");
}

/** A copy of `bytes[start, end)` as its own ArrayBuffer, the type a Durable Object binds as a BLOB. */
const bufferOf = (bytes: Uint8Array, start = 0, end = bytes.byteLength): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset + start, bytes.byteOffset + end) as ArrayBuffer;

export class SqlRoomStore implements RoomStore {
  private ready = false;

  constructor(
    private readonly sql: SqlLike,
    private readonly transaction: Transaction,
  ) {}

  private q(query: string, ...bindings: unknown[]): Record<string, unknown>[] {
    if (!this.ready) {
      for (const statement of SCHEMA) this.sql.exec(statement);
      this.ready = true;
    }
    return this.sql.exec(query, ...bindings).toArray();
  }

  /** Call after the database was deleted from outside (`ctx.storage.deleteAll()`): the tables are made again on next use. */
  reset(): void {
    this.ready = false;
  }

  meta(): RoomMeta | null {
    const row = this.q("SELECT auth_hash, touched FROM room WHERE id = 1")[0];
    return row ? { authHash: String(row.auth_hash), touched: Number(row.touched) } : null;
  }
  setMeta(meta: RoomMeta): void {
    this.q("INSERT INTO room (id, auth_hash, touched) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET auth_hash = excluded.auth_hash, touched = excluded.touched", meta.authHash, meta.touched);
  }
  index(): Uint8Array | null {
    const chunks = this.q("SELECT data FROM index_chunk ORDER BY seq").map((row) => bytesOf(row.data));
    if (chunks.length === 0) return null;
    const out = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.byteLength, 0));
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.byteLength;
    }
    return out;
  }
  putIndex(bytes: Uint8Array): void {
    this.q("SELECT 1"); // make sure the tables exist before the transaction
    this.transaction(() => {
      this.sql.exec("DELETE FROM index_chunk");
      for (let seq = 0, start = 0; start < bytes.byteLength; seq++, start += INDEX_CHUNK_BYTES) {
        this.sql.exec("INSERT INTO index_chunk (seq, data) VALUES (?, ?)", seq, bufferOf(bytes, start, Math.min(bytes.byteLength, start + INDEX_CHUNK_BYTES)));
      }
    });
  }
  inbox(): InboxItem[] {
    return this.q("SELECT id, size, at FROM inbox ORDER BY at, rowid").map((row) => ({ id: String(row.id), size: Number(row.size), at: Number(row.at) }));
  }
  inboxCount(): number {
    return Number(this.q("SELECT COUNT(*) AS n FROM inbox")[0]?.n ?? 0);
  }
  oldestNoteAt(): number | null {
    const at = this.q("SELECT MIN(at) AS at FROM inbox")[0]?.at;
    return at === null || at === undefined ? null : Number(at);
  }
  note(id: string): Uint8Array | null {
    const row = this.q("SELECT data FROM inbox WHERE id = ?", id)[0];
    return row ? bytesOf(row.data) : null;
  }
  addNote(item: InboxItem, bytes: Uint8Array): void {
    this.q("INSERT INTO inbox (id, at, size, data) VALUES (?, ?, ?, ?)", item.id, item.at, item.size, bufferOf(bytes));
  }
  deleteNote(id: string): void {
    this.q("DELETE FROM inbox WHERE id = ?", id);
  }
  dropNotesUpTo(cutoff: number): void {
    this.q("DELETE FROM inbox WHERE at <= ?", cutoff);
  }
  wipe(): void {
    this.q("SELECT 1");
    this.transaction(() => {
      for (const table of ["room", "index_chunk", "inbox"]) this.sql.exec(`DELETE FROM ${table}`);
    });
  }
}
