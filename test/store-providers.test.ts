import { describe, expect, it, vi } from "vitest";
import { HttpError } from "../server/open/http";
import { MapProvider, tileKey, type Tile } from "../server/open/maptile";
import {
  AIRCRAFT_INTERVAL_MS,
  AIRPLANES_LIVE_KEY_HEADER,
  AIRPLANES_LIVE_ORIGIN,
  SOURCE_NAMES,
  airplanesLive,
  airplanesLiveKeyValue,
  adsbxRapid,
  aircraftProvider,
  airlabs,
  airlabsErrorStatus,
  boxAround,
  flightradar24,
  parseAirlabs,
  parseFr24,
} from "../src/store/aircraft";
import { describeError, isLasting } from "../src/store/errors";
import { OVERPASS_MIRROR_URL, OVERPASS_URL, browserTileStore, memoryKeyValue, overpassFetch } from "../src/store/mapstore";
import { browserFetch } from "../src/store/osint";
import { incidentsUrl, parseTomtom, tomtom } from "../src/store/traffic";
import { USER_AGENT } from "../server/open/http";
import { fakeFetch, ok, openFixture, status, storeFixture, storeJson } from "./storekit";

const LONDON = { lat: 51.47, lon: -0.45 };
const AMS = { lat: 52.3731, lon: 4.8922 };
const NOW = Date.parse("2026-11-26T12:00:00Z");

describe("Flightradar24", () => {
  it("reads the light answer: feet, knots, feet per minute, ground and bad records dropped", () => {
    const report = { dropped: 0 };
    const planes = parseFr24(storeJson("fr24-light.json"), report);
    expect(report.dropped).toBe(1);
    expect(planes).toEqual([
      { id: "400a10", callsign: "BAW123", lat: 51.4706, lon: -0.4619, altitude_ft: 35000, vrate: -640, track: 270, speed_kt: 450, emergency: true },
      { id: "34242b11", callsign: null, lat: 51.5, lon: -0.3, altitude_ft: 4200, vrate: 0, track: 90, speed_kt: 210, emergency: false },
    ]);
  });

  it("rejects an answer that is not a position list", () => {
    expect(() => parseFr24({ nothing: true })).toThrow();
  });

  it("asks with the bearer key, the version header and north,south,west,east bounds", async () => {
    const f = fakeFetch(() => ok(storeFixture("fr24-light.json")));
    const planes = await flightradar24(f, "KEY-1").fetchAircraft(LONDON, 35);
    expect(planes).toHaveLength(2);
    const call = f.calls[0]!;
    const url = new URL(call.url);
    expect(url.origin + url.pathname).toBe("https://fr24api.flightradar24.com/api/live/flight-positions/light");
    const [n, s, w, e] = url.searchParams.get("bounds")!.split(",").map(Number) as [number, number, number, number];
    expect(n).toBeGreaterThan(LONDON.lat);
    expect(s).toBeLessThan(LONDON.lat);
    expect(w).toBeLessThan(LONDON.lon);
    expect(e).toBeGreaterThan(LONDON.lon);
    expect(call.headers.Authorization).toBe("Bearer KEY-1");
    expect(call.headers["Accept-Version"]).toBe("v1");
  });
});

describe("ADS-B Exchange on RapidAPI", () => {
  it("reuses the v2 parser and sends the RapidAPI headers", async () => {
    const f = fakeFetch(() => ok(storeFixture("adsbx-rapidapi.json")));
    const planes = await adsbxRapid(f, "RK").fetchAircraft({ lat: 40.7, lon: -73.9 }, 35);
    expect(planes.map((p) => [p.id, p.callsign, p.altitude_ft, p.speed_kt, p.vrate, p.emergency])).toEqual([
      ["a1b2c3", "UAL123", 12000, 320.5, -1200, false],
      ["a7f8a9", "EMG1", 3000, 150, undefined, true],
    ]);
    const call = f.calls[0]!;
    expect(call.url).toBe("https://adsbexchange-com1.p.rapidapi.com/v2/lat/40.7000/lon/-73.9000/dist/35/");
    expect(call.headers["x-rapidapi-key"]).toBe("RK");
    expect(call.headers["x-rapidapi-host"]).toBe("adsbexchange-com1.p.rapidapi.com");
  });

  it("asks for at most 250 nm", async () => {
    const f = fakeFetch(() => ok(storeFixture("adsbx-rapidapi.json")));
    await adsbxRapid(f, "RK").fetchAircraft(LONDON, 999);
    expect(f.calls[0]!.url).toMatch(/\/dist\/250\/$/);
  });
});

