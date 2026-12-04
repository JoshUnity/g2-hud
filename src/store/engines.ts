import type { EngineFactory } from "./backend";
import { setupMessage, type AppName, type SettingsOf } from "./settings";

/**
 * Which engine runs each app in the store build. Each one is loaded with a dynamic import, so one app's bundle
 * does not carry the others.
 *
 * To add an engine: write a module that exports an `EngineFactory<SettingsOf<"app">>`, and point the app's line
 * below at it. Until then the app has the placeholder, so it still opens.
 */
export type EngineLoader = <A extends AppName>(app: A) => Promise<EngineFactory<SettingsOf<A>>>;

export const NOT_READY_MESSAGE = "This app is not ready in the store build yet.";

/** An engine that only says the app is not built yet. */
export const placeholderEngine: EngineFactory<unknown> = (ctx) => {
  ctx.emit({ type: "error", message: NOT_READY_MESSAGE });
  return { onMessage: () => undefined, stop: () => undefined };
};

/**
 * The build sets VITE_STORE_APP to the app it builds (vite.config.ts); it is unset in tests and the dev page.
 * Each line below loads its engine only for its own app, so the other apps' bundles do not carry it.
 * The test has to stay inline in this file, as written: see src/core/build.ts.
 */
const only: string | undefined = import.meta.env.VITE_STORE_APP;

type Loaders = { [A in AppName]: (() => Promise<EngineFactory<SettingsOf<A>>>) | null };

const LOADERS: Loaders = {
  sky: only === undefined || only === "sky" ? async () => (await import("./osint")).skyEngine : null,
  around: only === undefined || only === "around" ? async () => (await import("./osint")).aroundEngine : null,
  answers: only === undefined || only === "answers" ? async () => (await import("./answers")).answersEngine : null,
  hackos: only === undefined || only === "hackos" ? async () => (await import("./hackos")).hackosEngine : null,
  code: only === undefined || only === "code" ? async () => (await import("./code")).codeEngine : null,
};

export const loadEngine: EngineLoader = (app) => {
  const load = LOADERS[app];
  if (!load) return Promise.reject(new Error(`The ${app} engine is not part of this build.`));
  return load() as never;
};
