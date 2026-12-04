import { describe, expect, it } from "vitest";
import { MapSchema, OsintSchema } from "../src/core/protocol";
import { demoScene } from "../src/around/demo";

/** The Around scenes of the store listing: incidents as the store's TomTom reader makes them, and a map from Overpass. */
const NAMES = ["store-live", "store-quiet", "store-traffic"];
/** Every title the TomTom reader can make (src/store/traffic.ts). */
const TITLES = ["Accident", "Road closed", "Lane closed", "Roadworks", "Road closed for roadworks", "Broken-down vehicle", "Dangerous conditions", "Ice on the road", "Flooding"];

describe("the store scenes of Around", () => {
  it.each(NAMES)("%s passes the protocol, with a map", (name) => {
    const scene = demoScene(name);
    expect(OsintSchema.safeParse(scene.osint).success).toBe(true);
    expect(MapSchema.safeParse(scene.map).success).toBe(true);
    expect(scene.osint!.me!.area).toBe("Harbour Quarter");
  });

  it.each(NAMES)("%s has only incidents the store can make", (name) => {
    for (const item of demoScene(name).osint!.items) {
      expect(item.id).toMatch(/^tomtom:/);
      expect(TITLES).toContain(item.title);
    }
  });

  it("the live scene has a severe incident to list, and the quiet one has none", () => {
    expect(demoScene("store-live").osint!.items.some((i) => i.severity >= 2)).toBe(true);
    expect(demoScene("store-quiet").osint!.items).toEqual([]);
  });

  it("the traffic scene has no aircraft (no flight data key)", () => {
    expect(demoScene("store-traffic").osint!.aircraft).toEqual([]);
  });

  it("the sideload scenes keep the sample's incidents", () => {
    expect(demoScene("1").osint!.items.map((i) => i.title)).toContain("Street market until 19:00");
  });
});
