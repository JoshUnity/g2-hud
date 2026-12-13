import { describe, expect, it, vi } from "vitest";
import {
  APP_NAMES,
  bridgeStorage,
  isReady,
  loadSettings,
  memoryStorage,
  missing,
  onSettingsChange,
  readSettings,
  saveSettings,
  setupMessage,
  type Settings,
} from "../src/store/settings";

const speech = { provider: "groq" as const, key: "gsk_test_1234" };

/** A complete settings object for each app. */
const FULL: { [A in keyof Settings]: Settings[A] } = {
  sky: { aircraft: { provider: "fr24", key: "k-12345678" } },
  around: { aircraft: { provider: "airlabs", key: "k-12345678" }, traffic: { tomtomKey: "tt-12345678" } },
  answers: {
    claudeKey: "sk-ant-test",
    speech,
    userName: "Sam",
    context: "I work on boats.",
    vault: { kind: "github", token: "ghp_test", repo: "sam/notes", branch: "main", meetingsFolder: "Meetings", recallFolders: ["People", "Topics"] },
  },
  hackos: { chat: { provider: "openrouter", key: "or-test", model: "some/model" }, speech, userName: "Sam" },
  code: { claudeKey: "sk-ant-test", speech, github: { token: "ghp_test", repo: "sam/code", branch: "main" } },
};

describe("settings storage", () => {
  it.each(APP_NAMES)("round trips %s through storage as one JSON string", async (app) => {
    const storage = memoryStorage();
    await saveSettings(storage, app, FULL[app] as never);
    expect(storage.data.size).toBe(1);
    expect(await loadSettings(storage, app)).toEqual(FULL[app]);
  });

  it("stores an airplanes.live key in the device storage only, and reads it back", async () => {
    const storage = memoryStorage();
    const saved = { aircraft: { provider: "airplanes-live" as const, key: "  AL-KEY-1  " } };
    await saveSettings(storage, "sky", saved);
    expect(await loadSettings(storage, "sky")).toEqual({ aircraft: { provider: "airplanes-live", key: "AL-KEY-1" } });
    expect(isReady("sky", await loadSettings(storage, "sky"))).toBe(true);
  });

  it("clears an airplanes.live key when the settings are saved without it", async () => {
    const storage = memoryStorage();
    await saveSettings(storage, "sky", { aircraft: { provider: "airplanes-live", key: "AL-KEY-1" } });
    await saveSettings(storage, "sky", {});
    expect([...storage.data.values()].join("")).not.toContain("AL-KEY-1");
    expect(isReady("sky", await loadSettings(storage, "sky"))).toBe(false);
  });

  it("keeps the apps apart", async () => {
    const storage = memoryStorage();
    await saveSettings(storage, "sky", FULL.sky);
    expect(await loadSettings(storage, "around")).toEqual({});
  });

  it("loads nothing as empty settings, with no problem", async () => {
    expect(await readSettings(memoryStorage(), "sky")).toEqual({ settings: {}, problem: null });
  });

  it.each(["{not json", "[1,2]", JSON.stringify({ aircraft: { provider: "nope", key: "x" } }), JSON.stringify({ aircraft: "x" })])("loads corrupt storage (%s) as empty settings with a plain problem", async (bad) => {
    const storage = memoryStorage();
    await saveSettings(storage, "sky", FULL.sky);
    const key = [...storage.data.keys()][0]!;
    storage.data.set(key, bad);
    const read = await readSettings(storage, "sky");
    expect(read.settings).toEqual({});
    expect(read.problem).toMatch(/damaged/);
  });

  it("reports a storage that throws, and does not crash", async () => {
    const broken = { get: async () => Promise.reject(new Error("host is gone")), set: async () => undefined };
    const read = await readSettings(broken, "sky");
    expect(read.settings).toEqual({});
    expect(read.problem).toMatch(/host is gone/);
  });

  it("refuses to save settings that do not match the schema", async () => {
    await expect(saveSettings(memoryStorage(), "answers", { context: "x".repeat(2001) })).rejects.toThrow();
    await expect(saveSettings(memoryStorage(), "code", { github: { token: "t", repo: "not a repo", branch: "main" } })).rejects.toThrow();
  });

  it("trims keys when it saves them", async () => {
    const storage = memoryStorage();
    const saved = await saveSettings(storage, "sky", { aircraft: { provider: "fr24", key: "  abc123  " } });
    expect(saved.aircraft?.key).toBe("abc123");
  });

  it("tells listeners after a save, and not after they unsubscribe", async () => {
    const fn = vi.fn();
    const off = onSettingsChange("sky", fn);
    await saveSettings(memoryStorage(), "sky", FULL.sky);
    await saveSettings(memoryStorage(), "around", FULL.around);
    expect(fn).toHaveBeenCalledTimes(1);
    off();
    await saveSettings(memoryStorage(), "sky", FULL.sky);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("treats an empty string from the bridge as nothing stored", async () => {
    const store = new Map<string, string>();
    const bridge = { getLocalStorage: async (k: string) => store.get(k) ?? "", setLocalStorage: async (k: string, v: string) => (store.set(k, v), true) };
    const storage = bridgeStorage(bridge);
    expect(await readSettings(storage, "sky")).toEqual({ settings: {}, problem: null });
    await saveSettings(storage, "sky", FULL.sky);
    expect(await loadSettings(storage, "sky")).toEqual(FULL.sky);
  });

  it("fails loudly when the host does not save", async () => {
    const storage = bridgeStorage({ getLocalStorage: async () => "", setLocalStorage: async () => false });
    await expect(saveSettings(storage, "sky", FULL.sky)).rejects.toThrow(/did not save/);
  });
});

describe("isReady and missing", () => {
  it.each(APP_NAMES)("%s is ready with full settings", (app) => {
    expect(isReady(app, FULL[app] as never)).toBe(true);
    expect(missing(app, FULL[app] as never)).toEqual([]);
  });

  it("names what each app lacks, in plain words", () => {
    expect(missing("sky", {})).toEqual(["flight data key"]);
    expect(missing("sky", { aircraft: { provider: "fr24", key: "  " } })).toEqual(["flight data key"]);
    expect(missing("answers", {})).toEqual(["Claude key", "speech key"]);
    expect(missing("answers", { ...FULL.answers, vault: { kind: "github", token: "", repo: "a/b", branch: "main", meetingsFolder: "", recallFolders: [] } })).toEqual(["GitHub token"]);
    expect(missing("hackos", {})).toEqual(["chat key", "model", "speech key"]);
    expect(missing("hackos", { chat: { provider: "groq", key: "k", model: "" }, speech })).toEqual(["model"]);
    expect(missing("code", {})).toEqual(["Claude key", "speech key", "GitHub token", "GitHub repo"]);
  });

  it("lets Around run with no key at all", () => {
    expect(isReady("around", {})).toBe(true);
  });

  it("keeps a vault of kind none ready", () => {
    expect(isReady("answers", { claudeKey: "k", speech, vault: { kind: "none" } })).toBe(true);
  });
});

describe("first-run message", () => {
  it("names the app and tells the user what to do", () => {
    expect(setupMessage("sky")).toBe("Open Sky on your phone to finish set-up.");
    expect(setupMessage("hackos")).toBe("Open HackOS on your phone to finish set-up.");
  });
});
