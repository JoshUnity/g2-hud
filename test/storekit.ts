import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Fetch } from "../server/open/http";
import type { ServerMessage } from "../src/core/protocol";
import type { EngineContext } from "../src/store/backend";
import { fakeFetch, ok, status, type Call } from "./openkit";

export { fakeFetch, ok, status, type Call };

export const storeFixture = (name: string): string => readFileSync(join(import.meta.dirname, "fixtures", "store", name), "utf8");
export const storeJson = (name: string): any => JSON.parse(storeFixture(name));
export const openFixture = (name: string): string => readFileSync(join(import.meta.dirname, "fixtures", "open", name), "utf8");

/** A context for an engine: records every message it emits. */
export function rig<S>(settings: S, fetchFn: Fetch, now: () => number = Date.now) {
  const messages: ServerMessage[] = [];
  const ctx: EngineContext<S> = { settings, emit: (m) => void messages.push(m), fetch: fetchFn, now };
  return { ctx, messages, of: <T extends ServerMessage["type"]>(type: T) => messages.filter((m) => m.type === type) as Extract<ServerMessage, { type: T }>[] };
}

/** Routes the calls of both store engines to the recorded answers. */
export function serviceFetch(over: { fr24?: () => Response; tomtom?: () => Response; overpass?: () => Response } = {}) {
  return fakeFetch((url) => {
    if (url.startsWith("https://fr24api.flightradar24.com/")) return over.fr24?.() ?? ok(storeFixture("fr24-light.json"));
    if (url.startsWith("https://api.tomtom.com/")) return over.tomtom?.() ?? ok(storeFixture("tomtom-incidents.json"));
    if (url.startsWith("https://overpass-api.de/") || url.startsWith("https://maps.mail.ru/")) return over.overpass?.() ?? ok(openFixture("overpass.json"));
    return status(404);
  });
}
