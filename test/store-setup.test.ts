import { describe, expect, it } from "vitest";
import { SETUPS, setupFor } from "../src/store/setup/apps";
import { applySection, effectiveValues, getPath, guideFor, hasSaved, maskKey, removeSection, sectionValues, setPath, validate, type Section } from "../src/store/setup/model";
import { testAircraft, testTraffic } from "../src/store/setup/tests";
import { APP_NAMES, SCHEMAS } from "../src/store/settings";
import { currentStatus, publishStatus, setupStatus, statusFromMessage } from "../src/store/status";
import { fakeFetch, ok, status, storeFixture } from "./storekit";
import { isLocalDevHost, mirroredStorage } from "../src/store/storage";
import { memoryStorage, type SettingsStorage } from "../src/store/settings";
import { needsSetup } from "../src/store/setup/model";

const sky = SETUPS.sky!.sections[0]!;
const [flight, traffic] = SETUPS.around!.sections as [Section, Section];

describe("paths", () => {
  it("reads and writes nested values without changing the input", () => {
    const root = { a: { b: 1, c: 2 } };
    const next = setPath(root, ["a", "b"], 5);
    expect(next).toEqual({ a: { b: 5, c: 2 } });
    expect(root).toEqual({ a: { b: 1, c: 2 } });
    expect(setPath({}, ["x", "y"], "v")).toEqual({ x: { y: "v" } });
    expect(setPath({ a: 1, b: 2 }, ["a"], undefined)).toEqual({ b: 2 });
    expect(getPath(root, ["a", "c"])).toBe(2);
    expect(getPath(root, ["z", "c"])).toBeUndefined();
  });
});

describe("a section's values", () => {
  it("starts with the default service and no key", () => {
    expect(sectionValues(sky, {})).toEqual({ provider: "fr24", key: "" });
    expect(hasSaved(sky, {})).toBe(false);
  });

  it("reads saved settings, and a choice alone is not 'saved'", () => {
    expect(sectionValues(sky, { aircraft: { provider: "airlabs", key: "abc" } })).toEqual({ provider: "airlabs", key: "abc" });
    expect(hasSaved(sky, { aircraft: { provider: "airlabs", key: "abc" } })).toBe(true);
    expect(hasSaved(sky, { aircraft: { provider: "airlabs", key: "" } })).toBe(false);
  });

  it("writes values into the settings and removes a section", () => {
    const saved = applySection<"around">(flight, {}, { provider: "airlabs", key: " abc " });
    expect(saved).toEqual({ aircraft: { provider: "airlabs", key: "abc" } });
    expect(SCHEMAS.around.safeParse(saved).success).toBe(true);
    const both = applySection<"around">(traffic, saved, { tomtomKey: "tt" });
    expect(both).toEqual({ aircraft: { provider: "airlabs", key: "abc" }, traffic: { tomtomKey: "tt" } });
    expect(removeSection<"around">(flight, both)).toEqual({ traffic: { tomtomKey: "tt" } });
    expect(removeSection<"around">(traffic, both)).toEqual({ aircraft: { provider: "airlabs", key: "abc" } });
  });

  it("asks for a key in plain words", () => {
    expect(validate(sky, { provider: "fr24", key: "" })).toEqual({ key: "Paste your key." });
    expect(validate(sky, { provider: "fr24", key: "  " })).toEqual({ key: "Paste your key." });
    expect(validate(sky, { provider: "fr24", key: "abc" })).toEqual({});
    expect(validate(sky, { provider: "fr24", key: "x".repeat(513) })).toEqual({ key: "Use 512 characters or fewer." });
  });

  it("checks a pattern when a field has one", () => {
    const repo: Section = { ...sky, fields: [{ id: "repo", label: "Repo", kind: "text", path: ["github", "repo"], pattern: { re: /^[\w.-]+\/[\w.-]+$/, message: "Use owner/name." } }] };
    expect(validate(repo, { repo: "nope" })).toEqual({ repo: "Use owner/name." });
    expect(validate(repo, { repo: "a/b" })).toEqual({});
    expect(validate(repo, { repo: "" })).toEqual({});
  });
});

describe("masking", () => {
  it("shows the last 4 characters of a long key and nothing of a short one", () => {
    expect(maskKey("sk-abcdefgh1234")).toBe("•••• 1234");
    expect(maskKey(" sk-abcdefgh1234 ")).toBe("•••• 1234");
    expect(maskKey("abc123")).toBe("••••");
    expect(maskKey("sk-abcdefgh1234")).not.toContain("abcdefgh");
  });

  it("a secret the user did not touch keeps its saved value; a typed one wins", () => {
    const saved = { provider: "fr24", key: "SAVED-KEY-1234" };
    expect(effectiveValues(sky, saved, {})).toEqual(saved);
    expect(effectiveValues(sky, saved, { key: "" })).toEqual(saved);
    expect(effectiveValues(sky, saved, { key: " NEW " })).toEqual({ provider: "fr24", key: " NEW " });
    expect(effectiveValues(sky, saved, { provider: "airlabs" })).toEqual({ provider: "airlabs", key: "SAVED-KEY-1234" });
  });
});

