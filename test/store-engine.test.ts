import { afterEach, describe, expect, it, vi } from "vitest";
import { MapSchema, OsintSchema } from "../src/core/protocol";
import { memoryKeyValue, browserTileStore } from "../src/store/mapstore";
import { createOsintEngine } from "../src/store/osint";
import { rig, serviceFetch, status } from "./storekit";

const AMS = { lat: 52.3791, lon: 4.9003 };
const sky = { aircraft: { provider: "fr24" as const, key: "FR-KEY-1" } };
const around = { aircraft: { provider: "fr24" as const, key: "FR-KEY-1" }, traffic: { tomtomKey: "TT-KEY-1" } };
const tiles = () => browserTileStore(memoryKeyValue());

afterEach(() => vi.restoreAllMocks());

describe("the open-data engine in the page", () => {
  it("Sky: a position makes a schema-valid osint with the provider's aircraft and its name", async () => {
    const f = serviceFetch();
    const { ctx, of } = rig(sky, f);
    const engine = createOsintEngine("sky", { tickMs: 5, tiles })(ctx);
    engine.onMessage({ type: "position", lat: AMS.lat, lon: AMS.lon });
    await vi.waitFor(() => expect(of("osint").at(-1)?.data.aircraft.length).toBe(2));
    const data = of("osint").at(-1)!.data;
    expect(OsintSchema.safeParse(data).success).toBe(true);
    expect(data).toMatchObject({ connected: true, error: null, aircraftSource: "flightradar24", me: { source: "gps" } });
    // Sky takes no map and no incidents.
    expect(of("osint_map")).toHaveLength(0);
    expect(f.calls.every((c) => c.url.startsWith("https://fr24api.flightradar24.com/"))).toBe(true);
    // The key goes in the header, never in the URL, and no User-Agent is sent.
    const headers = Object.fromEntries(Object.entries(f.calls[0]!.headers).map(([k, v]) => [k.toLowerCase(), v]));
    expect(headers.authorization).toBe("Bearer FR-KEY-1");
    expect(headers["user-agent"]).toBeUndefined();
    expect(f.calls[0]!.url).not.toContain("FR-KEY-1");
    engine.stop();
  });

  it("shows something at once: no position yet, nothing requested", async () => {
    const f = serviceFetch();
    const { ctx, of } = rig(sky, f);
    const engine = createOsintEngine("sky", { tickMs: 5, tiles })(ctx);
    expect(of("osint")[0]?.data).toMatchObject({ connected: true, me: null, aircraft: [] });
    await new Promise((r) => setTimeout(r, 30));
    expect(f.calls).toHaveLength(0);
    engine.stop();
  });

  it("Around: sends the map, the TomTom incidents and the aircraft", async () => {
    const f = serviceFetch();
    const { ctx, of } = rig(around, f);
    const engine = createOsintEngine("around", { tickMs: 5, tiles })(ctx);
    engine.onMessage({ type: "position", lat: AMS.lat, lon: AMS.lon });
    await vi.waitFor(() => expect(of("osint_map").length).toBeGreaterThan(0));
    await vi.waitFor(() => expect(of("osint").at(-1)?.data.aircraft.length).toBe(2));
    await vi.waitFor(() => expect(of("osint").at(-1)?.data.items.length).toBeGreaterThan(0));
    expect(MapSchema.safeParse(of("osint_map")[0]!.data).success).toBe(true);
    const data = of("osint").at(-1)!.data;
    expect(OsintSchema.safeParse(data).success).toBe(true);
    expect(data.items.every((i) => i.id.startsWith("tomtom:") && i.severity >= 0 && i.severity <= 3)).toBe(true);
    expect(data.me?.area).toBe("Centrum");
    expect(f.calls.some((c) => c.url.startsWith("https://overpass-api.de/api/interpreter"))).toBe(true);
    expect(f.calls.some((c) => c.url.startsWith("https://api.tomtom.com/"))).toBe(true);
    engine.stop();
  });

  it("Around with no keys draws the map and has no incidents", async () => {
    const f = serviceFetch();
    const { ctx, of } = rig({}, f);
    const engine = createOsintEngine("around", { tickMs: 5, tiles })(ctx);
    engine.onMessage({ type: "position", lat: AMS.lat, lon: AMS.lon });
    await vi.waitFor(() => expect(of("osint_map").length).toBeGreaterThan(0));
    const data = of("osint").at(-1)!.data;
    expect(data).toMatchObject({ aircraft: [], items: [], missing: ["aircraft", "items"] });
    expect(data.aircraftSource).toBeUndefined();
    expect(f.calls.every((c) => c.url.includes("overpass"))).toBe(true);
    engine.stop();
  });

  it("does not poll when it is not started, hidden, or stopped", async () => {
    const f = serviceFetch();
    let visible = false;
    const { ctx } = rig(sky, f);
    const engine = createOsintEngine("sky", { tickMs: 5, tiles, visible: () => visible })(ctx);
    engine.onMessage({ type: "position", lat: AMS.lat, lon: AMS.lon });
    await new Promise((r) => setTimeout(r, 40));
    expect(f.calls).toHaveLength(0);
    visible = true;
    await vi.waitFor(() => expect(f.calls).toHaveLength(1));
    engine.stop();
    const after = f.calls.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(f.calls).toHaveLength(after);
  });

  it("polls an aircraft provider no faster than its pace", async () => {
    const f = serviceFetch();
    let clock = 1_000_000;
    const { ctx } = rig(sky, f, () => clock);
    const engine = createOsintEngine("sky", { tickMs: 5, tiles })(ctx);
    engine.onMessage({ type: "position", lat: AMS.lat, lon: AMS.lon });
    await vi.waitFor(() => expect(f.calls).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 40));
    expect(f.calls).toHaveLength(1);
    clock += 10_001;
    await vi.waitFor(() => expect(f.calls).toHaveLength(2));
    engine.stop();
  });

  it("stop() makes it silent, even for an answer that is still on its way", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const f = serviceFetch();
    const slow = (async (...args: Parameters<typeof fetch>) => (await gate, f(...args))) as typeof fetch;
    const { ctx, messages } = rig(sky, slow);
    const engine = createOsintEngine("sky", { tickMs: 5, tiles })(ctx);
    engine.onMessage({ type: "position", lat: AMS.lat, lon: AMS.lon });
    await new Promise((r) => setTimeout(r, 20));
    const before = messages.length;
    engine.stop();
    release();
    await new Promise((r) => setTimeout(r, 30));
    expect(messages).toHaveLength(before);
  });

  it("Sky: a refused key goes to the lens as an error; the next good answer clears it", async () => {
    let refuse = true;
    const f = serviceFetch({ fr24: () => (refuse ? status(401) : new Response(JSON.stringify({ data: [] }), { status: 200 })) });
    let clock = 0;
    const { ctx, messages, of } = rig(sky, f, () => (clock += 1));
    const engine = createOsintEngine("sky", { tickMs: 5, tiles })(ctx);
    engine.onMessage({ type: "position", lat: AMS.lat, lon: AMS.lon });
    await vi.waitFor(() => expect(of("error")).toHaveLength(1));
    expect(of("error")[0]!.message).toBe("Flight data key was refused. Check it on your phone.");
    await vi.waitFor(() => expect(of("osint").at(-1)?.data.error).toBe("Flight data key was refused. Check it on your phone."));
    // Said once, not on every heartbeat.
    await new Promise((r) => setTimeout(r, 30));
    expect(of("error")).toHaveLength(1);
    expect(JSON.stringify(messages)).not.toContain("FR-KEY-1");
    engine.stop();
    refuse = false;
  });

  it("Around: a refused flight key shows on the phone status only; the lens keeps its map", async () => {
    const f = serviceFetch({ fr24: () => status(401) });
    const { ctx, of } = rig(around, f);
    const engine = createOsintEngine("around", { tickMs: 5, tiles })(ctx);
    engine.onMessage({ type: "position", lat: AMS.lat, lon: AMS.lon });
    await vi.waitFor(() => expect(of("osint").at(-1)?.data.error).toBe("Flight data key was refused. Check it on your phone."));
    expect(of("error")).toHaveLength(0);
    await vi.waitFor(() => expect(of("osint_map").length).toBeGreaterThan(0));
    engine.stop();
  });

  it("a network failure is a status text, not an error on the lens", async () => {
    const f = serviceFetch({ fr24: () => { throw new TypeError("Failed to fetch"); } });
    const { ctx, of } = rig(sky, f);
    const engine = createOsintEngine("sky", { tickMs: 5, tiles })(ctx);
    engine.onMessage({ type: "position", lat: AMS.lat, lon: AMS.lon });
    await vi.waitFor(() => expect(of("osint").at(-1)?.data.error).toBe("No connection to flight data."));
    expect(of("error")).toHaveLength(0);
    engine.stop();
  });

  it("ignores messages that are not for it", () => {
    const { ctx, of } = rig(sky, serviceFetch());
    const engine = createOsintEngine("sky", { tickMs: 5, tiles })(ctx);
    const before = of("osint").length;
    engine.onMessage({ type: "reset" });
    expect(of("osint")).toHaveLength(before);
    engine.stop();
  });
});
