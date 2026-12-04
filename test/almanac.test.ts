import { describe, expect, it } from "vitest";
import {
  almanacMarkdown,
  buildAlmanac,
  chineseNewYear,
  eclipticLongitude,
  lahiriAyanamsa,
  validBirth,
  type Almanac,
  type AlmanacBody,
  type BirthDate,
} from "../server/almanac";

/** Every person and date here is made up. "Sarah Chen" is the sample person of this repo. */
const today = new Date(2027, 5, 1);
const sample: BirthDate = { year: 1997, month: 11, day: 2 };

const on = (year: number | null, month: number, day: number, name = ""): Almanac =>
  buildAlmanac({ name, birth: { year, month, day }, today });
const rowOf = (almanac: Almanac, title: string, label: string) =>
  almanac.sections.find((section) => section.title === title)?.rows.find((row) => row.label === label);
const value = (almanac: Almanac, title: string, label: string): string | undefined => rowOf(almanac, title, label)?.value;
const titles = (almanac: Almanac): string[] => almanac.sections.map((section) => section.title);
/** The values of a section, in the order of `labels`. */
const values = (almanac: Almanac, title: string, labels: string[]): (string | undefined)[] =>
  labels.map((label) => value(almanac, title, label));

const WESTERN = "Western (tropical)", VEDIC = "Vedic (sidereal, Lahiri)", CHINESE = "Chinese";
const DATE = "Numerology of the date", NAME = "Numerology of the name", GEMATRIA = "Gematria of the name";
const CALENDARS = "Other calendars", POPULAR = "Popular signs";
const CALENDAR_LABELS = ["Julian calendar", "Hebrew", "Islamic (tabular)", "Persian (Solar Hijri)", "Ethiopian"];
const MAYA_LABELS = ["Maya Long Count", "Tzolk'in", "Haab'"];
const CIPHERS = ["Full Reduction", "Reverse Full Reduction", "English Ordinal", "Reverse Ordinal", "Sumerian", "Chaldean"];

const longitudes = (iso: string, expected: Record<AlmanacBody, number>): void => {
  for (const [body, degrees] of Object.entries(expected)) {
    const got = eclipticLongitude(body as AlmanacBody, new Date(iso));
    expect(Math.abs(got - degrees), `${body}: ${got.toFixed(2)}`).toBeLessThan(0.5);
  }
};

describe("sky positions", () => {
  it("gives the tropical longitudes of the reference instant", () => {
    longitudes("1997-11-02T21:00:00Z", {
      Sun: 220.49, Moon: 248.74, Mercury: 232.74, Venus: 267.51, Mars: 265.28,
      Jupiter: 313.27, Saturn: 15.01, Uranus: 304.92, Neptune: 297.38, Pluto: 244.54,
    });
  });

  it("gives the well-known longitudes of J2000.0", () => {
    longitudes("2000-01-01T12:00:00Z", {
      Sun: 280.37, Moon: 223.32, Mercury: 271.89, Venus: 241.57, Mars: 327.96,
      Jupiter: 25.25, Saturn: 40.4, Uranus: 314.81, Neptune: 303.19, Pluto: 251.45,
    });
  });

  it("gives the Lahiri ayanamsa: 23°49′ in November 1997, 23.853° at 2000.0", () => {
    const degrees = lahiriAyanamsa(new Date("1997-11-02T21:00:00Z"));
    expect([Math.floor(degrees), Math.floor((degrees % 1) * 60)]).toEqual([23, 49]);
    expect(lahiriAyanamsa(new Date("2000-01-01T00:00:00Z"))).toBeCloseTo(23.853, 6);
  });
});

