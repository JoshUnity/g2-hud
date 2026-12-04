import { type AircraftProvider } from "../../server/open/aircraft";
import { OpenFeed } from "../../server/open/feed";
import { USER_AGENT, type Fetch } from "../../server/open/http";
import type { IncidentProvider } from "../../server/open/incidentkit";
import { MapProvider, type TileStore } from "../../server/open/maptile";
import { OsintSchema, type LocalMap, type Osint } from "../core/protocol";
import type { Engine, EngineContext, EngineFactory } from "./backend";
import { aircraftProvider, aircraftService } from "./aircraft";
import { describeError, isLasting } from "./errors";
import { browserTileStore, OVERPASS_URL, overpassFetch } from "./mapstore";
import type { SettingsOf } from "./settings";
import { tomtom } from "./traffic";

/**
 * The open-data engine of Sky and Around: the Mac server's `OpenFeed`, running in the page with the user's keys.
 * It sends the same `osint` and `osint_map` messages, and reacts to `position` the same way.
 *
 * Sky asks for aircraft only. Around also loads the map (Overpass, no key) and, with a TomTom key, incidents.
 * Trouble with a service shows in `osint.error` (the phone status line). A refused key or used-up credits also
 * reach the lens as an `error` message in Sky, which has nothing to show without aircraft; Around keeps its map.
 */

type App = "sky" | "around";
type Settings = SettingsOf<"sky"> | SettingsOf<"around">;

export type OsintEngineOptions = {
  /** Where map tiles are kept. Default: IndexedDB. */
  tiles?: () => TileStore;
  /** How often the feed looks for work. */
  tickMs?: number;
  /**
   * False pauses every request. Default: always true. The page counts as hidden while the phone is locked, and the
   * glasses must keep updating then (a store review rule), so the page's visibility is not used. The engine stops
   * when the app exits.
   */
  visible?: () => boolean;
};

/** A browser cannot set User-Agent (it is a forbidden header), so it is dropped before the call instead of being ignored. */
export function browserFetch(base: Fetch): Fetch {
  return (input, init) => {
    if (!init?.headers) return base(input, init);
    // The shared code passes a plain record; anything else (Headers, pairs) is turned into one.
    const record = init.headers instanceof Headers || Array.isArray(init.headers) ? Object.fromEntries(new Headers(init.headers)) : (init.headers as Record<string, string>);
    const headers = Object.fromEntries(Object.entries(record).filter(([name, value]) => !(name.toLowerCase() === "user-agent" && value === USER_AGENT)));
    return base(input, { ...init, headers });
  };
}

/** Wraps a provider so the engine learns what went wrong in plain words. The error is thrown again: the pacer needs it. */
function watched<T extends object>(provider: T & { name: string }, call: keyof T, service: string, report: (p: { text: string | null; lasting: boolean }) => void): T {
  const original = provider[call] as unknown as (...args: unknown[]) => Promise<unknown>;
  return {
    ...provider,
    [call]: async (...args: unknown[]) => {
      try {
        const result = await original.apply(provider, args);
        report({ text: null, lasting: false });
        return result;
      } catch (error) {
        report({ text: describeError(error, service), lasting: isLasting(error) });
        throw error;
      }
    },
  };
}

export function createOsintEngine(app: App, options: OsintEngineOptions = {}): EngineFactory<Settings> {
  return (ctx: EngineContext<Settings>): Engine => {
    const visible = options.visible ?? (() => true);
    const fetchFn = browserFetch(ctx.fetch);
    let stopped = false;
    const problems = { aircraft: null as string | null, items: null as string | null };
    let told: string | null = null;

    const aircraftSettings = ctx.settings.aircraft;
    const aircraftKey = aircraftSettings?.key.trim() ?? "";
    const provider: AircraftProvider | null = aircraftSettings && aircraftKey ? aircraftProvider({ ...aircraftSettings, key: aircraftKey }, fetchFn) : null;
    const tomtomKey = app === "around" ? ((ctx.settings as SettingsOf<"around">).traffic?.tomtomKey.trim() ?? "") : "";

    const feedback = (name: "aircraft" | "items") => (p: { text: string | null; lasting: boolean }): void => {
      problems[name] = p.text;
      // Sky has nothing to show without aircraft: a refused key goes to the lens. Said once per text.
      if (app === "sky" && name === "aircraft" && p.lasting && p.text && p.text !== told) {
        told = p.text;
        ctx.emit({ type: "error", message: p.text });
      }
      if (!p.text) told = null;
    };

    const incidents: IncidentProvider | null = tomtomKey ? watched(tomtom(fetchFn, tomtomKey), "load", "Traffic data", feedback("items")) : null;
    const aircraft = provider ? watched(provider, "fetchAircraft", "Flight data", feedback("aircraft")) : null;
    const map = app === "around" ? new MapProvider({ fetch: overpassFetch(fetchFn), cache: (options.tiles ?? browserTileStore)(), url: OVERPASS_URL, now: ctx.now }) : null;

    const send = (osint: Osint): void => {
      if (stopped) return;
      const checked = OsintSchema.safeParse({ ...osint, error: problems.aircraft ?? problems.items });
      if (checked.success) ctx.emit({ type: "osint", data: checked.data });
      else ctx.emit({ type: "error", message: "The aircraft data did not pass the check." });
    };
    const sendMap = (m: LocalMap): void => {
      if (!stopped) ctx.emit({ type: "osint_map", data: m });
    };

    const feed = new OpenFeed(
      { aircraft: aircraftService(aircraft, ctx.now), map, incidents, active: () => !stopped && visible(), now: ctx.now, tickMs: options.tickMs },
      send,
      sendMap,
    );
    feed.start();
    // Something to show at once: "No position yet" until the first fix.
    send(feed.latest);

    return {
      onMessage(message) {
        if (message.type === "position") feed.setPosition(message);
      },
      stop() {
        stopped = true;
        feed.stop();
      },
    };
  };
}

export const skyEngine = createOsintEngine("sky");
export const aroundEngine = createOsintEngine("around");
