import { waitForEvenAppBridge } from "@evenrealities/even_hub_sdk";
import { bridgeStorage, localStorageStorage, memoryStorage, type SettingsStorage } from "./settings";

/** Where this page keeps its settings, and whether it runs inside the Even app. */
export type PageStorage = { storage: SettingsStorage; inEvenApp: boolean };

/** How long to wait for the Even bridge before the page counts as "a plain browser". */
export const BRIDGE_WAIT_MS = 2000;

let cached: Promise<PageStorage> | null = null;

/** True on a development host (localhost, 127.0.0.1, [::1], *.localhost). Only there may the screen say it is a browser preview. */
export function isLocalDevHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1" || h.endsWith(".localhost");
}

/** The page's own localStorage (it persists in the Even app's WebView too), or null when it is blocked. */
function webStorage(): SettingsStorage | null {
  try {
    localStorage.getItem("g2hud.probe");
    return localStorageStorage();
  } catch {
    return null;
  }
}

/**
 * Reads and writes `first`, and keeps a copy in `second`. A read falls back to the copy when `first` is empty or
 * fails, so a key saved while one storage was slow is still there on the next visit. A write must reach one of
 * the two: it throws only when both fail.
 */
export function mirroredStorage(first: SettingsStorage, second: SettingsStorage | null): SettingsStorage {
  if (!second) return first;
  return {
    get: async (key) => (await first.get(key).catch(() => null)) ?? (await second.get(key).catch(() => null)),
    set: async (key, value) => {
      const copy = second.set(key, value).then(
        () => true,
        () => false,
      );
      try {
        await first.set(key, value);
      } catch (error) {
        if (!(await copy)) throw error;
      }
    },
  };
}

/** `storage` with a time limit on each call: a slow read counts as empty, a slow write as failed. */
function timedStorage(storage: SettingsStorage, ms: number): SettingsStorage {
  const late = <T>(value: () => T): Promise<T> => new Promise((resolve, reject) => setTimeout(() => { try { resolve(value()); } catch (error) { reject(error); } }, ms));
  return {
    get: (key) => Promise.race([storage.get(key), late(() => null)]),
    set: (key, value) => Promise.race([storage.set(key, value), late((): void => { throw new Error("The save took too long."); })]),
  };
}

/**
 * The bridge's storage in the Even app, with a copy in the page's localStorage (it persists in the WebView too).
 * When the bridge's first write is slow, localStorage is the main storage and the bridge still gets each write and
 * is read when localStorage is empty, so no key is lost either way. With no working bridge (a plain browser):
 * localStorage, or memory when that is blocked. Decided once per page, so the engine and the set-up screen always
 * use the same storage.
 */
export function pageStorage(waitMs = BRIDGE_WAIT_MS): Promise<PageStorage> {
  cached ??= (async (): Promise<PageStorage> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bridge = await Promise.race([
      waitForEvenAppBridge().catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), waitMs);
      }),
    ]);
    // The SDK hands out a bridge in a plain browser too, but its calls fail there: only a write that works proves the Even app.
    const probe: boolean | "slow" = bridge
      ? await Promise.race([bridge.setLocalStorage("g2hud.probe", "1").catch(() => false), new Promise<"slow">((resolve) => setTimeout(() => resolve("slow"), waitMs))])
      : false;
    clearTimeout(timer);
    const web = webStorage();
    if (bridge && probe === true) return { storage: mirroredStorage(bridgeStorage(bridge), web), inEvenApp: true };
    // A bridge that only was slow may still be the Even app: keep it as the copy.
    const slow = bridge && probe === "slow" ? timedStorage(bridgeStorage(bridge), waitMs) : null;
    // localStorage is blocked (a private window): keep the settings in memory for this visit.
    if (!web) return { storage: slow ?? memoryStorage(), inEvenApp: false };
    return { storage: mirroredStorage(web, slow), inEvenApp: false };
  })();
  return cached;
}

/** For tests: forget the decision. */
export function resetPageStorage(): void {
  cached = null;
}
