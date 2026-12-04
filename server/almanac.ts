import {
  Body,
  EclipticGeoMoon,
  GeoVector,
  RotateVector,
  Rotation_EQJ_ECT,
  SearchMoonPhase,
  SearchSunLongitude,
  SphereFromVector,
  SunPosition,
  type AstroTime,
} from "astronomy-engine";

/** A calendar date of birth. `year` is null when only the day and month are known. */
export type BirthDate = { year: number | null; month: number; day: number };
export type AlmanacRow = { label: string; value: string; note?: string };
export type AlmanacSection = { title: string; rows: AlmanacRow[]; note?: string };
export type Almanac = {
  /** One line for the smart-glasses lens, at most 60 characters, parts joined by "  ·  " (two spaces, middle dot, two spaces). */
  headline: string;
  sections: AlmanacSection[];
};

type FullDate = { year: number; month: number; day: number };

export const HEADLINE_CHARS = 60;
const SEPARATOR = "  ·  ";
const DAY = 86_400_000;
/** China Standard Time, UTC+8: the clock of the Chinese calendar. */
const CST = 8 * 3_600_000;
const NEEDS_TIME = "birth time needed";
const AFTER_SUNSET = "after sunset: the next day";

const BODIES = ["Sun", "Moon", "Mercury", "Venus", "Mars", "Jupiter", "Saturn", "Uranus", "Neptune", "Pluto"] as const;
export type AlmanacBody = (typeof BODIES)[number];

const words = (text: string): string[] => text.split(" ");
const SIGNS = words("Aries Taurus Gemini Cancer Leo Virgo Libra Scorpio Sagittarius Capricorn Aquarius Pisces");
const SIGN_NOTES = [
  "bold, direct, pioneering", "steady, sensual, patient", "curious, quick, talkative", "caring, protective, intuitive",
  "warm, proud, expressive", "precise, practical, helpful", "fair, charming, diplomatic", "intense, private, determined",
  "adventurous, frank, optimistic", "disciplined, ambitious, patient", "independent, inventive, humane",
  "dreamy, compassionate, intuitive",
];
const RASHIS = words("Mesha Vrishabha Mithuna Karka Simha Kanya Tula Vrishchika Dhanu Makara Kumbha Meena");
const NAKSHATRAS = [
  "Ashwini", "Bharani", "Krittika", "Rohini", "Mrigashira", "Ardra", "Punarvasu", "Pushya", "Ashlesha", "Magha",
  "Purva Phalguni", "Uttara Phalguni", "Hasta", "Chitra", "Swati", "Vishakha", "Anuradha", "Jyeshtha", "Mula",
  "Purva Ashadha", "Uttara Ashadha", "Shravana", "Dhanishta", "Shatabhisha", "Purva Bhadrapada", "Uttara Bhadrapada",
  "Revati",
];
const STEMS = words("Jia Yi Bing Ding Wu Ji Geng Xin Ren Gui");
const BRANCHES = words("Zi Chou Yin Mao Chen Si Wu Wei Shen You Xu Hai");
const ELEMENTS = words("Wood Fire Earth Metal Water");
const ANIMALS = words("Rat Ox Tiger Rabbit Dragon Snake Horse Goat Monkey Rooster Dog Pig");
const ANIMAL_NOTES = [
  "quick-witted, resourceful, thrifty", "steady, patient, dependable", "brave, competitive, restless",
  "gentle, tactful, careful", "confident, energetic, ambitious", "wise, private, intuitive",
  "lively, independent, impatient", "gentle, artistic, kind", "clever, playful, inventive",
  "observant, proud, hardworking", "loyal, honest, protective", "generous, sincere, easygoing",
];
/** Nine Star Ki stars 1 to 9. */
const KI_STARS = words("Water Soil Tree Tree Soil Metal Metal Soil Fire");
const LIFE_PATH_NOTES: Record<number, string> = {
  1: "leader, independent, driven", 2: "peacemaker, sensitive, cooperative", 3: "creative, expressive, sociable",
  4: "builder, practical, disciplined", 5: "free, adaptable, adventurous", 6: "nurturer, responsible, caring",
  7: "seeker, analytical, private", 8: "achiever, ambitious, authoritative", 9: "humanitarian, idealistic, generous",
  11: "intuitive, inspiring, sensitive", 22: "master builder, visionary, practical",
  33: "master teacher, compassionate, selfless",
};
const ROMAN = words("0 I II III IV V VI VII VIII IX X XI XII XIII XIV XV XVI XVII XVIII XIX XX XXI");
const TAROT = [
  "The Fool", "The Magician", "The High Priestess", "The Empress", "The Emperor", "The Hierophant", "The Lovers",
  "The Chariot", "Strength", "The Hermit", "Wheel of Fortune", "Justice", "The Hanged Man", "Death", "Temperance",
  "The Devil", "The Tower", "The Star", "The Moon", "The Sun", "Judgement", "The World",
];
const WEEKDAYS = words("Sunday Monday Tuesday Wednesday Thursday Friday Saturday");
const MONTHS = words("January February March April May June July August September October November December");
/** Hebrew months from Tishri. A leap year puts "Adar I" before Adar and calls Adar "Adar II". */
const HEBREW_MONTHS = words("Tishri Cheshvan Kislev Tevet Shevat Adar Nisan Iyar Sivan Tammuz Av Elul");
const ISLAMIC_MONTHS = [
  "Muharram", "Safar", "Rabi' al-awwal", "Rabi' al-thani", "Jumada al-awwal", "Jumada al-thani", "Rajab", "Sha'ban",
  "Ramadan", "Shawwal", "Dhu al-Qi'dah", "Dhu al-Hijjah",
];
const PERSIAN_MONTHS = words("Farvardin Ordibehesht Khordad Tir Mordad Shahrivar Mehr Aban Azar Dey Bahman Esfand");
const ETHIOPIAN_MONTHS = words("Meskerem Tikimt Hidar Tahsas Tir Yekatit Megabit Miyazya Ginbot Sene Hamle Nehase Pagume");
const TZOLKIN = words("Imix Ik' Ak'bal K'an Chikchan Kimi Manik' Lamat Muluk Ok Chuwen Eb' Ben Ix Men Kib' Kab'an Etz'nab' Kawak Ajaw");
const HAAB = words("Pop Wo' Sip Sotz' Sek Xul Yaxk'in Mol Ch'en Yax Sak' Keh Mak K'ank'in Muwan Pax K'ayab Kumk'u Wayeb'");
const BIRTHSTONES = [
  "Garnet", "Amethyst", "Aquamarine", "Diamond", "Emerald", "Pearl/alexandrite", "Ruby", "Peridot", "Sapphire",
  "Opal/tourmaline", "Topaz/citrine", "Turquoise/tanzanite",
];
const BIRTH_FLOWERS = [
  "Carnation", "Violet", "Daffodil", "Daisy", "Lily of the valley", "Rose", "Larkspur", "Gladiolus", "Aster",
  "Marigold", "Chrysanthemum", "Narcissus",
];

