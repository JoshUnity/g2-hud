import { describe, expect, it } from "vitest";
import { OsintSchema } from "../src/core/protocol";
import { demoScene } from "../src/sky/demo";
import { footerText } from "../src/sky/render";
import { SOURCE_NAMES } from "../src/store/aircraft";

/** The Sky scenes of the store listing: the footer names the provider the user chose, never a receiver. */
const NAMES = ["store-live", "store-emergency", "store-cruise"];

describe("the store scenes of Sky", () => {
  it.each(NAMES)("%s passes the protocol and names a store provider", (name) => {
    const scene = demoScene(`?demo=${name}`)!;
    expect(OsintSchema.safeParse(scene.osint).success).toBe(true);
    expect(Object.values(SOURCE_NAMES)).toContain(scene.osint!.aircraftSource);
    expect(scene.osint!.aircraft.length).toBeGreaterThan(0);
    expect(scene.osint!.at).toBe(scene.nowS);
  });

  it.each(NAMES)("%s has a footer with the provider and not the Pi receiver", (name) => {
    const footer = footerText(demoScene(`?demo=${name}`)!.osint!.aircraftSource);
    expect(footer).toBe("ADS-B  ·  FLIGHTRADAR24");
    expect(footer).not.toMatch(/PI RECEIVER/);
  });

  it("the emergency scene has one aircraft in an emergency, the others have none", () => {
    expect(demoScene("?demo=store-emergency")!.osint!.aircraft.filter((p) => p.emergency)).toHaveLength(1);
    expect(demoScene("?demo=store-live")!.osint!.aircraft.some((p) => p.emergency)).toBe(false);
  });

  it("the sideload scenes keep the board's footer", () => {
    expect(demoScene("?demo=1")!.osint!.aircraftSource).toBeUndefined();
  });
});