describe("the apps' set-up definitions", () => {
  it("name every connection with a guide, a link and a test", () => {
    for (const app of ["sky", "around"] as const) {
      for (const section of SETUPS[app]!.sections) {
        for (const provider of ["fr24", "adsbx-rapidapi", "airlabs"]) {
          const g = guideFor(section, { provider });
          expect(g.text.length).toBeGreaterThan(10);
          expect(g.href).toMatch(/^https:\/\//);
        }
        expect(section.test).toBeTypeOf("function");
      }
    }
  });

  it("show the right guide for each service", () => {
    expect(guideFor(sky, { provider: "fr24" }).href).toContain("fr24api.flightradar24.com");
    expect(guideFor(sky, { provider: "airlabs" }).href).toBe("https://airlabs.co/");
    expect(guideFor(sky, { provider: "adsbx-rapidapi" }).href).toContain("rapidapi.com");
  });

  it("write only settings that pass the app's schema", () => {
    for (const app of ["sky", "around"] as const) {
      let settings = {} as Record<string, unknown>;
      for (const section of SETUPS[app]!.sections) {
        const values = Object.fromEntries(section.fields.map((f) => [f.id, f.kind === "secret" ? "key-12345678" : (f.defaultValue ?? "")]));
        settings = applySection<"around">(section, settings as never, values) as Record<string, unknown>;
      }
      expect(SCHEMAS[app].safeParse(settings).success).toBe(true);
    }
  });

  it("give every field a unique id and a path in its app's settings", () => {
    for (const app of ["sky", "around"] as const) {
      const ids = SETUPS[app]!.sections.flatMap((s) => s.fields.map((f) => f.id));
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it("give an app with no set-up a note and no sections", () => {
    for (const app of APP_NAMES.filter((a) => !SETUPS[a])) {
      expect(setupFor(app).sections).toEqual([]);
      expect(setupFor(app).intro).toMatch(/not ready/);
    }
  });
});

describe("the Test buttons", () => {
  it("say the key works", async () => {
    const f = fakeFetch(() => ok(storeFixture("fr24-light.json")));
    const result = await testAircraft({ provider: "fr24", key: "KEY" }, f);
    expect(result).toEqual({ ok: true, message: "Key works. 2 aircraft near London Heathrow." });
    expect(f.calls).toHaveLength(1);
  });

  it("make one call, with the key typed now", async () => {
    const f = fakeFetch(() => ok(storeFixture("airlabs.json")));
    await testAircraft({ provider: "airlabs", key: "TYPED" }, f);
    expect(f.calls).toHaveLength(1);
    expect(new URL(f.calls[0]!.url).searchParams.get("api_key")).toBe("TYPED");
  });

  it("map a wrong key, no credits, a limit and no network to plain words", async () => {
    const run = (r: () => Response) => testAircraft({ provider: "fr24", key: "KEY" }, fakeFetch(r));
    expect(await run(() => status(401))).toEqual({ ok: false, message: "Flight data key was refused. Check it on your phone." });
    expect(await run(() => status(402))).toEqual({ ok: false, message: "Flight data credits are used up." });
    expect(await run(() => status(429))).toEqual({ ok: false, message: "Too many flight data requests. Waiting." });
    const down = await testAircraft({ provider: "fr24", key: "KEY" }, fakeFetch(() => { throw new TypeError("Failed to fetch"); }));
    expect(down).toEqual({ ok: false, message: "No connection to flight data." });
  });

  it("read an AirLabs answer that is an error with status 200", async () => {
    const f = fakeFetch(() => ok(storeFixture("airlabs-key-error.json")));
    expect(await testAircraft({ provider: "airlabs", key: "BAD" }, f)).toEqual({ ok: false, message: "Flight data key was refused. Check it on your phone." });
  });

  it("ask for a key before they call anything", async () => {
    const f = fakeFetch(() => ok("{}"));
    expect(await testAircraft({ provider: "fr24", key: " " }, f)).toEqual({ ok: false, message: "Paste your key first." });
    expect(await testTraffic({ tomtomKey: "" }, f)).toEqual({ ok: false, message: "Paste your key first." });
    expect(f.calls).toHaveLength(0);
  });

  it("test the TomTom key and name the traffic service in errors", async () => {
    const good = await testTraffic({ tomtomKey: "TT" }, fakeFetch(() => ok(storeFixture("tomtom-incidents.json"))));
    expect(good.ok).toBe(true);
    expect(await testTraffic({ tomtomKey: "TT" }, fakeFetch(() => status(403)))).toEqual({ ok: false, message: "Traffic data key was refused. Check it on your phone." });
  });
});

describe("the status line", () => {
  const osint = (over: object) => ({ type: "osint" as const, data: { connected: true, error: null, at: 1, me: { lat: 1, lon: 2, source: "gps" as const, area: null, heading: null }, items: [], aircraft: [], vehicles: [], ...over } });
  const planes = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i), callsign: null, lat: 1, lon: 1, altitude_ft: 1, track: 1, speed_kt: 1, emergency: false, trail: [] }));

  it("says what is live, in the plain words of the brief", () => {
    expect(statusFromMessage("sky", osint({ aircraft: planes(12) }) as never)).toEqual({ kind: "live", text: "Connected · 12 aircraft" });
    expect(statusFromMessage("sky", osint({ aircraft: planes(1) }) as never)).toEqual({ kind: "live", text: "Connected · 1 aircraft" });
    expect(statusFromMessage("around", osint({ aircraft: planes(2) }) as never)).toEqual({ kind: "live", text: "Connected · 2 aircraft · 0 incidents" });
    expect(statusFromMessage("sky", osint({ me: null }) as never)).toEqual({ kind: "live", text: "Connected · waiting for your position" });
  });

  it("says what failed", () => {
    expect(statusFromMessage("sky", osint({ error: "No connection to flight data." }) as never)).toEqual({ kind: "problem", text: "No connection to flight data." });
    expect(statusFromMessage("sky", { type: "error", message: "Boom." })).toEqual({ kind: "problem", text: "Boom." });
    expect(statusFromMessage("sky", { type: "status", text: "x" })).toBeNull();
  });

  it("says what set-up is missing, and Ready when nothing is", () => {
    expect(setupStatus("sky", {})).toEqual({ kind: "setup", text: "Needs set-up: flight data key" });
    expect(setupStatus("sky", { aircraft: { provider: "fr24", key: "k" } })).toEqual({ kind: "starting", text: "Ready" });
    expect(setupStatus("around", {})).toEqual({ kind: "starting", text: "Ready" });
  });

  it("keeps the last status per app", () => {
    publishStatus("hackos", { kind: "live", text: "x" });
    expect(currentStatus("hackos")).toEqual({ kind: "live", text: "x" });
  });
});

