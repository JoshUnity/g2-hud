import type { LocalMap, Osint } from "../core/protocol";
import type { Link } from "./render";
import { SAMPLE_MAP, SAMPLE_OSINT } from "./sample";

/** A screen of Around that needs no server: `?demo=<scene>`. */
export type Scene = {
  osint: Osint | null;
  map: LocalMap | null;
  link: Link;
  /** The clock stands still at the sample's own time, so the sample never goes stale. */
  frozen: boolean;
  /** The header clock: input, as the board's frozen "18:16". */
  clock: string;
};

const live: Scene = { osint: SAMPLE_OSINT, map: SAMPLE_MAP, link: "open", frozen: true, clock: "18:16" };

/** The scene for a `demo` value. Unknown values (and `1`) show the live scene. */
export function demoScene(name: string): Scene {
  switch (name) {
    case "quiet":
      return { ...live, osint: { ...SAMPLE_OSINT, items: [] } };
    case "nolink":
      return { ...live, link: "closed" };
    case "stale":
      return { ...live, osint: { ...SAMPLE_OSINT, at: SAMPLE_OSINT.at - 180 }, frozen: false };
    case "nofix":
      return { ...live, osint: { ...SAMPLE_OSINT, me: null }, map: null };
    case "store-live":
    case "store-quiet":
    case "store-traffic":
      // The store build: what the in-page engine sends with a TomTom key and a flight data key (see `STORE_OSINT`).
      return { ...live, osint: { ...STORE_OSINT[name]!, at: SAMPLE_OSINT.at }, map: STORE_MAP };
    default:
      return live;
  }
}

/**
 * Scenes of the store build (`store-live`, `store-quiet`, `store-traffic`): the `osint` and `osint_map` the in-page engine (src/store/osint.ts) sends
 * for Around with a TomTom key and a Flightradar24 key (`store-traffic`: with a TomTom key only, no flight data), recorded from the real engine with pretend services. The map is what
 * the engine cut from an Overpass answer of the sample town (src/around/sample.ts), so every road, building and name is made up.
 * Incident titles are the ones the store's TomTom reader makes (kind only; a street name is added when the road has one).
 * Coordinates are rounded to 5 places; `at` is left out and set by the scene.
 */
