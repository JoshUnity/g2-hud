import type { ServerMessage } from "../core/protocol";
import { missing, type AppName, type SettingsOf } from "./settings";

/**
 * The live status line of an app's set-up screen: one sentence for the whole app.
 * The local server fills it from what the engine sends, so the screen needs no link to the engine.
 */
export type LiveStatus =
  | { kind: "starting"; text: string }
  | { kind: "setup"; text: string }
  | { kind: "live"; text: string }
  | { kind: "problem"; text: string };

const last = new Map<AppName, LiveStatus>();
const listeners = new Map<AppName, Set<(s: LiveStatus) => void>>();

export const STARTING: LiveStatus = { kind: "starting", text: "Starting…" };

export function currentStatus(app: AppName): LiveStatus {
  return last.get(app) ?? STARTING;
}

export function publishStatus(app: AppName, status: LiveStatus): void {
  const old = last.get(app);
  if (old?.kind === status.kind && old.text === status.text) return;
  last.set(app, status);
  for (const fn of [...(listeners.get(app) ?? [])]) fn(status);
}

/** Calls `fn` on every change. Returns the unsubscribe function. */
export function onStatus(app: AppName, fn: (s: LiveStatus) => void): () => void {
  const set = listeners.get(app) ?? new Set();
  set.add(fn);
  listeners.set(app, set);
  return () => void set.delete(fn);
}

/** "Needs set-up: flight data key". "Ready" when nothing is missing. */
export function setupStatus<A extends AppName>(app: A, settings: SettingsOf<A>): LiveStatus {
  const need = missing(app, settings);
  return need.length ? { kind: "setup", text: `Needs set-up: ${need.join(", ")}` } : { kind: "starting", text: "Ready" };
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** What a message from the engine says about the app, or null when it says nothing about its health. */
export function statusFromMessage(app: AppName, message: ServerMessage): LiveStatus | null {
  if (message.type === "error") return { kind: "problem", text: message.message };
  // Answers says "Listening…" when it starts and again when an error is over.
  if (app === "answers" && message.type === "status" && message.text === "Listening…") return { kind: "live", text: "Listening" };
  if (message.type !== "osint") return null;
  const o = message.data;
  if (o.error) return { kind: "problem", text: o.error };
  if (!o.me) return { kind: "live", text: "Connected · waiting for your position" };
  const parts = [plural(o.aircraft.length, "aircraft", "aircraft")];
  if (app === "around") parts.push(plural(o.items.length, "incident", "incidents"));
  return { kind: "live", text: `Connected · ${parts.join(" · ")}` };
}
