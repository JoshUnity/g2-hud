import { z } from "zod";
import { normalizeCode } from "../core/mailbox";

/**
 * The settings of the five apps in the store build: what the user typed on the phone (keys, names, choices).
 * One JSON string per app, under one key of the Even app's local storage (sandboxed per app package).
 * The schemas are all here, so an engine for a new app only reads its own part.
 */

export const APP_NAMES = ["answers", "around", "sky", "code", "hackos"] as const;
export type AppName = (typeof APP_NAMES)[number];

/** Shown to people, and in the first-run message on the lens. */
export const APP_TITLES: Record<AppName, string> = { answers: "Answers", around: "Around", sky: "Sky", code: "Code", hackos: "HackOS" };

const Key = z.string().trim().max(512);
const Name = z.string().trim().max(80);

export const AIRCRAFT_PROVIDERS = ["fr24", "adsbx-rapidapi", "airlabs", "airplanes-live"] as const;
export const AircraftSchema = z.object({ provider: z.enum(AIRCRAFT_PROVIDERS), key: Key });
export type AircraftSettings = z.infer<typeof AircraftSchema>;

export const SpeechSchema = z.object({ provider: z.enum(["groq", "openai"]), key: Key });
export type SpeechSettings = z.infer<typeof SpeechSchema>;

const GITHUB_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const MeetingsFolder = z.string().trim().max(200).default("Meetings");
/** Folders whose notes recall may use. The set-up screen sends one comma-separated text. */
const Folders = z.preprocess((v) => (typeof v === "string" ? v.split(",").map((f) => f.trim()).filter(Boolean) : v), z.array(z.string().trim().max(200)).max(20).default([]));

/** A pairing code as typed (any case, dashes, spaces), stored in its canonical 20-character form. */
const PairingCode = z.string().transform((value, ctx) => {
  const code = normalizeCode(value);
  if (code) return code;
  ctx.addIssue({ code: "custom", message: "This is not a pairing code. Copy it again from the plugin." });
  return z.NEVER;
});

export const VaultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({
    kind: z.literal("obsidian"),
    /** Shared with the Answers for G2 plugin in Obsidian: it finds and unlocks the mailbox (src/core/mailbox.ts). */
    code: PairingCode,
    /** Where finished meeting notes go, as a folder in the vault. The plugin writes them there. */
    meetingsFolder: MeetingsFolder,
    /** Folders whose notes recall may use. None = every folder the plugin shares. */
    recallFolders: Folders,
  }),
  z.object({
    kind: z.literal("github"),
    token: Key,
    /** "owner/name" */
    repo: z.string().trim().regex(GITHUB_REPO),
    branch: z.string().trim().min(1).max(100),
    /** Where finished meeting notes go, as a folder in the repository. */
    meetingsFolder: MeetingsFolder,
    /** Folders whose notes recall may use. None = no recall. */
    recallFolders: Folders,
  }),
]);

export const SCHEMAS = {
  sky: z.object({ aircraft: AircraftSchema.optional() }),
  around: z.object({ aircraft: AircraftSchema.optional(), traffic: z.object({ tomtomKey: Key }).optional() }),
  answers: z.object({
    claudeKey: Key.optional(),
    speech: SpeechSchema.optional(),
    userName: Name.optional(),
    /** Free text about the user, for the answers. */
    context: z.string().max(2000).optional(),
    vault: VaultSchema.optional(),
  }),
  hackos: z.object({
    chat: z.object({ provider: z.enum(["anthropic", "openrouter", "openai", "groq"]), key: Key, model: z.string().trim().max(120) }).optional(),
    speech: SpeechSchema.optional(),
    userName: Name.optional(),
  }),
  code: z.object({
    claudeKey: Key.optional(),
    /** Which Claude model works on the repository. Absent: Opus ("best for code"). */
    model: z.enum(["claude-opus-5-5", "claude-sonnet-5-5"]).optional(),
    speech: SpeechSchema.optional(),
    github: z.object({ token: Key, repo: z.string().trim().regex(GITHUB_REPO), branch: z.string().trim().min(1).max(100) }).optional(),
  }),
} as const satisfies Record<AppName, z.ZodType>;

export type Settings = { [A in AppName]: z.infer<(typeof SCHEMAS)[A]> };
export type SettingsOf<A extends AppName> = Settings[A];

// ---- Storage ---------------------------------------------------------------------

/** Where the settings live. The Even app's storage in the app; memory in tests; localStorage in a plain browser. */
export interface SettingsStorage {
  /** The stored string, or null when nothing is stored. */
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

/** The part of the bridge this module needs. */
export type StorageBridge = { getLocalStorage(key: string): Promise<string>; setLocalStorage(key: string, value: string): Promise<boolean> };

export function memoryStorage(initial: Record<string, string> = {}): SettingsStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get: async (key) => data.get(key) ?? null,
    set: async (key, value) => void data.set(key, value),
  };
}

