import { ImageRawDataUpdateResult, OsEventTypeList, StartUpPageCreateResult, type EvenHubEvent } from "@evenrealities/even_hub_sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetPageStorage } from "../src/store/storage";
import { fakeFetch, ok, openFixture, storeFixture } from "./storekit";

/**
 * The real page in the store build: no mocked connection. A fake bridge (storage, position, glasses) and a fake
 * fetch stand in for the Even app and the services; the page, the local server and the engine are real.
 */
const LONDON = { latitude: 51.47, longitude: -0.4543, accuracy: 10 };
const AMS = { latitude: 52.3791, longitude: 4.9003, accuracy: 10 };

afterEach(() => {
  vi.doUnmock("@evenrealities/even_hub_sdk");
  vi.doUnmock("../src/core/net");
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  resetPageStorage();
});

const MAINS = { sky: () => import("../src/sky/main"), around: () => import("../src/around/main") };

type Spec = { textObject: { containerName: string; content: string }[] };

async function boot(app: "sky" | "around", options: { settings?: object; fix?: typeof LONDON; store?: boolean } = {}) {
  const store = options.store ?? true;
  vi.resetModules();
  resetPageStorage();
  if (store) vi.stubEnv("VITE_STORE", "1");
  vi.stubGlobal("location", { search: "?k=key&intro=0&load=off", protocol: "http:", host: "localhost" });
  // No body: the phone page (set-up screen) draws nothing in this test.
  vi.stubGlobal("document", { getElementById: () => null, hidden: false });
  const service = fakeFetch((url) => {
    if (url.startsWith("https://fr24api.")) return ok(storeFixture("fr24-light.json"));
    if (url.startsWith("https://api.tomtom.com/")) return ok(storeFixture("tomtom-incidents.json"));
    if (url.includes("overpass") || url.includes("maps.mail.ru")) return ok(openFixture("overpass.json"));
    return new Response("no", { status: 404 });
  });
  vi.stubGlobal("fetch", service);

  const storage = new Map<string, string>();
  if (options.settings) storage.set(`g2hud.settings.${app}`, JSON.stringify(options.settings));
  const created: Spec[] = [];
  const upgrades: { containerName: string; content: string }[] = [];
  const shutDown = vi.fn(async () => true);
  let handler: ((e: EvenHubEvent) => void) | null = null;
  const fix = options.fix ?? LONDON;
  const bridge = {
    getLocalStorage: async (k: string) => storage.get(k) ?? "",
    setLocalStorage: async (k: string, v: string) => (storage.set(k, v), true),
    getAppLocation: async () => fix,
    startAppLocationUpdates: async () => true,
    stopAppLocationUpdates: async () => true,
    onAppLocationChanged: () => () => {},
    createStartUpPageContainer: async (spec: Spec) => (created.push(spec), StartUpPageCreateResult.success),
    textContainerUpgrade: async (u: { containerName: string; content: string }) => (upgrades.push(u), true),
    updateImageRawData: async () => ImageRawDataUpdateResult.success,
    onEvenHubEvent: (h: (e: EvenHubEvent) => void) => ((handler = h), () => {}),
    shutDownPageContainer: shutDown,
  };
  vi.doMock("@evenrealities/even_hub_sdk", async (importOriginal) => ({ ...(await importOriginal<typeof import("@evenrealities/even_hub_sdk")>()), waitForEvenAppBridge: async () => bridge }));
  await MAINS[app]();
  await vi.waitFor(() => expect(created).toHaveLength(1));
  /** The latest text of a container: the first page, then any update. */
  const text = (name: string) => [...upgrades].reverse().find((u) => u.containerName === name)?.content ?? created[0]!.textObject.find((t) => t.containerName === name)?.content;
  const send = (eventType: OsEventTypeList) => handler!({ sysEvent: { eventType } } as EvenHubEvent);
  return { created: created[0]!, text, service, shutDown, storage, send };
}