const STORE_MAP: LocalMap = {
  center: { lat: 47.2311, lon: -31.4826 },
  roads: [
    { class: "major", points: [[47.23056, -31.48366], [47.23381, -31.48313], [47.23743, -31.48181], [47.24467, -31.47995]] },
    { class: "street", points: [[47.23434, -31.49451], [47.23419, -31.46276]] },
    { class: "minor", points: [[47.23056, -31.4826], [47.24467, -31.4826]] },
    { class: "minor", points: [[47.23056, -31.48458], [47.24467, -31.48458]] },
    { class: "minor", points: [[47.23056, -31.48062], [47.24467, -31.48062]] },
    { class: "minor", points: [[47.23056, -31.48657], [47.24467, -31.48657]] },
    { class: "minor", points: [[47.23056, -31.47863], [47.24467, -31.47863]] },
    { class: "minor", points: [[47.23056, -31.48855], [47.24467, -31.48855]] },
    { class: "minor", points: [[47.23056, -31.47665], [47.24467, -31.47665]] },
    { class: "minor", points: [[47.23056, -31.49054], [47.24467, -31.49054]] },
    { class: "minor", points: [[47.23056, -31.47466], [47.24467, -31.47466]] },
    { class: "minor", points: [[47.23056, -31.49252], [47.24467, -31.49252]] },
    { class: "minor", points: [[47.23056, -31.47268], [47.24467, -31.47268]] },
    { class: "minor", points: [[47.23056, -31.49451], [47.24467, -31.49451]] },
    { class: "minor", points: [[47.23056, -31.47069], [47.24467, -31.47069]] },
    { class: "minor", points: [[47.23056, -31.49649], [47.24467, -31.49649]] },
    { class: "minor", points: [[47.23056, -31.46871], [47.24467, -31.46871]] },
  ],
  water: [[[47.23146, -31.47916], [47.23146, -31.46276], [47.23409, -31.46276], [47.23409, -31.47916], [47.23146, -31.47916]]],
  green: [[[47.2349, -31.49186], [47.2349, -31.48869], [47.23689, -31.48869], [47.23689, -31.49186], [47.2349, -31.49186]]],
  buildings: [
    { ring: [[47.23345, -31.48657], [47.23345, -31.48551], [47.23418, -31.48551], [47.23418, -31.48657], [47.23345, -31.48657]], height: 110 },
    { ring: [[47.23219, -31.48816], [47.23219, -31.48697], [47.23282, -31.48697], [47.23282, -31.48816], [47.23219, -31.48816]], height: 60 },
    { ring: [[47.23508, -31.48511], [47.23508, -31.48419], [47.23562, -31.48419], [47.23562, -31.48511], [47.23508, -31.48511]], height: 150 },
    { ring: [[47.23562, -31.48088], [47.23562, -31.47969], [47.23626, -31.47969], [47.23626, -31.48088], [47.23562, -31.48088]], height: 90 },
    { ring: [[47.2349, -31.47823], [47.2349, -31.47678], [47.23553, -31.47678], [47.23553, -31.47823], [47.2349, -31.47823]], height: 60 },
    { ring: [[47.23409, -31.49001], [47.23409, -31.48842], [47.2349, -31.48842], [47.2349, -31.49001], [47.23409, -31.49001]], height: 45 },
    { ring: [[47.23246, -31.49107], [47.23246, -31.48974], [47.23318, -31.48974], [47.23318, -31.49107], [47.23246, -31.49107]], height: 80 },
    { ring: [[47.23798, -31.47704], [47.23798, -31.47519], [47.23888, -31.47519], [47.23888, -31.47704], [47.23798, -31.47704]], height: 80 },
    { ring: [[47.23924, -31.48339], [47.23924, -31.48181], [47.24006, -31.48181], [47.24006, -31.48339], [47.23924, -31.48339]], height: 120 },
  ],
};