describe("the reference date, 2 November 1997", () => {
  const almanac = on(1997, 11, 2, "Sarah Chen");

  it("has all eight sections in order", () => {
    expect(titles(almanac)).toEqual([WESTERN, VEDIC, CHINESE, DATE, NAME, GEMATRIA, CALENDARS, POPULAR]);
    expect(almanac.headline).toBe("Scorpio  ·  Fire Ox  ·  Life path 3");
  });

  it("puts the Sun at 10° Scorpio and the planets in their signs", () => {
    expect(rowOf(almanac, WESTERN, "Sun")).toEqual({ label: "Sun", value: "Scorpio 10°", note: "intense, private, determined" });
    const planets = ["Mercury", "Venus", "Mars", "Jupiter", "Saturn", "Uranus", "Neptune", "Pluto"];
    expect(values(almanac, WESTERN, planets)).toEqual([
      "Scorpio", "Sagittarius", "Sagittarius", "Aquarius", "Aries", "Aquarius", "Capricorn", "Sagittarius",
    ]);
  });

  it("marks the Moon as uncertain: it changes sign on that day", () => {
    expect(rowOf(almanac, WESTERN, "Moon")).toEqual({ label: "Moon", value: "Scorpio or Sagittarius", note: "birth time needed" });
  });

  it("moves the signs back by the ayanamsa for the Vedic section", () => {
    expect(values(almanac, VEDIC, ["Sun", "Moon", "Moon nakshatra"])).toEqual(["Tula (Libra)", "Vrishchika (Scorpio)", "Anuradha"]);
  });

  it("gives the Chinese year, the three pillars and the Nine Star Ki star", () => {
    expect(rowOf(almanac, CHINESE, "Year animal")).toEqual({
      label: "Year animal", value: "Fire Ox (yin), Ding Chou", note: "steady, patient, dependable",
    });
    expect(values(almanac, CHINESE, ["BaZi year pillar", "BaZi month pillar", "BaZi day pillar", "Nine Star Ki"])).toEqual([
      "Ding Chou (Fire Ox)", "Geng Xu (Metal Dog)", "Wu Shen (Earth Monkey)", "3 Tree",
    ]);
    expect(rowOf(almanac, CHINESE, "BaZi hour pillar")).toBeUndefined();
  });

  it("gives the numbers of the date", () => {
    // 1+9+9+7 + 1+1 + 0+2 = 30 → 3. Personal year 2027: 1+1 + 0+2 + 2+0+2+7 = 15 → 6.
    expect(rowOf(almanac, DATE, "Life path")).toEqual({ label: "Life path", value: "3 (30)", note: "creative, expressive, sociable" });
    expect(values(almanac, DATE, ["Birthday number", "Personal year (2027)", "Tarot birth card", "Tarot year card (2027)"])).toEqual([
      "2", "6", "III The Empress", "XV The Devil",
    ]);
  });

  it("converts the date to the other calendars", () => {
    expect(values(almanac, CALENDARS, CALENDAR_LABELS)).toEqual([
      "20 October 1997", "2 Cheshvan 5758", "1 Rajab 1418", "11 Aban 1376", "23 Tikimt 1990",
    ]);
    expect(values(almanac, CALENDARS, [...MAYA_LABELS, "Day of the week"])).toEqual(["12.19.4.11.12", "1 Eb'", "10 Sak'", "Sunday"]);
    expect(rowOf(almanac, CALENDARS, "Hebrew")?.note).toBe("after sunset: the next day");
    expect(rowOf(almanac, CALENDARS, "Islamic (tabular)")?.note).toBe("after sunset: the next day");
  });

  it("gives the popular signs, with the warning", () => {
    expect(values(almanac, POPULAR, ["Celtic tree", "Egyptian sign", "Medicine wheel", "Birthstone", "Birth flower"])).toEqual([
      "Reed", "Sekhmet", "Snake", "Topaz/citrine", "Chrysanthemum",
    ]);
    expect(almanac.sections.at(-1)?.note).toBe("These are 20th-century inventions, not ancient calendars.");
  });

  it("puts a note on the Sun, the animal and the life path only, of six words at most", () => {
    const noted = almanac.sections.flatMap((section) => section.rows.filter((row) => row.note).map((row) => row.label));
    expect(noted).toEqual(["Sun", "Moon", "Year animal", "Life path", "Hebrew", "Islamic (tabular)"]);
    for (const label of [rowOf(almanac, WESTERN, "Sun"), rowOf(almanac, CHINESE, "Year animal"), rowOf(almanac, DATE, "Life path")]) {
      expect(label?.note?.split(" ").length).toBeLessThanOrEqual(6);
    }
  });
});

