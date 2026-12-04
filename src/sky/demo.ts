import { SAMPLE_OSINT } from "../around/sample";
import type { Link } from "../around/render";
import { MISSING_KEY_MESSAGE } from "../core/net";
import type { Osint } from "../core/protocol";
import { skyPlanes, type SkyPlane } from "./render";

/**
 * The board's four aircraft (`PL` in `hud.js`), as the receiver would report them: a position, a track, a
 * callsign, an altitude, a speed and a climb rate. Only inputs. Distances, bearings, the order, the texts and the
 * counts all come from the live code. Each position is `km` and `deg` from you, turned into coordinates.
 */
const BOARD_AIRCRAFT: [km: number, deg: number, track: number, callsign: string, alt: number, kt: number, vrate: number, id: string][] = [
  [0.8, 300, 60, "XQT472", 1800, 150, 1200, "e4810b"],
  [5, 50, 200, "QXA1352", 4500, 210, 0, "a1c3e5"],
  [7.3, 215, 330, "ZKV608", 12000, 300, -1500, "c03f21"],
  [17.5, 320, 110, "JWQ1173", 31000, 450, 0, "7c4a1e"],
];

const me = SAMPLE_OSINT.me!;
/** The sample feed with the board's four aircraft. */
export const DEMO_OSINT: Osint = {
  ...SAMPLE_OSINT,
  aircraft: BOARD_AIRCRAFT.map(([km, deg, track, callsign, alt, kt, vrate, id]) => {
    // The geo code measures distance in metres (111,320 and 110,540 m a degree) and bearing in degrees of
    // latitude and scaled longitude: this solves both for the position that is `km` away on `deg`.
    const sin = Math.sin((deg * Math.PI) / 180);
    const cos = Math.cos((deg * Math.PI) / 180);
    const k = (km * 1000) / Math.hypot(sin * 111_320, cos * 110_540);
    const lat = me.lat + k * cos;
    const lon = me.lon + (k * sin) / Math.cos((me.lat * Math.PI) / 180);
    return { id, callsign, lat, lon, altitude_ft: alt, track, speed_kt: kt, vrate, emergency: false, trail: [] };
  }),
};

/** The same four, as the screen's model has them: what the live code makes of the feed. */
export const BOARD_PLANES: SkyPlane[] = skyPlanes(DEMO_OSINT);

/** Everything the page needs to show one screen state without the server. `now` is the clock's time (the board's 18:16). */
export type Scene = { osint: Osint | null; link: Link; serverError: string | null; nowS: number; now: Date };

/**
 * `?demo=<scene>` on the page URL (a bare `?demo` or `?demo=1` is the live sample):
 * live, empty, nolink, stale, loops (Loops away), nodata, nopos, nokey; and the store build's store-live,
 * store-emergency, store-cruise (see `STORE_OSINT` at the end of this file).
 * The clock is frozen at the sample's time, so the live scene never goes stale.
 * Returns null when the URL has no `demo`, or names a scene that does not exist.
 */
export function demoScene(search: string): Scene | null {
  const params = new URLSearchParams(search);
  if (!params.has("demo")) return null;
  const live: Scene = { osint: DEMO_OSINT, link: "open", serverError: null, nowS: SAMPLE_OSINT.at, now: new Date(2026, 10, 25, 18, 16) };
  switch (params.get("demo")) {
    case "":
    case "1":
    case "live":
      return live;
    case "empty":
      return { ...live, osint: { ...DEMO_OSINT, aircraft: [] } };
    case "nolink":
      return { ...live, link: "closed" };
    case "stale":
      return { ...live, nowS: SAMPLE_OSINT.at + 180 };
    case "loops":
      return { ...live, osint: { ...DEMO_OSINT, connected: false, error: "No answer from the receiver.", aircraft: [] } };
    case "nodata":
      return { ...live, osint: { ...DEMO_OSINT, aircraft: [], missing: ["aircraft"] } };
    case "nopos":
      return { ...live, osint: { ...DEMO_OSINT, me: null } };
    case "nokey":
      return { ...live, link: "closed", serverError: MISSING_KEY_MESSAGE };
    case "store-live":
    case "store-emergency":
    case "store-cruise":
      // The store build: what the in-page engine sends for a Flightradar24 key (the footer names the provider).
      return { ...live, osint: { ...STORE_OSINT[params.get("demo")!]!, at: SAMPLE_OSINT.at } };
    default:
      return null;
  }
}

/**
 * Scenes of the store build (`store-live`, `store-emergency`, `store-cruise`): the `osint` the in-page engine (src/store/osint.ts)
 * sends for Sky with a Flightradar24 key, recorded from the real engine with a pretend service (five polls, so the trails
 * are real). Coordinates are rounded to 5 places; `at` is left out here and set to the sample's clock by the scene.
 */
const STORE_OSINT: Record<string, Omit<Osint, "at">> = {
  "store-live": {
    connected: true,
    error: null,
    aircraftSource: "flightradar24",
    me: { lat: 47.2311, lon: -31.4826, source: "gps", area: null, heading: null },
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
    missing: ["items"],
  },
  "store-emergency": {
    connected: true,
    error: null,
    aircraftSource: "flightradar24",
    me: { lat: 47.2311, lon: -31.4826, source: "gps", area: null, heading: null },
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
        emergency: true,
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
    missing: ["items"],
  },
  "store-cruise": {
    connected: true,
    error: null,
    aircraftSource: "flightradar24",
    me: { lat: 47.2311, lon: -31.4826, source: "gps", area: null, heading: null },
    items: [],
    aircraft: [
      {
        id: "4b1d9f",
        callsign: "VLK2210",
        lat: 47.24857,
        lon: -31.33665,
        altitude_ft: 36000,
        vrate: 0,
        track: 265,
        speed_kt: 455,
        emergency: false,
        trail: [[47.25669, -31.201], [47.25466, -31.23491], [47.25263, -31.26883], [47.2506, -31.30274]],
      },
      {
        id: "3c66a2",
        callsign: "NSR804",
        lat: 47.10539,
        lon: -31.54998,
        altitude_ft: 38000,
        vrate: 0,
        track: 85,
        speed_kt: 470,
        emergency: false,
        trail: [[47.09701, -31.68973], [47.0991, -31.6548], [47.1012, -31.61986], [47.1033, -31.58492]],
      },
      {
        id: "a07e15",
        callsign: "TQA77",
        lat: 47.39758,
        lon: -31.57183,
        altitude_ft: 34000,
        vrate: 0,
        track: 150,
        speed_kt: 440,
        emergency: false,
        trail: [[47.47554, -31.63786], [47.45605, -31.62136], [47.43656, -31.60485], [47.41707, -31.58834]],
      },
      {
        id: "5e2b90",
        callsign: "OXR5518",
        lat: 47.12761,
        lon: -31.21863,
        altitude_ft: 29000,
        vrate: -800,
        track: 330,
        speed_kt: 420,
        emergency: false,
        trail: [[47.0532, -31.15593], [47.0718, -31.1716], [47.0904, -31.18728], [47.10901, -31.20296]],
      },
      {
        id: "71a4c0",
        callsign: "KDM392",
        lat: 47.49866,
        lon: -31.33919,
        altitude_ft: 39000,
        vrate: 0,
        track: 260,
        speed_kt: 480,
        emergency: false,
        trail: [[47.51571, -31.19704], [47.51145, -31.23258], [47.50718, -31.26811], [47.50292, -31.30365]],
      },
    ],
    vehicles: [],
    missing: ["items"],
  },
};