/** A sign that starts on a day of the year, as [month × 100 + day, name]. The list is in date order. */
type Span = readonly [number, string];
/** The modern Celtic tree calendar of Robert Graves (1948). */
const CELTIC_TREES: Span[] = [
  [121, "Rowan"], [218, "Ash"], [318, "Alder"], [415, "Willow"], [513, "Hawthorn"], [610, "Oak"], [708, "Holly"],
  [805, "Hazel"], [902, "Vine"], [930, "Ivy"], [1028, "Reed"], [1125, "Elder"], [1224, "Birch"],
];
/** The modern "Egyptian zodiac" of popular astrology. */
const EGYPTIAN_SIGNS: Span[] = [
  [101, "Nile"], [108, "Amun-Ra"], [122, "Mut"], [201, "Amun-Ra"], [212, "Geb"], [301, "Osiris"], [311, "Isis"],
  [401, "Thoth"], [420, "Horus"], [508, "Anubis"], [528, "Seth"], [619, "Nile"], [629, "Anubis"], [714, "Bastet"],
  [729, "Sekhmet"], [812, "Horus"], [820, "Geb"], [901, "Nile"], [908, "Mut"], [923, "Bastet"], [928, "Seth"],
  [1003, "Bastet"], [1018, "Isis"], [1030, "Sekhmet"], [1108, "Thoth"], [1118, "Nile"], [1127, "Osiris"], [1219, "Isis"],
];
/** The medicine wheel of Sun Bear (1980). */
const MEDICINE_WHEEL: Span[] = [
  [120, "Otter"], [219, "Cougar"], [321, "Red Hawk"], [420, "Beaver"], [521, "Deer"], [621, "Flicker"],
  [723, "Sturgeon"], [823, "Brown Bear"], [923, "Raven"], [1024, "Snake"], [1122, "Elk"], [1222, "Snow Goose"],
];

