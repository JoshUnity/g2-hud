import { z } from "zod";
import { AircraftService, parseAdsbx, type AircraftProvider, type Centre, type Plane } from "../../server/open/aircraft";
import { getJson, HttpError, type Fetch } from "../../server/open/http";
import type { AircraftSettings } from "./settings";

/**
 * Aircraft providers for the store build: services that allow calls from a browser, with the user's own key.
 * Each answers with the same `Plane` the Mac server's providers make (feet, knots, feet per minute).
 * The shapes below come from each service's documentation; see test/fixtures/store/.
 */

/** The least time between two requests, per provider. These services bill by the call, so 10 s while the app is live. */
export const AIRCRAFT_INTERVAL_MS = { fr24: 10_000, "adsbx-rapidapi": 10_000, airlabs: 10_000, "airplanes-live": 10_000 } as const satisfies Record<AircraftSettings["provider"], number>;

/** What `Osint.aircraftSource` says for each provider (at most 24 characters). */
export const SOURCE_NAMES = { fr24: "flightradar24", "adsbx-rapidapi": "adsbexchange", airlabs: "airlabs", "airplanes-live": "airplanes.live" } as const satisfies Record<AircraftSettings["provider"], string>;

const KM_PER_NM = 1.852;
const M_TO_FT = 3.28084;
const MS_TO_FPM = 196.8504;
const EMERGENCY_SQUAWKS = new Set(["7500", "7600", "7700"]);
const fix = (n: number): string => n.toFixed(4);

/** A box round `c`, `nm` nautical miles each way. */
export function boxAround(c: Centre, nm: number): { north: number; south: number; west: number; east: number } {
  const km = nm * KM_PER_NM;
  const dLat = km / 110.54;
  const dLon = km / (111.32 * Math.max(0.1, Math.cos((c.lat * Math.PI) / 180)));
  return {
    north: Math.min(90, c.lat + dLat),
    south: Math.max(-90, c.lat - dLat),
    west: Math.max(-180, c.lon - dLon),
    east: Math.min(180, c.lon + dLon),
  };
}

// ---- Flightradar24 -------------------------------------------------------------------

export const FR24_ORIGIN = "https://fr24api.flightradar24.com";
const Fr24Record = z.object({
  fr24_id: z.string().min(1),
  hex: z.string().regex(/^[0-9a-fA-F]{6}$/).nullish().catch(null),
  callsign: z.string().nullish().catch(null),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  /** Feet. */
  alt: z.number().nullish().catch(null),
  /** Knots. */
  gspeed: z.number().nullish().catch(null),
  /** Feet per minute. */
  vspeed: z.number().nullish().catch(null),
  track: z.number().nullish().catch(null),
  squawk: z.string().nullish().catch(null),
});

/** Turns a `live/flight-positions/light` answer into planes. Aircraft on the ground are left out. */
export function parseFr24(raw: unknown, report = { dropped: 0 }): Plane[] {
  const body = z.object({ data: z.array(z.unknown()) }).parse(raw);
  return body.data.flatMap((entry) => {
    const r = Fr24Record.safeParse(entry);
    if (!r.success) {
      report.dropped++;
      return [];
    }
    const a = r.data;
    if ((a.alt ?? 0) <= 0 && (a.gspeed ?? 0) <= 50) return [];
    return [
      {
        id: (a.hex ?? a.fr24_id).toLowerCase(),
        callsign: a.callsign?.trim() || null,
        lat: a.lat,
        lon: a.lon,
        altitude_ft: a.alt ?? null,
        ...(a.vspeed != null ? { vrate: a.vspeed } : {}),
        track: a.track ?? null,
        speed_kt: a.gspeed ?? null,
        emergency: a.squawk != null && EMERGENCY_SQUAWKS.has(a.squawk),
      },
    ];
  });
}

export function flightradar24(fetchFn: Fetch, key: string): AircraftProvider {
  return {
    name: SOURCE_NAMES.fr24,
    minIntervalMs: AIRCRAFT_INTERVAL_MS.fr24,
    async fetchAircraft(centre, radiusNm) {
      const b = boxAround(centre, radiusNm);
      const bounds = [b.north, b.south, b.west, b.east].map(fix).join(",");
      const url = `${FR24_ORIGIN}/api/live/flight-positions/light?bounds=${bounds}`;
      return parseFr24(await getJson(fetchFn, url, { headers: { Authorization: `Bearer ${key}`, "Accept-Version": "v1" }, timeoutMs: 10_000 }));
    },
  };
}

// ---- ADS-B Exchange on RapidAPI ------------------------------------------------------

export const ADSBX_HOST = "adsbexchange-com1.p.rapidapi.com";
export const ADSBX_ORIGIN = `https://${ADSBX_HOST}`;

/** The v2 format the Mac server already parses; the aircraft list can be missing when nothing is in range. */
export function adsbxRapid(fetchFn: Fetch, key: string): AircraftProvider {
  return {
    name: SOURCE_NAMES["adsbx-rapidapi"],
    minIntervalMs: AIRCRAFT_INTERVAL_MS["adsbx-rapidapi"],
    async fetchAircraft(centre, radiusNm) {
      // The service allows up to 250 nm.
      const url = `${ADSBX_ORIGIN}/v2/lat/${fix(centre.lat)}/lon/${fix(centre.lon)}/dist/${Math.min(250, Math.round(radiusNm))}/`;
      return parseAdsbx(await getJson(fetchFn, url, { headers: { "x-rapidapi-key": key, "x-rapidapi-host": ADSBX_HOST }, timeoutMs: 10_000 }));
    },
  };
}

// ---- AirLabs --------------------------------------------------------------------------

