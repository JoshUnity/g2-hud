import type { Fetch } from "../../server/open/http";
import { CacheFile, type Tile, type TileStore } from "../../server/open/maptile";
import { log } from "../../server/log";

/**
 * The map in the page: Overpass with a mirror, and tiles kept in IndexedDB for the 7 days MapProvider allows.
 * A browser cannot set User-Agent, so nothing here tries.
 */

export const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
export const OVERPASS_MIRROR_URL = "https://maps.mail.ru/osm/tools/overpass/api/interpreter";

/** Worth trying the other server for: the server is busy, down or not reachable. A 4xx is our own mistake and the mirror would repeat it. */
const busy = (status: number): boolean => status === 429 || status >= 500;

/**
 * A fetch that sends an Overpass request to the main server and, when that fails (network error, 429 or 5xx),
 * to the mirror with the same request. Other URLs pass through.
 */
export function overpassFetch(base: Fetch): Fetch {
  return async (input, init) => {
    if (String(input) !== OVERPASS_URL) return base(input, init);
    try {
      const res = await base(input, init);
      if (!busy(res.status)) return res;
      await res.body?.cancel().catch(() => undefined);
    } catch (error) {
      // The mirror gets one try; if it fails too, its error is the one reported.
      log.warn("overpass main server failed, trying the mirror", { message: error instanceof Error ? error.message : String(error) });
    }
    return base(OVERPASS_MIRROR_URL, init);
  };
}

/** A tiny key-value store, so the tile cache can be tested without a browser database. */
export interface KeyValue {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
}

export function memoryKeyValue(): KeyValue & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return { data, get: async (k) => data.get(k), put: async (k, v) => void data.set(k, v) };
}

const DB_NAME = "g2hud-map";
const STORE_NAME = "tiles";

const request = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error("IndexedDB failed"));
  });

/** IndexedDB, opened on first use. Without it (a private window) tiles stay in memory for this visit, with a warning. */
export function indexedDbKeyValue(dbName = DB_NAME, storeName = STORE_NAME, what = "map cache"): KeyValue {
  let db: Promise<IDBDatabase> | null = null;
  const fallback = memoryKeyValue();
  let broken = false;
  const open = (): Promise<IDBDatabase> => {
    db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(storeName);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("IndexedDB did not open"));
    });
    return db;
  };
  const guard = async <T>(fn: (store: IDBObjectStore, mode: IDBTransactionMode) => Promise<T>, mode: IDBTransactionMode, back: () => Promise<T>): Promise<T> => {
    if (broken) return back();
    try {
      const d = await open();
      return await fn(d.transaction(storeName, mode).objectStore(storeName), mode);
    } catch (error) {
      broken = true;
      log.warn(`${what} in memory only: IndexedDB is not available`, { message: error instanceof Error ? error.message : String(error) });
      return back();
    }
  };
  return {
    get: (key) => guard((s) => request(s.get(key)), "readonly", () => fallback.get(key)),
    put: (key, value) => guard(async (s) => void (await request(s.put(value, key))), "readwrite", () => fallback.put(key, value)),
  };
}

/** The tile store of the page: the same keys as the server's disk cache ("map-<tile>"), the same file format. */
export function browserTileStore(kv: KeyValue = indexedDbKeyValue()): TileStore {
  const name = (key: string): string => `map-${key}`;
  return {
    async read(key) {
      const parsed = CacheFile.safeParse(await kv.get(name(key)));
      // Version 1 has no street names, as on the server.
      return parsed.success ? ({ ...parsed.data.tile, named: parsed.data.version === 2 } as Tile) : null;
    },
    async write(key, tile) {
      try {
        await kv.put(name(key), { version: 2, tile });
      } catch (error) {
        log.warn("map cache not written", { key, error: String(error) });
      }
    },
  };
}