describe("independent reference dates", () => {
  it("1 January 2000", () => {
    const almanac = on(2000, 1, 1);
    expect(values(almanac, CALENDARS, CALENDAR_LABELS)).toEqual([
      "19 December 1999", "23 Tevet 5760", "24 Ramadan 1420", "11 Dey 1378", "22 Tahsas 1992",
    ]);
    expect(values(almanac, CALENDARS, [...MAYA_LABELS, "Day of the week"])).toEqual(["12.19.6.15.2", "11 Ik'", "10 K'ank'in", "Saturday"]);
    expect(value(almanac, CHINESE, "BaZi day pillar")).toBe("Wu Wu (Earth Horse)");
    expect(value(almanac, WESTERN, "Sun")).toBe("Capricorn 10°");
  });

  it("the end of the 13th bak'tun, 21 December 2012", () => {
    expect(values(on(2012, 12, 21), CALENDARS, MAYA_LABELS)).toEqual(["13.0.0.0.0", "4 Ajaw", "3 K'ank'in"]);
  });

  it("Hebrew, Persian and Ethiopian dates of well-known days", () => {
    expect(value(on(1948, 5, 14), CALENDARS, "Hebrew")).toBe("5 Iyar 5708");
    expect(value(on(1979, 2, 11), CALENDARS, "Persian (Solar Hijri)")).toBe("22 Bahman 1357");
    expect(value(on(2024, 3, 20), CALENDARS, "Persian (Solar Hijri)")).toBe("1 Farvardin 1403");
    expect(value(on(2007, 9, 12), CALENDARS, "Ethiopian")).toBe("1 Meskerem 2000");
  });

  it("names the two Adars of a Hebrew leap year", () => {
    expect(value(on(2000, 2, 29), CALENDARS, "Hebrew")).toBe("23 Adar I 5760");
    expect(value(on(2000, 3, 20), CALENDARS, "Hebrew")).toBe("13 Adar II 5760");
  });

  it("finds Chinese New Year, also when the simple rule has two new moons to choose from", () => {
    const dates = [1985, 1997, 1998, 2000, 2012, 2024, 2033, 2034].map((year) => {
      const { month, day } = chineseNewYear(year);
      return `${year}-${month}-${day}`;
    });
    expect(dates).toEqual(["1985-2-20", "1997-2-7", "1998-1-28", "2000-2-5", "2012-1-23", "2024-2-10", "2033-1-31", "2034-2-19"]);
  });
});

describe("the date-only rule", () => {
  it("gives two Sun signs on a cusp date", () => {
    // The March equinox of 2000 was at 07:35 UT on 20 March.
    const almanac = on(2000, 3, 20);
    expect(rowOf(almanac, WESTERN, "Sun")).toEqual({ label: "Sun", value: "Pisces or Aries", note: "birth time needed" });
    expect(almanac.headline).toBe("Pisces or Aries  ·  Metal Dragon  ·  Life path 7");
    expect(value(on(2000, 3, 19), WESTERN, "Sun")).toBe("Pisces 29°");
    expect(value(on(2000, 3, 21), WESTERN, "Sun")).toBe("Aries 1°");
  });

  it("keeps the old animal year in January, before Chinese New Year", () => {
    const almanac = on(2000, 1, 15);
    expect(value(almanac, CHINESE, "Year animal")).toBe("Earth Rabbit (yin), Ji Mao");
    expect(value(almanac, CHINESE, "BaZi year pillar")).toBe("Ji Mao (Earth Rabbit)");
    expect(value(almanac, CHINESE, "Nine Star Ki")).toBe("1 Water");
    expect(almanac.headline).toBe("Capricorn  ·  Earth Rabbit  ·  Life path 9");
  });

  it("follows the Ox year from 7 February 1997 to 27 January 1998", () => {
    const animal = (year: number, month: number, day: number) => value(on(year, month, day), CHINESE, "Year animal");
    expect(animal(1997, 2, 6)).toBe("Fire Rat (yang), Bing Zi");
    expect(animal(1997, 2, 8)).toBe("Fire Ox (yin), Ding Chou");
    expect(animal(1998, 1, 27)).toBe("Fire Ox (yin), Ding Chou");
    expect(animal(1998, 1, 29)).toBe("Earth Tiger (yang), Wu Yin");
  });

  it("gives both animal years on the day of Chinese New Year", () => {
    const almanac = on(2000, 2, 5);
    expect(rowOf(almanac, CHINESE, "Year animal")).toEqual({
      label: "Year animal", value: "Earth Rabbit (yin), Ji Mao or Metal Dragon (yang), Geng Chen", note: "birth time needed",
    });
    expect(almanac.headline).toBe("Aquarius  ·  Earth Rabbit or Metal Dragon  ·  Life path 9");
  });

  it("gives both BaZi years and months on the day of Lichun", () => {
    // Lichun of 2000 was at 12:40 UT on 4 February. Chinese New Year came a day later.
    const almanac = on(2000, 2, 4);
    const labels = ["BaZi year pillar", "BaZi month pillar", "Nine Star Ki"];
    expect(values(almanac, CHINESE, labels)).toEqual([
      "Ji Mao (Earth Rabbit) or Geng Chen (Metal Dragon)", "Ding Chou (Fire Ox) or Wu Yin (Earth Tiger)", "1 Water or 9 Fire",
    ]);
    for (const label of labels) expect(rowOf(almanac, CHINESE, label)?.note).toBe("birth time needed");
    expect(value(almanac, CHINESE, "Year animal")).toBe("Earth Rabbit (yin), Ji Mao");
    expect(values(on(2000, 2, 6), CHINESE, labels)).toEqual(["Geng Chen (Metal Dragon)", "Wu Yin (Earth Tiger)", "9 Fire"]);
  });
});