/** The host leaves a missing key as an empty string. */
export function bridgeStorage(bridge: StorageBridge): SettingsStorage {
  return {
    get: async (key) => (await bridge.getLocalStorage(key)) || null,
    set: async (key, value) => {
      if (!(await bridge.setLocalStorage(key, value))) throw new Error("The Even app did not save the settings.");
    },
  };
}

/** For a plain browser (no Even app), so the set-up screen can be tried. */
export function localStorageStorage(): SettingsStorage {
  return {
    get: async (key) => localStorage.getItem(key),
    set: async (key, value) => localStorage.setItem(key, value),
  };
}

const storageKey = (app: AppName): string => `g2hud.settings.${app}`;

// ---- Load, save, change events ---------------------------------------------------

/** What was read: the settings, and a plain sentence when the stored value was bad (the settings are then empty). */
export type ReadResult<A extends AppName> = { settings: SettingsOf<A>; problem: string | null };

export async function readSettings<A extends AppName>(storage: SettingsStorage, app: A): Promise<ReadResult<A>> {
  const empty = {} as SettingsOf<A>;
  let text: string | null;
  try {
    text = await storage.get(storageKey(app));
  } catch (error) {
    return { settings: empty, problem: `Saved settings could not be read: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (text === null) return { settings: empty, problem: null };
  try {
    const parsed = SCHEMAS[app].safeParse(JSON.parse(text));
    if (parsed.success) return { settings: parsed.data as SettingsOf<A>, problem: null };
  } catch {
    // Not JSON: same answer as a value that does not match.
  }
  return { settings: empty, problem: "Saved settings were damaged. Enter them again." };
}

/** The settings of an app; empty when nothing is stored or the stored value is bad. */
export async function loadSettings<A extends AppName>(storage: SettingsStorage, app: A): Promise<SettingsOf<A>> {
  return (await readSettings(storage, app)).settings;
}

const listeners = new Map<AppName, Set<() => void>>();

/** Calls `fn` after the settings of `app` were saved in this page. Returns the unsubscribe function. */
export function onSettingsChange(app: AppName, fn: () => void): () => void {
  const set = listeners.get(app) ?? new Set();
  set.add(fn);
  listeners.set(app, set);
  return () => void set.delete(fn);
}

/** Validates, stores, then tells the listeners (the engine restarts). Throws when the settings do not match the schema. */
export async function saveSettings<A extends AppName>(storage: SettingsStorage, app: A, settings: SettingsOf<A>): Promise<SettingsOf<A>> {
  const valid = SCHEMAS[app].parse(settings) as SettingsOf<A>;
  await storage.set(storageKey(app), JSON.stringify(valid));
  for (const fn of [...(listeners.get(app) ?? [])]) fn();
  return valid;
}

// ---- Ready or not ------------------------------------------------------------------

const has = (s: string | undefined): boolean => !!s && s.trim().length > 0;

/** The plain names of what the app still needs, for the set-up screen and the lens ("flight data key"). Empty when ready. */
export function missing<A extends AppName>(app: A, settings: SettingsOf<A>): string[] {
  const s = settings as Settings[AppName];
  switch (app) {
    // Around draws the map with no key at all; aircraft and traffic keys only add to it.
    case "around":
      return [];
    case "sky":
      return has((s as Settings["sky"]).aircraft?.key) ? [] : ["flight data key"];
    case "answers": {
      const a = s as Settings["answers"];
      return [
        ...(has(a.claudeKey) ? [] : ["Claude key"]),
        ...(has(a.speech?.key) ? [] : ["speech key"]),
        ...(a.vault?.kind === "github" && !has(a.vault.token) ? ["GitHub token"] : []),
        ...(a.vault?.kind === "obsidian" && !has(a.vault.code) ? ["Obsidian pairing code"] : []),
      ];
    }
    case "hackos": {
      const h = s as Settings["hackos"];
      return [...(has(h.chat?.key) ? [] : ["chat key"]), ...(has(h.chat?.model) ? [] : ["model"]), ...(has(h.speech?.key) ? [] : ["speech key"])];
    }
    case "code": {
      const c = s as Settings["code"];
      return [
        ...(has(c.claudeKey) ? [] : ["Claude key"]),
        ...(has(c.speech?.key) ? [] : ["speech key"]),
        ...(has(c.github?.token) ? [] : ["GitHub token"]),
        ...(has(c.github?.repo) ? [] : ["GitHub repo"]),
      ];
    }
  }
}

export function isReady<A extends AppName>(app: A, settings: SettingsOf<A>): boolean {
  return missing(app, settings).length === 0;
}

/** "Open Sky on your phone to finish set-up." Short enough for the lens: Sky wraps it to 3 lines, Around fits it on a row. */
export const setupMessage = (app: AppName): string => `Open ${APP_TITLES[app]} on your phone to finish set-up.`;