export const AIRLABS_ORIGIN = "https://airlabs.co";
const AirlabsRecord = z.object({
  hex: z.string().regex(/^[0-9a-fA-F]{6}$/),
  reg_number: z.string().nullish().catch(null),
  flight_icao: z.string().nullish().catch(null),
  flight_iata: z.string().nullish().catch(null),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  /** Metres. */
  alt: z.number().nullish().catch(null),
  /** Degrees. */
  dir: z.number().nullish().catch(null),
  /** Kilometres per hour. */
  speed: z.number().nullish().catch(null),
  /** Metres per second. */
  v_speed: z.number().nullish().catch(null),
  squawk: z.string().nullish().catch(null),
});
const AirlabsAnswer = z.union([
  z.array(z.unknown()),
  z.object({ response: z.array(z.unknown()).optional(), error: z.object({ code: z.string().optional(), message: z.string().optional() }).optional() }),
]);

/** AirLabs answers 200 with an `error` object for a bad key or a used-up quota; this gives them the HTTP status they stand for. */
export function airlabsErrorStatus(code: string | undefined): number {
  if (code === "unknown_api_key" || code === "expired_api_key" || code === "invalid_api_key") return 401;
  if (code?.endsWith("limit_exceeded")) return 429;
  return 502;
}

export function parseAirlabs(raw: unknown, report = { dropped: 0 }): Plane[] {
  const body = AirlabsAnswer.parse(raw);
  if (!Array.isArray(body) && body.error) throw new HttpError(airlabsErrorStatus(body.error.code), `AirLabs: ${body.error.code ?? "error"}`);
  const list = Array.isArray(body) ? body : (body.response ?? []);
  return list.flatMap((entry) => {
    const r = AirlabsRecord.safeParse(entry);
    if (!r.success) {
      report.dropped++;
      return [];
    }
    const a = r.data;
    return [
      {
        id: a.hex.toLowerCase(),
        callsign: a.flight_icao?.trim() || a.flight_iata?.trim() || a.reg_number?.trim() || null,
        lat: a.lat,
        lon: a.lng,
        altitude_ft: a.alt == null ? null : Math.round(a.alt * M_TO_FT),
        ...(a.v_speed != null ? { vrate: Math.round(a.v_speed * MS_TO_FPM) } : {}),
        track: a.dir ?? null,
        speed_kt: a.speed == null ? null : Math.round(a.speed / KM_PER_NM),
        emergency: a.squawk != null && EMERGENCY_SQUAWKS.has(a.squawk),
      },
    ];
  });
}

export function airlabs(fetchFn: Fetch, key: string): AircraftProvider {
  return {
    name: SOURCE_NAMES.airlabs,
    minIntervalMs: AIRCRAFT_INTERVAL_MS.airlabs,
    async fetchAircraft(centre, radiusNm) {
      const b = boxAround(centre, radiusNm);
      // bbox: south-west latitude and longitude, then north-east.
      const q = new URLSearchParams({
        api_key: key,
        bbox: [b.south, b.west, b.north, b.east].map(fix).join(","),
        _fields: "hex,reg_number,flight_icao,flight_iata,lat,lng,alt,dir,speed,v_speed,squawk",
      });
      return parseAirlabs(await getJson(fetchFn, `${AIRLABS_ORIGIN}/api/v9/flights?${q}`, { timeoutMs: 10_000 }));
    },
  };
}

// ---- airplanes.live ---------------------------------------------------------------------

export const AIRPLANES_LIVE_ORIGIN = "https://api.airplanes.live";
/**
 * HOW THE KEY IS SENT: the raw key in the `X-API-Key` header, never in the URL.
 * Source: the CORS preflight of api.airplanes.live, checked 13 Dec 2026. It answers
 * `access-control-allow-headers: X-API-Key` and nothing else, so a browser or WebView can send no other
 * credential header ("Authorization" would fail the preflight). A GET with no key answers 403.
 * The answer format is the same v2 format as ADS-B Exchange, so the parser is shared.
 * A refused key (401/403) and a used-up quota (402/429) reach the user through describeError.
 */
export const AIRPLANES_LIVE_KEY_HEADER = "X-API-Key";
export const airplanesLiveKeyValue = (key: string): string => key.trim();

export function airplanesLive(fetchFn: Fetch, key: string): AircraftProvider {
  return {
    name: SOURCE_NAMES["airplanes-live"],
    minIntervalMs: AIRCRAFT_INTERVAL_MS["airplanes-live"],
    async fetchAircraft(centre, radiusNm) {
      // The service allows up to 250 nm.
      const url = `${AIRPLANES_LIVE_ORIGIN}/v2/point/${fix(centre.lat)}/${fix(centre.lon)}/${Math.min(250, Math.round(radiusNm))}`;
      return parseAdsbx(await getJson(fetchFn, url, { headers: { [AIRPLANES_LIVE_KEY_HEADER]: airplanesLiveKeyValue(key) }, timeoutMs: 10_000 }));
    },
  };
}

// ---- Choosing -------------------------------------------------------------------------

export function aircraftProvider(settings: AircraftSettings, fetchFn: Fetch): AircraftProvider {
  const key = settings.key.trim();
  switch (settings.provider) {
    case "fr24":
      return flightradar24(fetchFn, key);
    case "adsbx-rapidapi":
      return adsbxRapid(fetchFn, key);
    case "airlabs":
      return airlabs(fetchFn, key);
    case "airplanes-live":
      return airplanesLive(fetchFn, key);
  }
}

/** The service with one provider, paced by the provider's own gap. */
export const aircraftService = (provider: AircraftProvider | null, now: () => number): AircraftService => new AircraftService(provider ? [provider] : [], now);