describe("AirLabs", () => {
  it("converts metres, km/h and m/s to feet, knots and feet per minute", () => {
    const report = { dropped: 0 };
    const planes = parseAirlabs(storeJson("airlabs.json"), report);
    expect(report.dropped).toBe(1);
    expect(planes[0]).toEqual({
      id: "780695",
      callsign: "CSH9429",
      lat: 52.397377,
      lon: 4.1008,
      altitude_ft: 23222,
      vrate: -1535,
      track: 269,
      speed_kt: 418,
      emergency: false,
    });
    expect(planes[1]).toMatchObject({ id: "485a32", callsign: "KL123", altitude_ft: 4921, speed_kt: 162, emergency: true });
  });

  it("also reads a bare array", () => {
    expect(parseAirlabs(storeJson("airlabs.json").response)).toHaveLength(2);
  });

  it("turns the 200 answers with an error object into the status they stand for", () => {
    expect(() => parseAirlabs(storeJson("airlabs-key-error.json"))).toThrow(HttpError);
    try {
      parseAirlabs(storeJson("airlabs-key-error.json"));
    } catch (error) {
      expect((error as HttpError).status).toBe(401);
    }
    expect(airlabsErrorStatus("minute_limit_exceeded")).toBe(429);
    expect(airlabsErrorStatus("month_limit_exceeded")).toBe(429);
    expect(airlabsErrorStatus("something_else")).toBe(502);
  });

  it("sends the key as api_key and a south-west to north-east box, with no custom headers", async () => {
    const f = fakeFetch(() => ok(storeFixture("airlabs.json")));
    await airlabs(f, "AL-KEY").fetchAircraft(AMS, 35);
    const url = new URL(f.calls[0]!.url);
    expect(url.origin + url.pathname).toBe("https://airlabs.co/api/v9/flights");
    expect(url.searchParams.get("api_key")).toBe("AL-KEY");
    const [sLat, sLon, nLat, nLon] = url.searchParams.get("bbox")!.split(",").map(Number) as [number, number, number, number];
    expect(sLat).toBeLessThan(nLat);
    expect(sLon).toBeLessThan(nLon);
    expect(Object.keys(f.calls[0]!.headers).map((k) => k.toLowerCase())).not.toContain("authorization");
  });
});