const STORE_OSINT: Record<string, Omit<Osint, "at">> = {
  "store-live": {
    connected: true,
    error: null,
    aircraftSource: "flightradar24",
    me: { lat: 47.2311, lon: -31.4826, source: "gps", area: "Harbour Quarter", heading: null },
    items: [
      { id: "tomtom:t1", kind: "collision", severity: 3, title: "Accident", lat: 47.2349, lon: -31.48075, area: null, lines: [] },
      {
        id: "tomtom:t2",
        kind: "closure",
        severity: 2,
        title: "Road closed",
        lat: 47.23219,
        lon: -31.48591,
        area: null,
        lines: [[[47.23219, -31.48591], [47.23327, -31.48591]]],
      },
      {
        id: "tomtom:t3",
        kind: "roadworks",
        severity: 1,
        title: "Roadworks",
        lat: 47.23653,
        lon: -31.48379,
        area: null,
        lines: [[[47.23653, -31.48379], [47.23743, -31.48379]]],
      },
      { id: "tomtom:t4", kind: "breakdown", severity: 1, title: "Broken-down vehicle", lat: 47.23924, lon: -31.47863, area: null, lines: [] },
    ],
    aircraft: [
      {
        id: "e4810b",
        callsign: "XQT472",
        lat: 47.2347,
        lon: -31.49178,
        altitude_ft: 1800,
        vrate: 1200,
        track: 60,
        speed_kt: 150,
        emergency: false,
        trail: [[47.21935, -31.53065], [47.22319, -31.52093], [47.22703, -31.51122], [47.23086, -31.5015]],
      },
      {
        id: "a1c3e5",
        callsign: "QXA1352",
        lat: 47.26005,
        lon: -31.43178,
        altitude_ft: 4500,
        vrate: 0,
        track: 200,
        speed_kt: 210,
        emergency: false,
        trail: [[47.30043, -31.41028], [47.29034, -31.41566], [47.28024, -31.42103], [47.27015, -31.42641]],
      },
      {
        id: "c03f21",
        callsign: "ZKV608",
        lat: 47.17713,
        lon: -31.53825,
        altitude_ft: 12000,
        vrate: -1500,
        track: 330,
        speed_kt: 300,
        emergency: false,
        trail: [[47.12397, -31.49342], [47.13726, -31.50463], [47.15055, -31.51584], [47.16384, -31.52704]],
      },
      {
        id: "7c4a1e",
        callsign: "JWQ1173",
        lat: 47.35202,
        lon: -31.63202,
        altitude_ft: 31000,
        vrate: 0,
        track: 110,
        speed_kt: 450,
        emergency: false,
        trail: [[47.38351, -31.75883], [47.37564, -31.72713], [47.36777, -31.69543], [47.35989, -31.66373]],
      },
    ],
    vehicles: [],
  },
  "store-quiet": {
    connected: true,
    error: null,
    aircraftSource: "flightradar24",
    me: { lat: 47.2311, lon: -31.4826, source: "gps", area: "Harbour Quarter", heading: null },
    items: [],
    aircraft: [
      {
        id: "e4810b",
        callsign: "XQT472",
        lat: 47.2347,
        lon: -31.49178,
        altitude_ft: 1800,
        vrate: 1200,
        track: 60,
        speed_kt: 150,
        emergency: false,
        trail: [[47.21935, -31.53065], [47.22319, -31.52093], [47.22703, -31.51122], [47.23086, -31.5015]],
      },
      {
        id: "a1c3e5",
        callsign: "QXA1352",
        lat: 47.26005,
        lon: -31.43178,
        altitude_ft: 4500,
        vrate: 0,
        track: 200,
        speed_kt: 210,
        emergency: false,
        trail: [[47.30043, -31.41028], [47.29034, -31.41566], [47.28024, -31.42103], [47.27015, -31.42641]],
      },
      {
        id: "c03f21",
        callsign: "ZKV608",
        lat: 47.17713,
        lon: -31.53825,
        altitude_ft: 12000,
        vrate: -1500,
        track: 330,
        speed_kt: 300,
        emergency: false,
        trail: [[47.12397, -31.49342], [47.13726, -31.50463], [47.15055, -31.51584], [47.16384, -31.52704]],
      },
      {
        id: "7c4a1e",
        callsign: "JWQ1173",
        lat: 47.35202,
        lon: -31.63202,
        altitude_ft: 31000,
        vrate: 0,
        track: 110,
        speed_kt: 450,
        emergency: false,
        trail: [[47.38351, -31.75883], [47.37564, -31.72713], [47.36777, -31.69543], [47.35989, -31.66373]],
      },
    ],
    vehicles: [],
  },
  "store-traffic": {
    connected: true,
    error: null,
    me: { lat: 47.2311, lon: -31.4826, source: "gps", area: "Harbour Quarter", heading: null },
    items: [
      {
        id: "tomtom:u1",
        kind: "roadworks",
        severity: 2,
        title: "Road closed for roadworks",
        lat: 47.23345,
        lon: -31.48181,
        area: null,
        lines: [[[47.23345, -31.48181], [47.23454, -31.48181]]],
      },
      {
        id: "tomtom:u4",
        kind: "closure",
        severity: 2,
        title: "Road closed",
        lat: 47.23797,
        lon: -31.48657,
        area: null,
        lines: [[[47.23798, -31.48657], [47.23924, -31.48657]]],
      },
      {
        id: "tomtom:u2",
        kind: "lanes",
        severity: 1,
        title: "Lane closed",
        lat: 47.2358,
        lon: -31.48419,
        area: null,
        lines: [[[47.2358, -31.48419], [47.23689, -31.48419]]],
      },
      { id: "tomtom:u3", kind: "obstruction", severity: 1, title: "Dangerous conditions", lat: 47.23743, lon: -31.47757, area: null, lines: [] },
    ],
    aircraft: [],
    vehicles: [],
    missing: ["aircraft"],
  },
};