// ---------------------------------------------------------------------------------------------------------------
// Small helpers

const div = (a: number, b: number): number => Math.floor(a / b);
const mod = (a: number, b: number): number => ((a % b) + b) % b;
/** The item at `index`, with the index wrapped into the list. */
const at = <T>(list: readonly T[], index: number): T => list[mod(index, list.length)] as T;
const distinct = (values: string[]): string[] => values.filter((value, i) => values.indexOf(value) === i);
/** "A", "A or B", "A, B or C". */
const anyOf = (values: string[]): string =>
  values.length < 2 ? values.join("") : `${values.slice(0, -1).join(", ")} or ${values[values.length - 1]}`;
const digitSum = (n: number): number => [...String(Math.abs(n))].reduce((sum, digit) => sum + Number(digit), 0);
/** Adds the digits again and again until one digit is left. With `masters`, stops at 11, 22 and 33. */
function reduce(n: number, masters = true): number {
  let out = n;
  while (out > 9 && !(masters && (out === 11 || out === 22 || out === 33))) out = digitSum(out);
  return out;
}
/** "3 (30)": the reduced number, then the sum it came from when the two differ. */
const reduced = (total: number): string => (reduce(total) === total ? String(total) : `${reduce(total)} (${total})`);
const monthDays = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate();
const utcMidnight = (date: FullDate): number => Date.UTC(date.year, date.month - 1, date.day);
/** The last span that starts on or before the date. Before the first span, the year wraps to the last one. */
function spanOf(spans: Span[], birth: BirthDate): string {
  const key = birth.month * 100 + birth.day;
  return at(spans, spans.filter(([start]) => start <= key).length - 1)[1];
}
/** One row from the values a thing has in the course of the birth date. More than one value: the time is needed. */
function dayRow(label: string, values: string[], note?: string): AlmanacRow {
  const seen = distinct(values);
  if (seen.length > 1) return { label, value: anyOf(seen), note: NEEDS_TIME };
  return note ? { label, value: anyOf(seen), note } : { label, value: anyOf(seen) };
}
/** 00:00, 12:00 and 24:00 UT of the birth date. */
const dayInstants = (birth: FullDate): number[] => [0, DAY / 2, DAY].map((offset) => utcMidnight(birth) + offset);

// ---------------------------------------------------------------------------------------------------------------
// Sky positions

/** Geocentric apparent ecliptic longitude of date (tropical), in degrees from 0 to 360. */
export function eclipticLongitude(body: AlmanacBody, when: Date): number {
  if (body === "Sun") return SunPosition(when).elon;
  if (body === "Moon") return EclipticGeoMoon(when).lon;
  return SphereFromVector(RotateVector(Rotation_EQJ_ECT(when), GeoVector(Body[body], when, true))).lon;
}

/** Lahiri ayanamsa in degrees: 23.853° at 2000.0, plus 0.013969° for each year. */
export function lahiriAyanamsa(when: Date): number {
  const year = when.getUTCFullYear();
  const start = Date.UTC(year, 0, 1);
  const decimalYear = year + (when.getTime() - start) / (Date.UTC(year + 1, 0, 1) - start);
  return 23.853 + 0.013969 * (decimalYear - 2000);
}

const sunLongitude = (ms: number): number => eclipticLongitude("Sun", new Date(ms));
const tropicalSign = (body: AlmanacBody, ms: number): number => div(eclipticLongitude(body, new Date(ms)), 30);
const siderealLongitude = (body: AlmanacBody, ms: number): number =>
  mod(eclipticLongitude(body, new Date(ms)) - lahiriAyanamsa(new Date(ms)), 360);

/** The time of a search result. A search over a window that always holds the event does not fail. */
function found(time: AstroTime | null): number {
  if (!time) throw new Error("almanac: the sky search found no event in its window");
  return time.date.getTime();
}

// ---------------------------------------------------------------------------------------------------------------
// Western and Vedic

/** The Sun signs a day and month can have over the leap-year cycle, at the start and the end of the day. */
function sunSignsWithoutYear(birth: BirthDate): number[] {
  const years = [2000, 2001, 2002, 2003].filter((year) => birth.day <= monthDays(year, birth.month));
  const starts = years.map((year) => Date.UTC(year, birth.month - 1, birth.day));
  return [...starts, ...starts.map((ms) => ms + DAY)].map((ms) => tropicalSign("Sun", ms));
}