describe("Sky in the store build", () => {
  it("shows the aircraft of the user's provider, found from the phone's position", async () => {
    const page = await boot("sky", { settings: { aircraft: { provider: "fr24", key: "FR-KEY-1" } } });
    await vi.waitFor(() => expect(page.text("list")).toContain("34242B11"));
    // BAW123 is the nearest: it is in the picture, and the list shows the ones after it.
    expect(page.service.calls.some((c) => c.url.startsWith("https://fr24api.flightradar24.com/"))).toBe(true);
    page.send(OsEventTypeList.SYSTEM_EXIT_EVENT);
  });

  it("tells a first-time user what to do, never a black screen", async () => {
    const page = await boot("sky");
    await vi.waitFor(() => expect(page.text("list")!.split("\n").join(" ")).toBe("Open Sky on your phone to finish set-up."));
    // Nothing was requested: there is no key.
    expect(page.service.calls).toHaveLength(0);
    page.send(OsEventTypeList.SYSTEM_EXIT_EVENT);
  });

  it("a double tap opens the system exit dialog (mode 1)", async () => {
    const page = await boot("sky", { settings: { aircraft: { provider: "fr24", key: "FR-KEY-1" } } });
    page.send(OsEventTypeList.DOUBLE_CLICK_EVENT);
    expect(page.shutDown).toHaveBeenCalledTimes(1);
    expect(page.shutDown).toHaveBeenCalledWith(1);
    page.send(OsEventTypeList.SYSTEM_EXIT_EVENT);
  });
});

describe("Around in the store build", () => {
  it("shows the TomTom incidents of the user's key on the rows, and the map is the Overpass tile", async () => {
    const page = await boot("around", { fix: AMS, settings: { traffic: { tomtomKey: "TT-KEY-1" } } });
    await vi.waitFor(() => expect(page.text("row1")).toMatch(/Accident/));
    expect(page.service.calls.some((c) => c.url.startsWith("https://overpass-api.de/"))).toBe(true);
    expect(page.service.calls.some((c) => c.url.startsWith("https://api.tomtom.com/"))).toBe(true);
    page.send(OsEventTypeList.SYSTEM_EXIT_EVENT);
  });

  it("opens with no keys at all: the map works, there is nothing to report", async () => {
    const page = await boot("around", { fix: AMS });
    await vi.waitFor(() => expect(page.service.calls.some((c) => c.url.includes("overpass"))).toBe(true));
    await vi.waitFor(() => expect(page.text("row1")).toBe("No incident data for this area."));
    page.send(OsEventTypeList.SYSTEM_EXIT_EVENT);
  });

  it("a double tap opens the system exit dialog (mode 1)", async () => {
    const page = await boot("around", { fix: AMS });
    page.send(OsEventTypeList.DOUBLE_CLICK_EVENT);
    expect(page.shutDown).toHaveBeenCalledWith(1);
    page.send(OsEventTypeList.SYSTEM_EXIT_EVENT);
  });
});

describe("the sideload build is unchanged", () => {
  it.each(["sky", "around"] as const)("%s still goes to the server, and a double tap opens the exit dialog", async (app) => {
    const names: (string | undefined)[] = [];
    vi.resetModules();
    vi.stubGlobal("location", { search: "?k=key&intro=0&load=off", protocol: "http:", host: "localhost" });
    vi.stubGlobal("document", { getElementById: () => null });
    vi.doMock("../src/core/net", () => ({
      MISSING_KEY_MESSAGE: "No pairing key.",
      connectServer: (_m: unknown, _c: unknown, name?: string) => (names.push(name), { send: () => {}, sendBinary: () => {}, isOpen: () => false, close: () => {} }),
    }));
    const created: unknown[] = [];
    const shutDown = vi.fn(async () => true);
    let handler: ((e: EvenHubEvent) => void) | null = null;
    const bridge = {
      getAppLocation: async () => null,
      startAppLocationUpdates: async () => true,
      stopAppLocationUpdates: async () => true,
      onAppLocationChanged: () => () => {},
      createStartUpPageContainer: async (s: unknown) => (created.push(s), StartUpPageCreateResult.success),
      textContainerUpgrade: async () => true,
      updateImageRawData: async () => ImageRawDataUpdateResult.success,
      onEvenHubEvent: (h: (e: EvenHubEvent) => void) => ((handler = h), () => {}),
      shutDownPageContainer: shutDown,
    };
    vi.doMock("@evenrealities/even_hub_sdk", async (importOriginal) => ({ ...(await importOriginal<typeof import("@evenrealities/even_hub_sdk")>()), waitForEvenAppBridge: async () => bridge }));
    await MAINS[app]();
    await vi.waitFor(() => expect(created).toHaveLength(1));
    expect(names).toEqual([app]);
    handler!({ sysEvent: { eventType: OsEventTypeList.DOUBLE_CLICK_EVENT } } as EvenHubEvent);
    expect(shutDown).toHaveBeenCalledWith(1);
    handler!({ sysEvent: { eventType: OsEventTypeList.SYSTEM_EXIT_EVENT } } as EvenHubEvent);
  });
});
