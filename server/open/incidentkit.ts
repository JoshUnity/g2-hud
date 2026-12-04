import { metresBetween } from "../../src/core/geo";
import type { Osint } from "../../src/core/protocol";

/** The incident types and the pick of items for a position. No Node API: the store build shares this file. */

export type Item = Osint["items"][number];
export type Pos = { lat: number; lon: number };

/** Where incidents come from. One implementation for now: NDW, in the Netherlands. */
export interface IncidentProvider {
  readonly name: string;
  /** The least time between two downloads. */
  readonly minIntervalMs: number;
  /** True when this provider has data for the position. Outside, the feed says "no data source". */
  covers(pos: Pos): boolean;
  /** Items within `keepM` of `pos` that are valid at `now` (ms). */
  load(pos: Pos, now: number, keepM: number): Promise<Item[]>;
}

/** An empty provider: the interface is ready, nothing is covered. */
export const noIncidents: IncidentProvider = {
  name: "none",
  minIntervalMs: Infinity,
  covers: () => false,
  load: async () => [],
};

/** The items to show for a position: within `radiusM`, most severe then nearest first, at most 40. */
export function itemsNear(items: Item[], me: Pos, radiusM: number): Item[] {
  const metres = (i: Item) => (i.lat !== null && i.lon !== null ? metresBetween(me, { lat: i.lat, lon: i.lon }) : 1e9);
  return items
    .filter((i) => metres(i) <= radiusM)
    .sort((a, b) => b.severity - a.severity || metres(a) - metres(b))
    .slice(0, 40);
}
