import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { log } from "../log";
import { CacheFile, type Tile, type TileStore } from "./maptile";

/**
 * The map from OpenStreetMap through Overpass, for the Mac server. Everything but the disk cache is in maptile.ts,
 * which the store build shares; it is re-exported here so imports of "./map" keep working.
 */
export * from "./maptile";

// ---- Disk cache ---------------------------------------------------------------

export class TileCache implements TileStore {
  constructor(private readonly dir: string) {}

  private file(key: string): string {
    return join(this.dir, `map-${key}.json`);
  }

  /** A cached tile of any age, or null when there is none or the file is bad. */
  async read(key: string): Promise<Tile | null> {
    let text: string;
    try {
      text = await readFile(this.file(key), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") log.warn("map cache unreadable", { key, error: String(error) });
      return null;
    }
    try {
      const parsed = CacheFile.safeParse(JSON.parse(text));
      // Version 1 files have no street names.
      if (parsed.success) return { ...parsed.data.tile, named: parsed.data.version === 2 } as Tile;
      log.warn("map cache file ignored", { key, reason: "does not match the format" });
    } catch (error) {
      log.warn("map cache file ignored", { key, reason: String(error) });
    }
    return null;
  }

  async write(key: string, tile: Tile): Promise<void> {
    try {
      await mkdir(this.dir, { recursive: true });
      // Write beside the file, then rename, so a crash never leaves half a file.
      const tmp = `${this.file(key)}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify({ version: 2, tile }));
      await rename(tmp, this.file(key));
    } catch (error) {
      log.warn("map cache not written", { key, error: String(error) });
    }
  }
}