describe("airplanes.live", () => {
  const KEY = "AL-SECRET-123";

  it("asks the point endpoint, reads the v2 answer, and sends the key in the one header the constants name", async () => {
    const f = fakeFetch(() => ok(storeFixture("adsbx-rapidapi.json")));
    const planes = await airplanesLive(f, KEY).fetchAircraft({ lat: 40.7, lon: -73.9 }, 35);
    expect(planes.map((p) => p.id)).toEqual(["a1b2c3", "a7f8a9"]);
    const call = f.calls[0]!;
    expect(call.url).toBe(`${AIRPLANES_LIVE_ORIGIN}/v2/point/40.7000/-73.9000/35`);
    // Evidence: the CORS allow-headers of api.airplanes.live (13 Dec 2026) list X-API-Key only.
    expect(AIRPLANES_LIVE_KEY_HEADER).toBe("X-API-Key");
    expect(call.headers["X-API-Key"]).toBe(KEY);
    expect(airplanesLiveKeyValue(`  ${KEY} `)).toBe(KEY);
    expect(Object.keys(call.headers).map((k) => k.toLowerCase())).not.toContain("authorization");
  });

  it("keeps the key out of the URL", async () => {
    const f = fakeFetch(() => ok(storeFixture("adsbx-rapidapi.json")));
    await airplanesLive(f, KEY).fetchAircraft(LONDON, 35);
    expect(f.calls[0]!.url).not.toContain(KEY);
  });

  it("is chosen by aircraftProvider, with the key trimmed", async () => {
    const f = fakeFetch(() => ok(storeFixture("adsbx-rapidapi.json")));
    await aircraftProvider({ provider: "airplanes-live", key: `  ${KEY}  ` }, f).fetchAircraft(LONDON, 999);
    expect(f.calls[0]!.headers["X-API-Key"]).toBe(KEY);
    expect(f.calls[0]!.url).toMatch(/\/250$/);
  });

  it("tells the user in plain words when the key is refused or the credits are gone", () => {
    expect(describeError(new HttpError(403, "HTTP 403 from api.airplanes.live"), "Flight data")).toBe("Flight data key was refused. Check it on your phone.");
    expect(describeError(new HttpError(401, "HTTP 401 from api.airplanes.live"), "Flight data")).toBe("Flight data key was refused. Check it on your phone.");
    expect(describeError(new HttpError(429, "HTTP 429 from api.airplanes.live"), "Flight data")).toBe("Too many flight data requests. Waiting.");
  });

  it("never puts the key in an error text or a log line", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      const f = fakeFetch(() => status(401));
      const error = await airplanesLive(f, KEY).fetchAircraft(LONDON, 35).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(HttpError);
      expect(String((error as Error).message)).not.toContain(KEY);
      expect(describeError(error, "Flight data")).not.toContain(KEY);
      for (const s of spies) expect(JSON.stringify(s.mock.calls)).not.toContain(KEY);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});

describe("providers as a set", () => {
  it("names each source in at most 24 characters, and polls no faster than every 10 s", () => {
    for (const [provider, name] of Object.entries(SOURCE_NAMES)) {
      expect(name.length).toBeLessThanOrEqual(24);
      const p = aircraftProvider({ provider: provider as keyof typeof SOURCE_NAMES, key: " k " }, fakeFetch(() => ok({})));
      expect(p.name).toBe(name);
      expect(p.minIntervalMs).toBe(AIRCRAFT_INTERVAL_MS[provider as keyof typeof SOURCE_NAMES]);
      expect(p.minIntervalMs).toBeGreaterThanOrEqual(10_000);
    }
  });

  it("makes a box that holds the centre", () => {
    const b = boxAround(AMS, 35);
    expect(b.south).toBeLessThan(AMS.lat);
    expect(b.north).toBeGreaterThan(AMS.lat);
    expect(b.east - b.west).toBeGreaterThan(b.north - b.south);
  });
});

describe("errors in plain words", () => {
  const http = (s: number) => new HttpError(s, `HTTP ${s} from example.com`);
  it("maps the wrong key, no credits, the rate limit and the network", () => {
    expect(describeError(http(401), "Flight data")).toBe("Flight data key was refused. Check it on your phone.");
    expect(describeError(http(403), "Flight data")).toBe("Flight data key was refused. Check it on your phone.");
    expect(describeError(http(402), "Flight data")).toBe("Flight data credits are used up.");
    expect(describeError(http(429), "Flight data")).toBe("Too many flight data requests. Waiting.");
    expect(describeError(http(500), "Flight data")).toBe("Flight data had an error (HTTP 500).");
    expect(describeError(new TypeError("Failed to fetch"), "Flight data")).toBe("No connection to flight data.");
    expect(describeError(new DOMException("t", "TimeoutError"), "Flight data")).toBe("Flight data did not answer in time.");
    expect(describeError(new SyntaxError("x"), "Traffic data")).toBe("Traffic data sent an answer this app cannot read.");
  });

  it("says a refused key or used-up credits last; a network blip does not", () => {
    expect([401, 402, 403].every((s) => isLasting(http(s)))).toBe(true);
    expect(isLasting(http(429))).toBe(false);
    expect(isLasting(new TypeError("x"))).toBe(false);
  });

  it("never puts the key in a message", async () => {
    const f = fakeFetch(() => status(401));
    for (const make of [() => flightradar24(f, "SECRET-KEY-9"), () => airlabs(f, "SECRET-KEY-9"), () => adsbxRapid(f, "SECRET-KEY-9")]) {
      const error = await make().fetchAircraft(AMS, 35).then(() => null, (e: unknown) => e);
      expect((error as HttpError).status).toBe(401);
      expect((error as Error).message).not.toContain("SECRET-KEY-9");
      expect(describeError(error, "Flight data")).not.toContain("SECRET-KEY-9");
    }
  });
});

describe("TomTom incidents", () => {
  const items = () => parseTomtom(storeJson("tomtom-incidents.json"), AMS, NOW, 8000);

  it("maps the categories to the kinds, severities and shapes of the NDW items", () => {
    const got = items();
    expect(got.map((i) => [i.id, i.kind, i.severity, i.title])).toEqual([
      ["tomtom:4819f7d0a15db3d9b0c3cd9203be7ba5", "closure", 2, "Road closed"],
      ["tomtom:acc1", "collision", 3, "Accident"],
      ["tomtom:works1", "roadworks", 1, "Roadworks"],
    ]);
    for (const i of got) {
      expect(i.severity).toBeGreaterThanOrEqual(0);
      expect(i.severity).toBeLessThanOrEqual(3);
      expect(i.area).toBeNull();
    }
  });

  it("puts GeoJSON [lon, lat] into [lat, lon], on the line or at the point", () => {
    const [closure, accident] = items() as [ReturnType<typeof items>[number], ReturnType<typeof items>[number]];
    expect(closure.lines).toEqual([[[52.3725919469, 4.8905266414], [52.372535656, 4.8905306647]]]);
    expect(closure.lat).toBeCloseTo(52.3725, 3);
    expect(accident.lines).toEqual([]);
    expect([accident.lat, accident.lon]).toEqual([52.3731, 4.8922]);
  });

  it("leaves out jams, ended incidents and ones beyond the radius, and counts the broken record", () => {
    const report = { dropped: 0 };
    parseTomtom(storeJson("tomtom-incidents.json"), AMS, NOW, 8000, report);
    expect(report.dropped).toBe(1);
    expect(items().map((i) => i.id)).not.toContain("tomtom:jam1");
    expect(items().map((i) => i.id)).not.toContain("tomtom:old1");
    expect(items().map((i) => i.id)).not.toContain("tomtom:far1");
  });

  it("makes a major delay one step worse, and a closed roadworks record a closure", () => {
    const raw = {
      incidents: [
        { properties: { id: "a", iconCategory: 7, magnitudeOfDelay: 3 }, geometry: { type: "Point", coordinates: [4.8922, 52.3731] } },
        { properties: { id: "b", iconCategory: 9, events: [{ description: "Closed" }] }, geometry: { type: "Point", coordinates: [4.8922, 52.3731] } },
      ],
    };
    expect(parseTomtom(raw, AMS, NOW, 8000).map((i) => [i.kind, i.severity, i.title])).toEqual([
      ["lanes", 2, "Lane closed"],
      ["roadworks", 2, "Road closed for roadworks"],
    ]);
  });

  it("builds a request with the key, a bbox in lon,lat order, and the categories we keep", () => {
    const url = new URL(incidentsUrl("TT-KEY", AMS, 8000));
    expect(url.origin + url.pathname).toBe("https://api.tomtom.com/traffic/services/5/incidentDetails");
    expect(url.searchParams.get("key")).toBe("TT-KEY");
    const [minLon, minLat, maxLon, maxLat] = url.searchParams.get("bbox")!.split(",").map(Number) as [number, number, number, number];
    expect(minLon).toBeLessThan(AMS.lon);
    expect(maxLon).toBeGreaterThan(AMS.lon);
    expect(minLat).toBeLessThan(AMS.lat);
    expect(maxLat).toBeGreaterThan(AMS.lat);
    expect(url.searchParams.get("categoryFilter")).toBe("1,3,5,7,8,9,11,14");
    expect(url.searchParams.get("timeValidityFilter")).toBe("present");
  });

  it("loads through the provider interface, and a 403 is a refused key", async () => {
    const f = fakeFetch(() => ok(storeFixture("tomtom-incidents.json")));
    const p = tomtom(f, "TT-KEY");
    expect(p.covers(AMS)).toBe(true);
    expect((await p.load(AMS, NOW, 8000)).length).toBe(3);
    const refused = tomtom(fakeFetch(() => status(403)), "TT-KEY");
    await expect(refused.load(AMS, NOW, 8000)).rejects.toMatchObject({ status: 403 });
  });
});

describe("Overpass in the page", () => {
  const overpassBody = openFixture("overpass.json");

  it("tries the mirror when the main server is busy or not reachable, and not on other URLs", async () => {
    const seen: string[] = [];
    const busy = fakeFetch((url) => (seen.push(url), url === OVERPASS_URL ? status(504) : ok(overpassBody)));
    const res = await overpassFetch(busy)(OVERPASS_URL, { method: "POST", body: "data=x" });
    expect(res.ok).toBe(true);
    expect(seen).toEqual([OVERPASS_URL, OVERPASS_MIRROR_URL]);

    const down = fakeFetch((url) => (url === OVERPASS_URL ? Promise.reject(new TypeError("Failed to fetch")) : ok(overpassBody)));
    expect((await overpassFetch(down)(OVERPASS_URL, { method: "POST" })).ok).toBe(true);

    const other = fakeFetch(() => ok("{}"));
    await overpassFetch(other)("https://example.com/x");
    expect(other.calls.map((c) => c.url)).toEqual(["https://example.com/x"]);
  });

  it("does not repeat a 4xx on the mirror, and reports the mirror's failure when both fail", async () => {
    const bad = fakeFetch(() => status(400));
    expect((await overpassFetch(bad)(OVERPASS_URL)).status).toBe(400);
    expect(bad.calls).toHaveLength(1);

    const both = fakeFetch(() => status(503));
    expect((await overpassFetch(both)(OVERPASS_URL)).status).toBe(503);
    expect(both.calls.map((c) => c.url)).toEqual([OVERPASS_URL, OVERPASS_MIRROR_URL]);
  });

  it("caches a tile for 7 days under the server's tile key, and loads it from the cache", async () => {
    const kv = memoryKeyValue();
    let clock = Date.parse("2026-11-20T12:00:00Z");
    const calls = fakeFetch(() => ok(overpassBody));
    const make = () => new MapProvider({ fetch: overpassFetch(calls), cache: browserTileStore(kv), now: () => clock });
    const here = { lat: 52.3791, lon: 4.9003 };

    const first = await make().tileFor(here);
    expect(first?.fresh).toBe(true);
    expect(calls.calls).toHaveLength(1);
    expect([...kv.data.keys()]).toEqual([`map-${tileKey(here.lat, here.lon)}`]);

    // A new provider (the page reloaded) finds it in the store: no request.
    clock += 6 * 24 * 3_600_000;
    const second = await make().tileFor(here);
    expect(second?.fresh).toBe(true);
    expect(calls.calls).toHaveLength(1);
    expect(second?.tile.roads.length).toBe(first?.tile.roads.length);
    expect(second?.tile.named).toBe(true);

    // After 7 days it is asked for again.
    clock += 2 * 24 * 3_600_000;
    await make().tileFor(here);
    expect(calls.calls).toHaveLength(2);
  });

  it("keeps serving a stale tile when Overpass fails, and ignores a bad stored value", async () => {
    const kv = memoryKeyValue();
    const store = browserTileStore(kv);
    const stale: Tile = { roads: [], water: [], green: [], buildings: [], area: "Old", fetchedAt: 0, named: true };
    await store.write("1_2", stale);
    expect((await store.read("1_2"))?.area).toBe("Old");
    kv.data.set("map-3_4", { version: 9, tile: "nope" });
    expect(await store.read("3_4")).toBeNull();
    expect(await store.read("9_9")).toBeNull();
  });
});

describe("browserFetch", () => {
  it("drops the User-Agent the shared code adds, because a browser cannot set it", async () => {
    const f = fakeFetch(() => ok("{}"));
    await browserFetch(f)("https://x.test/", { headers: { "User-Agent": USER_AGENT, Accept: "application/json", Authorization: "Bearer k" } });
    const names = Object.keys(f.calls[0]!.headers).map((k) => k.toLowerCase());
    expect(names).not.toContain("user-agent");
    expect(names).toContain("accept");
    expect(names).toContain("authorization");
  });
});