/** The Sun sign or signs of the birth date, as indexes into SIGNS, in time order. */
function sunSigns(birth: BirthDate): number[] {
  const signs = birth.year === null ? sunSignsWithoutYear(birth) : dayInstants({ ...birth, year: birth.year }).map((ms) => tropicalSign("Sun", ms));
  return signs.filter((sign, i) => signs.indexOf(sign) === i);
}

function westernRows(birth: BirthDate): AlmanacRow[] {
  const signs = sunSigns(birth);
  const first = signs[0] ?? 0;
  if (birth.year === null) return [dayRow("Sun", signs.map((sign) => at(SIGNS, sign)), at(SIGN_NOTES, first))];
  const full = { ...birth, year: birth.year };
  const instants = dayInstants(full);
  const degree = Math.floor(mod(sunLongitude(utcMidnight(full) + DAY / 2), 30));
  const sun = signs.length > 1 ? signs.map((sign) => at(SIGNS, sign)) : [`${at(SIGNS, first)} ${degree}°`];
  const others = BODIES.slice(1).map((body) => dayRow(body, instants.map((ms) => at(SIGNS, tropicalSign(body, ms)))));
  return [dayRow("Sun", sun, at(SIGN_NOTES, first)), ...others];
}

function vedicRows(birth: FullDate): AlmanacRow[] {
  const instants = dayInstants(birth);
  const rashi = (body: AlmanacBody): string[] =>
    instants.map((ms) => {
      const sign = div(siderealLongitude(body, ms), 30);
      return `${at(RASHIS, sign)} (${at(SIGNS, sign)})`;
    });
  const nakshatras = instants.map((ms) => at(NAKSHATRAS, div(siderealLongitude("Moon", ms) * 27, 360)));
  return [dayRow("Sun", rashi("Sun")), dayRow("Moon", rashi("Moon")), dayRow("Moon nakshatra", nakshatras)];
}

// ---------------------------------------------------------------------------------------------------------------
// Chinese

/** The day number (days from 1970-01-01) of an instant on the UTC+8 clock, and the instant that day starts. */
const cstDay = (ms: number): number => div(ms + CST, DAY);
const cstDayStart = (day: number): number => day * DAY - CST;

/** The UTC+8 day of the new moon that starts lunar month 11: the last one on or before the December solstice. */
function monthElevenStart(year: number): number {
  const solstice = found(SearchSunLongitude(270, new Date(Date.UTC(year, 11, 15)), 15));
  return cstDay(found(SearchMoonPhase(0, new Date(cstDayStart(cstDay(solstice) + 1)), -31)));
}

const newYearDays = new Map<number, number>();

/**
 * The UTC+8 day number of Chinese New Year in a Gregorian year. It is the second new moon after month 11, or the
 * third when a leap month follows month 11 or 12. A leap month is the first month with no major solar term
 * (a multiple of 30° of Sun longitude) in a span of 13 months between two months 11.
 */
function chineseNewYearDay(year: number): number {
  const known = newYearDays.get(year);
  if (known !== undefined) return known;
  const eleven = monthElevenStart(year - 1);
  const starts = [eleven];
  for (let i = 0; i < 3; i++) starts.push(cstDay(found(SearchMoonPhase(0, new Date(cstDayStart(at(starts, i) + 1)), 31))));
  const [, after = 0, second = 0, third = 0] = starts;
  const leapSpan = Math.round((monthElevenStart(year) - eleven) / 29.53) === 13;
  const term = (day: number): number => div(sunLongitude(cstDayStart(day)), 30);
  const leapBefore = leapSpan && (term(after) === term(second) || term(second) === term(third));
  const day = leapBefore ? third : second;
  newYearDays.set(year, day);
  return day;
}

