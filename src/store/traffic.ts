import { z } from "zod";
import { nearestOnPath, type LL } from "../../server/open/geo";
import { getJson, type Fetch } from "../../server/open/http";
import type { IncidentProvider, Item, Pos } from "../../server/open/incidentkit";

/**
 * Incidents for Around from TomTom Traffic "incidentDetails" (version 5), with the user's key.
 * Items have the shape the Mac server's NDW feed makes. The street name is added later by the feed,
 * from the map tile (titleWithStreet), so a title here is only the kind.
 */

export const TOMTOM_ORIGIN = "https://api.tomtom.com";
/** Incidents change slowly and the free plan counts calls: one load every 3 minutes. */
export const TOMTOM_INTERVAL_MS = 3 * 60_000;
/** iconCategory values worth a glance on a lens. Jams, fog, rain and wind are left out. */
const CATEGORIES = "1,3,5,7,8,9,11,14";
const FIELDS = "{incidents{type,geometry{type,coordinates},properties{id,iconCategory,magnitudeOfDelay,endTime,probabilityOfOccurrence,events{description}}}}";

const Incident = z.object({
  geometry: z.object({ type: z.string(), coordinates: z.unknown() }),
  properties: z.object({
    id: z.string().min(1),
    iconCategory: z.number().int(),
    magnitudeOfDelay: z.number().int().optional().catch(undefined),
    endTime: z.string().nullish().catch(null),
    probabilityOfOccurrence: z.string().nullish().catch(null),
    events: z.array(z.object({ description: z.string().optional() })).optional().catch(undefined),
  }),
});
const Answer = z.object({ incidents: z.array(z.unknown()).default([]) });
const Pair = z.tuple([z.number(), z.number()]);

/** GeoJSON is [lon, lat]; the app wants [lat, lon]. */
function paths(geometry: { type: string; coordinates: unknown }): LL[][] {
  const toLL = (p: [number, number]): LL => [p[1], p[0]];
  if (geometry.type === "Point") {
    const p = Pair.safeParse(geometry.coordinates);
    return p.success ? [[toLL(p.data)]] : [];
  }
  if (geometry.type === "LineString") {
    const line = z.array(Pair).min(2).safeParse(geometry.coordinates);
    return line.success ? [line.data.map(toLL)] : [];
  }
  if (geometry.type === "MultiLineString") {
    const lines = z.array(z.array(Pair).min(2)).safeParse(geometry.coordinates);
    return lines.success ? lines.data.map((l) => l.map(toLL)) : [];
  }
  return [];
}

const cap = (n: number): number => Math.min(3, n);

/** What a TomTom iconCategory means here. Severity 0-3 as for NDW. */
function meaning(category: number, major: boolean, closed: boolean): { kind: string; severity: number; title: string } | null {
  const bump = major ? 1 : 0;
  switch (category) {
    case 1:
      return { kind: "collision", severity: 3, title: "Accident" };
    case 8:
      return { kind: "closure", severity: cap(2 + bump), title: "Road closed" };
    case 7:
      return { kind: "lanes", severity: cap(1 + bump), title: "Lane closed" };
    case 9:
      return closed ? { kind: "roadworks", severity: 2, title: "Road closed for roadworks" } : { kind: "roadworks", severity: cap(1 + bump), title: "Roadworks" };
    case 14:
      return { kind: "breakdown", severity: cap(1 + bump), title: "Broken-down vehicle" };
    case 3:
      return { kind: "obstruction", severity: cap(1 + bump), title: "Dangerous conditions" };
    case 5:
      return { kind: "obstruction", severity: cap(1 + bump), title: "Ice on the road" };
    case 11:
      return { kind: "obstruction", severity: cap(1 + bump), title: "Flooding" };
    default:
      return null;
  }
}

/** Turns an incidentDetails answer into items within `keepM` of `pos`. A bad record is dropped on its own; a bad answer throws. */
export function parseTomtom(raw: unknown, pos: Pos, now: number, keepM: number, report = { dropped: 0 }): Item[] {
  const items: Item[] = [];
  for (const entry of Answer.parse(raw).incidents) {
    const parsed = Incident.safeParse(entry);
    if (!parsed.success) {
      report.dropped++;
      continue;
    }
    const { geometry, properties: p } = parsed.data;
    const end = Date.parse(p.endTime ?? "");
    if (!Number.isNaN(end) && end < now) continue;
    if (p.probabilityOfOccurrence && p.probabilityOfOccurrence !== "certain" && p.probabilityOfOccurrence !== "probable") continue;
    const closed = (p.events ?? []).some((e) => /closed/i.test(e.description ?? ""));
    const what = meaning(p.iconCategory, p.magnitudeOfDelay === 3, closed);
    const lines = paths(geometry);
    if (!what || !lines.length) continue;
    let best: { m: number; at: LL } | null = null;
    for (const line of lines) {
      const hit = nearestOnPath(pos, line);
      if (hit && (!best || hit.m < best.m)) best = hit;
    }
    if (!best || best.m > keepM) continue;
    items.push({
      id: `tomtom:${p.id}`,
      ...what,
      lat: Math.round(best.at[0] * 1e6) / 1e6,
      lon: Math.round(best.at[1] * 1e6) / 1e6,
      area: null,
      // A single point is not a line.
      lines: lines.filter((l) => l.length >= 2).slice(0, 8).map((l) => l.slice(0, 64)),
    });
  }
  return items;
}

/** The URL of one request: a box of `keepM` metres round `pos` (far under the 10,000 km2 limit). */
export function incidentsUrl(key: string, pos: Pos, keepM: number): string {
  const dLat = keepM / 110_540;
  const dLon = keepM / (111_320 * Math.max(0.1, Math.cos((pos.lat * Math.PI) / 180)));
  const bbox = [pos.lon - dLon, pos.lat - dLat, pos.lon + dLon, pos.lat + dLat].map((n) => n.toFixed(5)).join(",");
  const q = new URLSearchParams({ key, bbox, fields: FIELDS, language: "en-GB", timeValidityFilter: "present", categoryFilter: CATEGORIES });
  return `${TOMTOM_ORIGIN}/traffic/services/5/incidentDetails?${q}`;
}

export function tomtom(fetchFn: Fetch, key: string): IncidentProvider {
  return {
    name: "tomtom",
    minIntervalMs: TOMTOM_INTERVAL_MS,
    covers: () => true,
    async load(pos, now, keepM) {
      return parseTomtom(await getJson(fetchFn, incidentsUrl(key, pos, keepM), { timeoutMs: 15_000 }), pos, now, keepM);
    },
  };
}
