import type { Server } from "../core/net";
import type { ClientMessage, ServerMessage } from "../core/protocol";
import { loadEngine, type EngineLoader } from "./engines";
import { pageStorage } from "./storage";
import { publishStatus, setupStatus, STARTING, statusFromMessage, type LiveStatus } from "./status";
import { APP_NAMES, APP_TITLES, isReady, loadSettings, onSettingsChange, setupMessage, type AppName, type SettingsOf, type SettingsStorage } from "./settings";

/**
 * The store build has no server. An app's code still sends `ClientMessage`s and receives `ServerMessage`s through
 * `connectServer`; here an in-page engine answers them. The engine is the page's own version of the Mac server's
 * part for that app.
 *
 * An engine reads its settings, then:
 *  - `emit` sends a `ServerMessage` to the app (the same messages the WebSocket server sends);
 *  - `fetch` calls the third-party APIs (CORS applies; the origins must be in the manifest whitelist);
 *  - `now` is the clock, so tests can fake it.
 * An `error` message stays on the lens until the engine sends an `osint` with `error: null` or the settings
 * change (then the engine restarts).
 */

export type Engine = {
  /** A message from the app (`position`, `ask`, ...). */
  onMessage(message: ClientMessage): void;
  /** Audio from the glasses (16 kHz s16le PCM with the speaker byte first, as on the WebSocket). */
  onBinary?(data: Uint8Array): void;
  /** Stops everything: timers, requests, subscriptions. Called on a restart and on close. */
  stop(): void;
};

export type EngineContext<S> = {
  settings: S;
  emit(message: ServerMessage): void;
  fetch: typeof fetch;
  now(): number;
};

export type EngineFactory<S> = (ctx: EngineContext<S>) => Engine;

export type LocalDeps = {
  storage: () => Promise<SettingsStorage>;
  load: EngineLoader;
  fetch: typeof fetch;
  now: () => number;
};

const defaultDeps = (): LocalDeps => ({
  storage: async () => (await pageStorage()).storage,
  load: loadEngine,
  // A bare `fetch` call from another object is an "illegal invocation" in a browser.
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
});

/**
 * The `Server` of the store build. It loads the settings; with something missing it reports `onConnected(false)` and
 * sends the set-up message. When the settings are ready it starts the engine and reports `onConnected(true)`.
 * When the set-up screen saves new settings it stops the engine and starts again.
 */
export function createLocalServer(
  onMessage: (message: ServerMessage) => void,
  onConnected: (connected: boolean) => void,
  app: string | undefined,
  overrides: Partial<LocalDeps> = {},
): Server {
  const deps = { ...defaultDeps(), ...overrides };
  let engine: Engine | null = null;
  let closed = false;
  /** Each start gets a number; a start that finished late for an old number does nothing. */
  let generation = 0;

  if (!app || !(APP_NAMES as readonly string[]).includes(app)) {
    queueMicrotask(() => {
      if (closed) return;
      onConnected(false);
      onMessage({ type: "error", message: "This app has no store engine." });
    });
    return { send: () => undefined, sendBinary: () => undefined, isOpen: () => false, close: () => void (closed = true) };
  }
  const name = app as AppName;

  const stopEngine = (): void => {
    const old = engine;
    engine = null;
    old?.stop();
  };

  const fail = (message: string, status: LiveStatus = { kind: "problem", text: message }): void => {
    publishStatus(name, status);
    onConnected(false);
    onMessage({ type: "error", message });
  };

  async function start<A extends AppName>(which: A): Promise<void> {
    const mine = ++generation;
    stopEngine();
    try {
      const settings: SettingsOf<A> = await loadSettings(await deps.storage(), which);
      if (closed || mine !== generation) return;
      if (!isReady(which, settings)) return fail(setupMessage(which), setupStatus(which, settings));
      const factory = await deps.load(which);
      if (closed || mine !== generation) return;
      let errorOpen = false;
      publishStatus(which, STARTING);
      const made = factory({
        settings,
        fetch: deps.fetch,
        now: deps.now,
        emit: (message) => {
          // A stopped engine (restarted or closed) says nothing more.
          if (closed || mine !== generation) return;
          if (message.type === "error") errorOpen = true;
          // The feed is fine again: take the error off the lens.
          else if (message.type === "osint" && message.data.error === null && errorOpen) {
            errorOpen = false;
            onConnected(true);
          }
          const status = statusFromMessage(which, message);
          if (status) publishStatus(which, status);
          onMessage(message);
        },
      });
      if (closed || mine !== generation) return made.stop();
      engine = made;
      onConnected(true);
    } catch (error) {
      if (closed || mine !== generation) return;
      fail(`${APP_TITLES[which]} could not start: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const off = onSettingsChange(name, () => void start(name));
  void start(name);

  return {
    send: (message) => engine?.onMessage(message),
    sendBinary: (data) => engine?.onBinary?.(data),
    isOpen: () => engine !== null,
    close: () => {
      closed = true;
      off();
      stopEngine();
    },
  };
}