/** The date of Chinese New Year (UTC+8) in a Gregorian year. */
export function chineseNewYear(year: number): { month: number; day: number } {
  const date = new Date(chineseNewYearDay(year) * DAY);
  return { month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

/** Names of a Chinese year: "Fire Ox", "Fire Ox (yin), Ding Chou" for the row, and the animal index. */
function chineseYear(year: number): { short: string; long: string; animal: number } {
  const cycle = year - 4;
  const short = `${at(ELEMENTS, div(mod(cycle, 10), 2))} ${at(ANIMALS, cycle)}`;
  const polarity = mod(cycle, 2) === 0 ? "yang" : "yin";
  return { short, long: `${short} (${polarity}), ${at(STEMS, cycle)} ${at(BRANCHES, cycle)}`, animal: mod(cycle, 12) };
}

/** "Geng Xu (Metal Dog)" from a stem index and a branch index. */
const pillar = (stem: number, branch: number): string =>
  `${at(STEMS, stem)} ${at(BRANCHES, branch)} (${at(ELEMENTS, div(mod(stem, 10), 2))} ${at(ANIMALS, branch)})`;

/** The Chinese years the birth date can be in: one, or two when Chinese New Year falls on the date. */
function animalYears(birth: FullDate): number[] {
  const born = div(utcMidnight(birth), DAY);
  const newYear = chineseNewYearDay(birth.year);
  if (born === newYear) return [birth.year - 1, birth.year];
  return [born < newYear ? birth.year - 1 : birth.year];
}

/** The BaZi year and month pillar at an instant of the birth date. The year starts at Lichun, Sun longitude 315°. */
function baziAt(birth: FullDate, ms: number): { year: number; month: string } {
  const longitude = sunLongitude(ms);
  const year = birth.month === 1 || (birth.month === 2 && longitude < 315) ? birth.year - 1 : birth.year;
  /** 0 is the Tiger month, which starts at Lichun. */
  const term = div(mod(longitude - 315, 360), 30);
  return { year, month: pillar((mod(year - 4, 10) % 5) * 2 + 2 + term, term + 2) };
}

/** The Nine Star Ki year star, "3 Tree". */
const kiStar = (year: number): string => {
  const star = mod(10 - mod(year, 9), 9) + 1;
  return `${star} ${at(KI_STARS, star - 1)}`;
};

function chineseRows(birth: FullDate): AlmanacRow[] {
  const years = animalYears(birth).map(chineseYear);
  const bazi = [utcMidnight(birth), utcMidnight(birth) + DAY].map((ms) => baziAt(birth, ms));
  const jdn = gregorianToJdn(birth);
  return [
    dayRow("Year animal", years.map((year) => year.long), at(ANIMAL_NOTES, years[0]?.animal ?? 0)),
    dayRow("BaZi year pillar", bazi.map(({ year }) => pillar(year - 4, year - 4))),
    dayRow("BaZi month pillar", bazi.map(({ month }) => month)),
    { label: "BaZi day pillar", value: pillar(jdn + 9, jdn + 1) },
    dayRow("Nine Star Ki", bazi.map(({ year }) => kiStar(year))),
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// Numerology of the date

const dateDigits = (birth: BirthDate, year: number): number => digitSum(year) + digitSum(birth.month) + digitSum(birth.day);
const tarotCard = (total: number): string => {
  let card = total;
  while (card > 21) card = digitSum(card);
  return `${at(ROMAN, card)} ${at(TAROT, card)}`;
};
const lifePath = (birth: FullDate): number => reduce(dateDigits(birth, birth.year));

function dateRows(birth: BirthDate, thisYear: number): AlmanacRow[] {
  const rows: AlmanacRow[] = [];
  if (birth.year !== null) {
    const sum = dateDigits(birth, birth.year);
    rows.push({ label: "Life path", value: reduced(sum), note: LIFE_PATH_NOTES[reduce(sum)] ?? "" });
  }
  rows.push({ label: "Birthday number", value: reduced(birth.day) });
  if (Number.isFinite(thisYear)) {
    rows.push({ label: `Personal year (${thisYear})`, value: String(reduce(dateDigits(birth, thisYear), false)) });
  }
  if (birth.year !== null) rows.push({ label: "Tarot birth card", value: tarotCard(dateDigits(birth, birth.year)) });
  if (Number.isFinite(thisYear)) {
    rows.push({ label: `Tarot year card (${thisYear})`, value: tarotCard(dateDigits(birth, thisYear)) });
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------------------------
// Numerology and gematria of the name

/** Chaldean values of A to Z. No letter has the value 9. */
const CHALDEAN = [1, 2, 3, 4, 5, 8, 3, 5, 1, 1, 2, 3, 4, 5, 7, 8, 1, 2, 3, 4, 6, 6, 6, 5, 1, 7];
const VOWELS = new Set([1, 5, 9, 15, 21]);

/** The letters of a name as 1 (A) to 26 (Z). Accents are stripped. Everything else is ignored. */
function ordinals(name: string): number[] {
  const letters = name.normalize("NFD").toUpperCase().replace(/[^A-Z]/g, "");
  return [...letters].map((letter) => letter.charCodeAt(0) - 64);
}
const total = (values: number[]): number => values.reduce((sum, value) => sum + value, 0);
/** The Pythagorean value of a letter: A to I are 1 to 9, then J is 1 again. */
const pythagorean = (ordinal: number): number => mod(ordinal - 1, 9) + 1;
const chaldean = (letters: number[]): number => total(letters.map((ordinal) => at(CHALDEAN, ordinal - 1)));
const expression = (letters: number[]): number => reduce(total(letters.map(pythagorean)));
const soulUrge = (letters: number[]): number => reduce(total(letters.filter((o) => VOWELS.has(o)).map(pythagorean)));

function nameRows(letters: number[], birth: BirthDate | null): AlmanacRow[] {
  if (letters.length === 0) return [];
  const values = letters.map(pythagorean);
  const digits = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  const count = (digit: number): number => values.filter((value) => value === digit).length;
  const most = Math.max(...digits.map(count));
  const rows: AlmanacRow[] = [
    { label: "Expression", value: reduced(total(values)) },
    { label: "Soul urge", value: reduced(total(letters.filter((o) => VOWELS.has(o)).map(pythagorean))) },
    { label: "Personality", value: reduced(total(letters.filter((o) => !VOWELS.has(o)).map(pythagorean))) },
  ];
  if (birth && birth.year !== null) {
    rows.push({ label: "Maturity", value: reduced(lifePath({ ...birth, year: birth.year }) + expression(letters)) });
  }
  rows.push(
    { label: "Chaldean name number", value: reduced(chaldean(letters)) },
    { label: "Karmic lessons", value: digits.filter((digit) => count(digit) === 0).join(", ") || "None" },
    { label: "Hidden passion", value: digits.filter((digit) => count(digit) === most).join(", ") },
  );
  return rows;
}

function gematriaRows(letters: number[]): AlmanacRow[] {
  if (letters.length === 0) return [];
  const reverse = letters.map((ordinal) => 27 - ordinal);
  const sums: [string, number][] = [
    ["Full Reduction", total(letters.map(pythagorean))],
    ["Reverse Full Reduction", total(reverse.map(pythagorean))],
    ["English Ordinal", total(letters)],
    ["Reverse Ordinal", total(reverse)],
    ["Sumerian", total(letters) * 6],
    ["Chaldean", chaldean(letters)],
  ];
  return sums.map(([label, sum]) => ({ label, value: String(sum) }));
}

// ---------------------------------------------------------------------------------------------------------------
// Other calendars. All work on the Julian day number (JDN) of the Gregorian date.

function gregorianToJdn(date: FullDate): number {
  const a = div(14 - date.month, 12);
  const y = date.year + 4800 - a;
  const m = date.month + 12 * a - 3;
  return date.day + div(153 * m + 2, 5) + 365 * y + div(y, 4) - div(y, 100) + div(y, 400) - 32045;
}

function julianDate(jdn: number): string {
  const c = jdn + 32082;
  const d = div(4 * c + 3, 1461);
  const e = c - div(1461 * d, 4);
  const m = div(5 * e + 2, 153);
  return `${e - div(153 * m + 2, 5) + 1} ${at(MONTHS, m + 2)} ${d - 4800 + div(m, 10)}`;
}

const hebrewLeap = (year: number): boolean => mod(7 * year + 1, 19) < 7;
/** Days from the Hebrew epoch to the molad-based start of a year, before the year-length fix. */
function hebrewDelay(year: number): number {
  const months = div(235 * year - 234, 19);
  const day = months * 29 + div(12084 + 13753 * months, 25920);
  return mod(3 * (day + 1), 7) < 3 ? day + 1 : day;
}
/** The JDN of 1 Tishri of a Hebrew year. */
function hebrewNewYear(year: number): number {
  const [last, present, next] = [hebrewDelay(year - 1), hebrewDelay(year), hebrewDelay(year + 1)];
  const fix = next - present === 356 ? 2 : present - last === 382 ? 1 : 0;
  return 347998 + present + fix;
}

function hebrewDate(jdn: number, gregorianYear: number): string {
  const year = jdn < hebrewNewYear(gregorianYear + 3761) ? gregorianYear + 3760 : gregorianYear + 3761;
  const length = hebrewNewYear(year + 1) - hebrewNewYear(year);
  const leap = hebrewLeap(year);
  const months: [string, number][] = HEBREW_MONTHS.map((name, i) => {
    const long = i === 1 ? length % 10 === 5 : i === 2 ? length % 10 !== 3 : i % 2 === 0;
    return [leap && name === "Adar" ? "Adar II" : name, long ? 30 : 29];
  });
  if (leap) months.splice(5, 0, ["Adar I", 30]);
  let day = jdn - hebrewNewYear(year);
  for (const [name, days] of months) {
    if (day < days) return `${day + 1} ${name} ${year}`;
    day -= days;
  }
  return "";
}

/** Tabular (civil) Islamic calendar: epoch Friday 16 July 622 Julian, leap years 2, 5, 7, 10, 13, 16, 18, 21, 24, 26, 29 of 30. */
const islamicToJdn = (year: number, month: number, day: number): number =>
  day + Math.ceil(29.5 * (month - 1)) + (year - 1) * 354 + div(3 + 11 * year, 30) + 1948439;

function islamicDate(jdn: number): string {
  const year = div(30 * (jdn - 1948440) + 10646, 10631);
  const month = Math.min(12, Math.ceil((jdn - 29 - islamicToJdn(year, 1, 1)) / 29.5) + 1);
  return `${jdn - islamicToJdn(year, month, 1) + 1} ${at(ISLAMIC_MONTHS, month - 1)} ${year}`;
}

/** Years where the 33-year leap cycle of the Solar Hijri calendar jumps. From the jalaali-js algorithm (Borkowski). */
const PERSIAN_BREAKS = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178];

/** The JDN of Nowruz, 1 Farvardin, of a Solar Hijri year. */
function nowruz(year: number): number {
  const gregorian = year + 621;
  let leaps = -14;
  let previous = -61;
  let jump = 0;
  for (const next of PERSIAN_BREAKS.slice(1)) {
    jump = next - previous;
    if (year < next) break;
    leaps += div(jump, 33) * 8 + div(mod(jump, 33), 4);
    previous = next;
  }
  const n = year - previous;
  leaps += div(n, 33) * 8 + div(mod(n, 33) + 3, 4);
  if (mod(jump, 33) === 4 && jump - n === 4) leaps += 1;
  const gregorianLeaps = div(gregorian, 4) - div((div(gregorian, 100) + 1) * 3, 4) - 150;
  return gregorianToJdn({ year: gregorian, month: 3, day: 20 + leaps - gregorianLeaps });
}

function persianDate(jdn: number, gregorianYear: number): string {
  const year = jdn < nowruz(gregorianYear - 621) ? gregorianYear - 622 : gregorianYear - 621;
  const k = jdn - nowruz(year);
  const [month, day] = k < 186 ? [div(k, 31), k % 31] : [6 + div(k - 186, 30), (k - 186) % 30];
  return `${day + 1} ${at(PERSIAN_MONTHS, month)} ${year}`;
}

function ethiopianDate(jdn: number): string {
  const r = mod(jdn - 1723856, 1461);
  const n = (r % 365) + 365 * div(r, 1460);
  const year = 4 * div(jdn - 1723856, 1461) + div(r, 365) - div(r, 1460);
  return `${(n % 30) + 1} ${at(ETHIOPIAN_MONTHS, div(n, 30))} ${year}`;
}

/** Maya dates with the GMT correlation: Long Count 0.0.0.0.0, 4 Ajaw 8 Kumk'u, is JDN 584283. */
function mayaRows(jdn: number): AlmanacRow[] {
  const days = jdn - 584283;
  const count = [div(days, 144000), div(days % 144000, 7200), div(days % 7200, 360), div(days % 360, 20), days % 20];
  const haab = mod(days + 348, 365);
  return [
    { label: "Maya Long Count", value: count.join(".") },
    { label: "Tzolk'in", value: `${mod(days + 3, 13) + 1} ${at(TZOLKIN, days + 19)}` },
    { label: "Haab'", value: `${haab % 20} ${at(HAAB, div(haab, 20))}` },
  ];
}

function calendarRows(birth: FullDate): AlmanacRow[] {
  const jdn = gregorianToJdn(birth);
  return [
    { label: "Julian calendar", value: julianDate(jdn) },
    { label: "Hebrew", value: hebrewDate(jdn, birth.year), note: AFTER_SUNSET },
    { label: "Islamic (tabular)", value: islamicDate(jdn), note: AFTER_SUNSET },
    { label: "Persian (Solar Hijri)", value: persianDate(jdn, birth.year) },
    { label: "Ethiopian", value: ethiopianDate(jdn) },
    ...mayaRows(jdn),
    { label: "Day of the week", value: at(WEEKDAYS, jdn + 1) },
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// Popular signs

function popularRows(birth: BirthDate): AlmanacRow[] {
  return [
    { label: "Celtic tree", value: spanOf(CELTIC_TREES, birth) },
    { label: "Egyptian sign", value: spanOf(EGYPTIAN_SIGNS, birth) },
    { label: "Medicine wheel", value: spanOf(MEDICINE_WHEEL, birth) },
    { label: "Birthstone", value: at(BIRTHSTONES, birth.month - 1) },
    { label: "Birth flower", value: at(BIRTH_FLOWERS, birth.month - 1) },
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// The almanac

/** True when the date exists (29 Feb only in leap years when the year is known; month 1-12; year 1583 to today's year when known). */
export function validBirth(birth: BirthDate, today: Date): boolean {
  const { year, month, day } = birth;
  if (!Number.isInteger(month) || !Number.isInteger(day) || month < 1 || month > 12 || day < 1) return false;
  if (year === null) return day <= monthDays(2000, month);
  return Number.isInteger(year) && year >= 1583 && year <= today.getFullYear() && day <= monthDays(year, month);
}

/** The rows of one section. A section that fails is left out, so the almanac never throws. */
function rowsOf(build: () => AlmanacRow[]): AlmanacRow[] {
  try {
    return build();
  } catch {
    return [];
  }
}

/** The parts that fit in 60 characters, joined. Parts are dropped from the end. */
function headlineOf(parts: string[]): string {
  const kept = parts.filter((part) => part !== "");
  while (kept.length > 0 && kept.join(SEPARATOR).length > HEADLINE_CHARS) kept.pop();
  return kept.join(SEPARATOR);
}

function headlineParts(letters: number[], birth: BirthDate | null): string[] {
  const nameParts = letters.length > 0 ? [`Expression ${expression(letters)}`, `Soul urge ${soulUrge(letters)}`] : [];
  if (!birth) return nameParts;
  const sun = anyOf(sunSigns(birth).map((sign) => at(SIGNS, sign)));
  if (birth.year === null) return [sun, ...nameParts];
  const full = { ...birth, year: birth.year };
  return [sun, anyOf(animalYears(full).map((year) => chineseYear(year).short)), `Life path ${lifePath(full)}`];
}

/** `name`: the person's full name ("" when unknown). `birth`: null when unknown. `today`: for the personal year. */
export function buildAlmanac(input: { name: string; birth: BirthDate | null; today: Date }): Almanac {
  const birth = input.birth && validBirth(input.birth, input.today) ? input.birth : null;
  const full = birth && birth.year !== null ? { ...birth, year: birth.year } : null;
  const letters = ordinals(input.name);
  const sections: AlmanacSection[] = [
    { title: "Western (tropical)", rows: rowsOf(() => (birth ? westernRows(birth) : [])) },
    { title: "Vedic (sidereal, Lahiri)", rows: rowsOf(() => (full ? vedicRows(full) : [])) },
    { title: "Chinese", rows: rowsOf(() => (full ? chineseRows(full) : [])) },
    { title: "Numerology of the date", rows: birth ? dateRows(birth, input.today.getFullYear()) : [] },
    { title: "Numerology of the name", rows: nameRows(letters, birth) },
    { title: "Gematria of the name", rows: gematriaRows(letters) },
    { title: "Other calendars", rows: full ? calendarRows(full) : [] },
    {
      title: "Popular signs",
      rows: birth ? popularRows(birth) : [],
      note: "These are 20th-century inventions, not ancient calendars.",
    },
  ];
  let parts: string[] = [];
  try {
    parts = headlineParts(letters, birth);
  } catch {
    parts = [];
  }
  return { headline: headlineOf(parts), sections: sections.filter((section) => section.rows.length > 0) };
}

const cell = (text: string): string => text.replace(/\|/g, "\\|");

/** Markdown for an Obsidian note: one `### <title>` per section, then a two-column table (label | value, with the note appended to the value in parentheses), then the section note as a plain line. No leading or trailing blank lines. */
export function almanacMarkdown(almanac: Almanac): string {
  return almanac.sections
    .map((section) => {
      const rows = section.rows.map((row) => `| ${cell(row.label)} | ${cell(row.note ? `${row.value} (${row.note})` : row.value)} |`);
      const table = [`### ${section.title}`, "", "| | |", "| --- | --- |", ...rows];
      return (section.note ? [...table, "", section.note] : table).join("\n");
    })
    .join("\n\n");
}