describe("missing input", () => {
  it("works from a day and a month: no year, no sky but the Sun", () => {
    const almanac = on(null, 11, 2, "Sarah Chen");
    expect(titles(almanac)).toEqual([WESTERN, DATE, NAME, GEMATRIA, POPULAR]);
    expect(almanac.sections[0]?.rows).toEqual([{ label: "Sun", value: "Scorpio", note: "intense, private, determined" }]);
    expect(almanac.sections[1]?.rows.map((row) => row.label)).toEqual(["Birthday number", "Personal year (2027)", "Tarot year card (2027)"]);
    expect(rowOf(almanac, NAME, "Maturity")).toBeUndefined();
    expect(almanac.headline).toBe("Scorpio  ·  Expression 5  ·  Soul urge 7");
  });

  it("marks the Sun sign of a boundary day when the year is not known", () => {
    expect(rowOf(on(null, 3, 20), WESTERN, "Sun")).toEqual({ label: "Sun", value: "Pisces or Aries", note: "birth time needed" });
  });

  it("takes 29 February with a leap year or with no year", () => {
    expect(value(on(2000, 2, 29), WESTERN, "Sun")).toBe("Pisces 10°");
    expect(value(on(2000, 2, 29), CALENDARS, "Julian calendar")).toBe("16 February 2000");
    expect(value(on(null, 2, 29), WESTERN, "Sun")).toBe("Pisces");
    expect(value(on(null, 2, 29), DATE, "Birthday number")).toBe("11 (29)");
  });

  it("works from a name only", () => {
    const almanac = buildAlmanac({ name: "Sarah Chen", birth: null, today });
    expect(titles(almanac)).toEqual([NAME, GEMATRIA]);
    expect(almanac.headline).toBe("Expression 5  ·  Soul urge 7");
  });

  it("works from a date only", () => {
    const almanac = on(1997, 11, 2);
    expect(titles(almanac)).toEqual([WESTERN, VEDIC, CHINESE, DATE, CALENDARS, POPULAR]);
    expect(almanac.headline).toBe("Scorpio  ·  Fire Ox  ·  Life path 3");
  });

  it("gives nothing from nothing", () => {
    expect(buildAlmanac({ name: "", birth: null, today })).toEqual({ headline: "", sections: [] });
    expect(buildAlmanac({ name: "42 !?", birth: null, today })).toEqual({ headline: "", sections: [] });
    expect(almanacMarkdown({ headline: "", sections: [] })).toBe("");
  });

  it("treats an invalid date as no date, and does not throw", () => {
    const bad: BirthDate[] = [
      { year: 1999, month: 2, day: 29 }, { year: 1997, month: 13, day: 1 }, { year: 1997, month: 4, day: 31 },
      { year: 1582, month: 6, day: 1 }, { year: 2028, month: 1, day: 1 }, { year: 1997, month: 0, day: 0 },
      { year: 1997.5, month: 1, day: 1 }, { year: null, month: 2, day: 30 }, { year: NaN, month: NaN, day: NaN },
    ];
    for (const birth of bad) {
      expect(validBirth(birth, today), JSON.stringify(birth)).toBe(false);
      expect(titles(buildAlmanac({ name: "Sarah Chen", birth, today }))).toEqual([NAME, GEMATRIA]);
    }
    expect(buildAlmanac({ name: "", birth: sample, today: new Date(NaN) })).toEqual({ headline: "", sections: [] });
  });

  it("accepts the dates that exist", () => {
    const good: BirthDate[] = [
      sample, { year: 2000, month: 2, day: 29 }, { year: null, month: 2, day: 29 }, { year: 1583, month: 1, day: 1 },
      { year: 2027, month: 12, day: 31 },
    ];
    for (const birth of good) expect(validBirth(birth, today), JSON.stringify(birth)).toBe(true);
  });
});