describe("the browser preview note", () => {
  it("can show only on a local development host, never to a person who installed the app", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]", "sky.localhost", "LOCALHOST"]) expect(isLocalDevHost(host)).toBe(true);
    for (const host of ["", "evenrealities.com", "hub.evenrealities.com", "localhost.example.com", "notlocalhost", "192.168.1.20", "10.0.0.2", "example.test"]) expect(isLocalDevHost(host)).toBe(false);
  });
});

describe("storage with a copy", () => {
  const broken = (): SettingsStorage => ({
    get: async () => {
      throw new Error("no read");
    },
    set: async () => {
      throw new Error("no write");
    },
  });

  it("writes both and reads the copy when the first is empty or fails", async () => {
    const first = memoryStorage();
    const second = memoryStorage();
    const both = mirroredStorage(first, second);
    await both.set("k", "v");
    expect(first.data.get("k")).toBe("v");
    expect(second.data.get("k")).toBe("v");
    first.data.delete("k");
    expect(await both.get("k")).toBe("v");
    expect(await mirroredStorage(broken(), second).get("k")).toBe("v");
    expect(await both.get("none")).toBeNull();
  });

  it("keeps a key when one storage fails, and says so only when both fail", async () => {
    const copy = memoryStorage();
    await mirroredStorage(broken(), copy).set("k", "v");
    expect(copy.data.get("k")).toBe("v");
    const main = memoryStorage();
    await mirroredStorage(main, broken()).set("k", "v");
    expect(main.data.get("k")).toBe("v");
    await expect(mirroredStorage(broken(), broken()).set("k", "v")).rejects.toThrow("no write");
    expect(mirroredStorage(main, null)).toBe(main);
  });
});

describe("what still needs set-up", () => {
  it("counts a needed section until its key is saved, and never an optional one", () => {
    expect(needsSetup(sky, {})).toBe(true);
    expect(needsSetup(sky, { aircraft: { provider: "fr24", key: "k" } })).toBe(false);
    expect(needsSetup(flight, {})).toBe(false);
    expect(needsSetup(traffic, {})).toBe(false);
  });
});