describe("the name", () => {
  /*
   * "Sarah Chen" by hand.
   * Pythagorean: S1 A1 R9 A1 H8 = 20, C3 H8 E5 N5 = 21. All letters 41 → 5.
   * Vowels A1 A1 E5 = 7. Consonants S1 R9 H8 C3 H8 N5 = 34 → 7.
   * Digits in the name: 1 ×3, 8 ×2, 5 ×2, 9 ×1, 3 ×1. So 2, 4, 6 and 7 are missing, and 1 is the most frequent.
   * Chaldean: S3 A1 R2 A1 H5 = 12, C3 H5 E5 N5 = 18. Total 30 → 3.
   * Ordinal: S19 A1 R18 A1 H8 = 47, C3 H8 E5 N14 = 30. Total 77. Reverse: 9 letters × 27 − 77 = 166. Sumerian: 77 × 6 = 462.
   * Reverse reduction: S8 A8 R9 A8 H1 = 34, C6 H1 E4 N4 = 15. Total 49.
   * Maturity with life path 3: 3 + 5 = 8.
   */
  const almanac = on(1997, 11, 2, "Sarah Chen");

  it("gives the numerology of the sample name", () => {
    const labels = ["Expression", "Soul urge", "Personality", "Maturity", "Chaldean name number", "Karmic lessons", "Hidden passion"];
    expect(almanac.sections.find((section) => section.title === NAME)?.rows.map((row) => row.label)).toEqual(labels);
    expect(values(almanac, NAME, labels)).toEqual(["5 (41)", "7", "7 (34)", "8", "3 (30)", "2, 4, 6, 7", "1"]);
  });

  it("gives the gematria of the sample name", () => {
    expect(values(almanac, GEMATRIA, CIPHERS)).toEqual(["41", "49", "77", "166", "462", "30"]);
  });

  it("gives the reference ciphers of the single word Joshua", () => {
    expect(values(buildAlmanac({ name: "Joshua", birth: null, today }), GEMATRIA, CIPHERS)).toEqual(["20", "34", "74", "88", "444", "23"]);
  });

  it("strips accents and ignores what is not a letter", () => {
    const plain = buildAlmanac({ name: "Zoe Muller", birth: null, today });
    expect(buildAlmanac({ name: "  Zoë  Müller-3! ", birth: null, today })).toEqual(plain);
    expect(buildAlmanac({ name: "zoe muller", birth: null, today })).toEqual(plain);
    // Z26 O15 E5 M13 U21 L12 L12 E5 R18 = 127.
    expect(value(plain, GEMATRIA, "English Ordinal")).toBe("127");
  });

  it("keeps a master number", () => {
    // "Ii Bb" is made up for its sum: I9 I9 B2 B2 = 22, kept.
    expect(value(buildAlmanac({ name: "Ii Bb", birth: null, today }), NAME, "Expression")).toBe("22");
    // 2012-12-21: 2+0+1+2 + 1+2 + 2+1 = 11, kept.
    expect(value(on(2012, 12, 21), DATE, "Life path")).toBe("11");
  });
});

describe("the headline", () => {
  it("is never longer than 60 characters and never ends with a separator", () => {
    const dates: [number, number, number][] = [[1996, 2, 19], [2015, 2, 19], [2000, 2, 5], [2012, 12, 21], [1985, 2, 20], [2023, 1, 22]];
    for (let year = 1950; year <= 2026; year += 4) {
      const { month, day } = chineseNewYear(year);
      dates.push([year, month, day]);
    }
    for (const [year, month, day] of dates) {
      for (const birthYear of [year, null]) {
        const { headline } = on(birthYear, month, day, "Sarah Chen");
        expect(headline.length, headline).toBeGreaterThan(0);
        expect(headline.length, headline).toBeLessThanOrEqual(60);
        expect(headline).not.toMatch(/·\s*$/);
      }
    }
  });
});

describe("almanacMarkdown", () => {
  it("writes one heading and one table for each section", () => {
    const markdown = almanacMarkdown(on(1997, 11, 2, "Sarah Chen"));
    expect(markdown.match(/^### .+$/gm)).toEqual([WESTERN, VEDIC, CHINESE, DATE, NAME, GEMATRIA, CALENDARS, POPULAR].map((title) => `### ${title}`));
    expect(markdown).toContain("| Sun | Scorpio 10° (intense, private, determined) |");
    expect(markdown).toContain("| Hebrew | 2 Cheshvan 5758 (after sunset: the next day) |");
    expect(markdown.startsWith("### Western (tropical)\n\n| | |\n| --- | --- |\n| Sun |")).toBe(true);
    expect(markdown.endsWith("| Birth flower | Chrysanthemum |\n\nThese are 20th-century inventions, not ancient calendars.")).toBe(true);
    expect(markdown).not.toMatch(/\n\n\n/);
  });

  it("escapes a pipe, so a value cannot break the table", () => {
    const markdown = almanacMarkdown({ headline: "", sections: [{ title: "T", rows: [{ label: "a|b", value: "c", note: "d|e" }] }] });
    expect(markdown).toBe("### T\n\n| | |\n| --- | --- |\n| a\\|b | c (d\\|e) |");
  });
});
