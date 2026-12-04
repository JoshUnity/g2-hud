import { log } from "./log";

export type CalendarEvent = {
  uid: string;
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  location: string;
  /** Display names, the organiser included. Never an email address. */
  attendees: string[];
};

const DAY = 86_400_000;
const REFRESH_MS = 5 * 60_000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_STEPS = 2000;
const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

type Prop = { name: string; params: Record<string, string>; value: string };
/** A wall-clock reading, stored as the milliseconds of the same reading in UTC. Date maths on it ignores time zones. */
type Wall = number;
type Stamp = { wall: Wall; dateOnly: boolean; utc: boolean };
type Zone = { kind: "utc" } | { kind: "local" } | { kind: "named"; format: Intl.DateTimeFormat };
type Freq = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
/** `until` is an instant. `byDay` and `weekStart` are weekday numbers, 0 for Sunday. */
type Rule = { freq: Freq; interval: number; count: number | null; until: number | null; byDay: number[]; weekStart: number };
/** One VEVENT. `span` is in milliseconds: of real time for a timed event, of whole wall-clock days for an all-day one. */
type Series = {
  uid: string;
  title: string;
  location: string;
  attendees: string[];
  allDay: boolean;
  zone: Zone;
  start: Wall;
  span: number;
  rule: Rule | null;
  excluded: Set<number>;
  recurrenceId: number | null;
  cancelled: boolean;
};

// ---------------------------------------------------------------- lines

/** Joins folded lines (a line break followed by a space or a tab) and splits the text into content lines. */
function unfold(ics: string): string[] {
  return ics.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
}

/** "NAME;PARAM=value;PARAM="quoted:value":content" as its parts. A quoted parameter can hold `;` and `:`. */
function parseLine(line: string): Prop | null {
  const bounds: number[] = [];
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < line.length && colon < 0; i++) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (ch === ";") bounds.push(i);
    else if (ch === ":") colon = i;
  }
  if (colon < 1) return null;
  bounds.push(colon);
  const params: Record<string, string> = {};
  for (let i = 0; i + 1 < bounds.length; i++) {
    const part = line.slice((bounds[i] ?? 0) + 1, bounds[i + 1]);
    const eq = part.indexOf("=");
    if (eq > 0) params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).replace(/"/g, "");
  }
  return { name: line.slice(0, bounds[0]).trim().toUpperCase(), params, value: line.slice(colon + 1) };
}

/** The properties of each VEVENT. Blocks inside an event (an alarm) are left out: they have their own DURATION. */
function eventBlocks(ics: string): Prop[][] {
  const blocks: Prop[][] = [];
  let current: Prop[] | null = null;
  let nested = 0;
  for (const line of unfold(ics)) {
    const prop = parseLine(line);
    if (!prop) continue;
    const kind = prop.value.trim().toUpperCase();
    if (prop.name === "BEGIN") {
      if (current) nested++;
      else if (kind === "VEVENT") current = [];
    } else if (prop.name === "END") {
      if (nested > 0) nested--;
      else if (current && kind === "VEVENT") {
        blocks.push(current);
        current = null;
      }
    } else if (current && nested === 0) current.push(prop);
  }
  return blocks;
}

/** Undoes the ICS text escapes: `\,` `\;` `\n` `\\`. */
function unescapeText(value: string): string {
  return value.replace(/\\([\\,;nN])/g, (_, ch: string) => (ch === "n" || ch === "N" ? "\n" : ch)).trim();
}

// ---------------------------------------------------------------- time

/** "20270309" or "20270309T143000" or "20270309T143000Z". Null when it is not a real date. */
function parseStamp(value: string): Stamp | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const n = (i: number): number => Number(m[i] ?? 0);
  const wall = Date.UTC(n(1), n(2) - 1, n(3), n(4), n(5), n(6));
  const check = new Date(wall);
  const real = check.getUTCMonth() === n(2) - 1 && check.getUTCDate() === n(3) && n(4) < 24 && n(5) < 60;
  return real ? { wall, dateOnly: m[4] === undefined, utc: m[7] === "Z" } : null;
}

const formats = new Map<string, Intl.DateTimeFormat | null>();

/** The formatter of an IANA zone, or null when this runtime does not know the zone. */
function zoneFormat(tzid: string): Intl.DateTimeFormat | null {
  if (!formats.has(tzid)) formats.set(tzid, makeFormat(tzid));
  return formats.get(tzid) ?? null;
}

function makeFormat(tzid: string): Intl.DateTimeFormat | null {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: tzid,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return null; // An unknown zone: the caller falls back to local time.
  }
}

/** The zone a date property is written in. A date without `Z` or a known `TZID` is local time. */
function zoneOf(prop: Prop, stamp: Stamp): Zone {
  if (stamp.dateOnly) return { kind: "local" };
  if (stamp.utc) return { kind: "utc" };
  const format = prop.params.TZID ? zoneFormat(prop.params.TZID) : null;
  return format ? { kind: "named", format } : { kind: "local" };
}

/** The wall-clock reading of an instant in a zone. */
function wallIn(format: Intl.DateTimeFormat, instant: number): Wall {
  const part: Record<string, number> = {};
  for (const { type, value } of format.formatToParts(new Date(instant))) part[type] = Number(value);
  return Date.UTC(part.year ?? 0, (part.month ?? 1) - 1, part.day ?? 1, part.hour ?? 0, part.minute ?? 0, part.second ?? 0);
}

/** The instant (epoch ms) of a wall-clock reading in a zone. */
function toInstant(wall: Wall, zone: Zone): number {
  if (zone.kind === "utc") return wall;
  if (zone.kind === "local") {
    const at = new Date(wall);
    return new Date(
      at.getUTCFullYear(),
      at.getUTCMonth(),
      at.getUTCDate(),
      at.getUTCHours(),
      at.getUTCMinutes(),
      at.getUTCSeconds(),
    ).getTime();
  }
  // Two passes: the first guess can be on the wrong side of a clock change.
  const guess = wall - (wallIn(zone.format, wall) - wall);
  return wall - (wallIn(zone.format, guess) - guess);
}

/** "PT1H30M", "P1D", "P2W" in milliseconds. Null when it is not a duration. */
function parseDuration(value: string): number | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim().toUpperCase());
  if (!m || value.trim().length < 3) return null;
  const n = (i: number): number => Number(m[i] ?? 0);
  const ms = n(2) * 7 * DAY + n(3) * DAY + n(4) * 3_600_000 + n(5) * 60_000 + n(6) * 1000;
  return m[1] === "-" ? -ms : ms;
}

/** How long the event lasts, from DTEND or DURATION. An all-day event lasts one day or more. */
function spanOf(find: (name: string) => Prop | undefined, start: Stamp, zone: Zone): number {
  const dtend = find("DTEND");
  const end = dtend ? parseStamp(dtend.value) : null;
  const duration = parseDuration(find("DURATION")?.value ?? "");
  if (start.dateOnly) {
    const span = end ? end.wall - start.wall : (duration ?? DAY);
    return Math.max(DAY, Math.round(span / DAY) * DAY);
  }
  if (dtend && end) return Math.max(0, toInstant(end.wall, zoneOf(dtend, end)) - toInstant(start.wall, zone));
  return Math.max(0, duration ?? 0);
}

// ---------------------------------------------------------------- people

const titleCase = (text: string): string => text.replace(/\b\p{L}/gu, (letter) => letter.toUpperCase());

/** "tom.de_vries@example.com" gives "Tom De Vries". */
function nameFromAddress(address: string): string {
  const local = address.replace(/^mailto:/i, "").split("@")[0] ?? "";
  return titleCase(local.replace(/[._]+/g, " ").replace(/\s+/g, " ").trim().toLowerCase());
}

/** The display name of an ATTENDEE or ORGANIZER line. Calendars often put the address in CN: then the name comes from the address. */
function personName(prop: Prop): string {
  const cn = (prop.params.CN ?? "").replace(/<[^>]*>/g, "").trim();
  if (cn && !cn.includes("@")) return cn;
  return nameFromAddress(cn || prop.value.trim());
}

/** The organiser, then the attendees who did not decline. Each name one time. */
function attendeesOf(props: Prop[]): string[] {
  const people = [...props.filter((p) => p.name === "ORGANIZER"), ...props.filter((p) => p.name === "ATTENDEE")];
  const seen = new Set<string>();
  const names: string[] = [];
  for (const person of people) {
    if ((person.params.PARTSTAT ?? "").toUpperCase() === "DECLINED") continue;
    const name = personName(person);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    names.push(name);
  }
  return names;
}

// ---------------------------------------------------------------- recurrence

const positiveInt = (value: string | undefined, fallback: number): number =>
  value !== undefined && /^\d+$/.test(value) && Number(value) > 0 ? Number(value) : fallback;

/** The last instant an UNTIL allows. A date without a time includes that whole day. */
function untilOf(value: string, zone: Zone): number | null {
  const stamp = parseStamp(value);
  if (!stamp) return null;
  if (stamp.utc) return stamp.wall;
  return toInstant(stamp.dateOnly ? stamp.wall + DAY - 1000 : stamp.wall, zone);
}

/** True when a BY... part only repeats what DTSTART says, as in `FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=14` for 14 March. */
function repeatsStart(key: string, value: string, freq: Freq, start: Wall): boolean {
  const at = new Date(start);
  if (key === "BYMONTHDAY") return (freq === "MONTHLY" || freq === "YEARLY") && value === String(at.getUTCDate());
  if (key === "BYMONTH") return freq === "YEARLY" && value === String(at.getUTCMonth() + 1);
  return false;
}

/**
 * Reads an RRULE. Supported: FREQ=DAILY|WEEKLY|MONTHLY|YEARLY, INTERVAL, COUNT, UNTIL, WKST, and BYDAY (MO..SU) for WEEKLY.
 * Out of scope: BYSETPOS, BYMONTHDAY and BYMONTH lists, BYDAY with ordinals ("1MO") or with another FREQ,
 * BYYEARDAY, BYWEEKNO, BYHOUR and the sub-daily frequencies. For those this returns null,
 * and the event shows only its first instance.
 */
function parseRule(value: string, start: Wall, zone: Zone): Rule | null {
  const parts = new Map<string, string>();
  for (const pair of value.trim().toUpperCase().split(";")) {
    const eq = pair.indexOf("=");
    if (eq > 0) parts.set(pair.slice(0, eq), pair.slice(eq + 1));
  }
  const freq = parts.get("FREQ");
  if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY" && freq !== "YEARLY") return null;
  const known = ["FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY", "WKST"];
  for (const [key, text] of parts) if (!known.includes(key) && !repeatsStart(key, text, freq, start)) return null;
  const byDay = (parts.get("BYDAY") ?? "").split(",").filter(Boolean).map((day) => WEEKDAYS.indexOf(day));
  if (byDay.length > 0 && (freq !== "WEEKLY" || byDay.includes(-1))) return null;
  const until = parts.has("UNTIL") ? untilOf(parts.get("UNTIL") ?? "", zone) : null;
  if (parts.has("UNTIL") && until === null) return null;
  return {
    freq,
    interval: positiveInt(parts.get("INTERVAL"), 1),
    count: parts.has("COUNT") ? positiveInt(parts.get("COUNT"), 1) : null,
    until,
    byDay,
    weekStart: Math.max(0, WEEKDAYS.indexOf(parts.get("WKST") ?? "MO")),
  };
}

/** The same day and time some months later. Null when that month does not have the day (31 in April, 29 February). */
function addMonths(start: Wall, months: number): Wall | null {
  const at = new Date(start);
  const moved = Date.UTC(
    at.getUTCFullYear(),
    at.getUTCMonth() + months,
    at.getUTCDate(),
    at.getUTCHours(),
    at.getUTCMinutes(),
    at.getUTCSeconds(),
  );
  return new Date(moved).getUTCDate() === at.getUTCDate() ? moved : null;
}

/** The instances of period `n` of the rule (a day, a week, a month or a year, times the interval), in order. */
function period(start: Wall, rule: Rule, n: number): Wall[] {
  const k = n * rule.interval;
  if (rule.freq === "DAILY") return [start + k * DAY];
  if (rule.freq === "WEEKLY") {
    if (rule.byDay.length === 0) return [start + k * 7 * DAY];
    const daysIn = (day: number): number => (day - rule.weekStart + 7) % 7;
    const week = start - daysIn(new Date(start).getUTCDay()) * DAY + k * 7 * DAY;
    return rule.byDay
      .map((day) => week + daysIn(day) * DAY)
      .sort((a, b) => a - b)
      .filter((wall) => wall >= start);
  }
  const moved = addMonths(start, rule.freq === "MONTHLY" ? k : k * 12);
  return moved === null ? [] : [moved];
}

/** The first period worth a look. A daily or weekly rule without COUNT jumps to just before the window, so an old series still reaches it. */
function firstPeriod(series: Series, rule: Rule, from: number): number {
  if (rule.count !== null || (rule.freq !== "DAILY" && rule.freq !== "WEEKLY")) return 0;
  const length = rule.interval * (rule.freq === "DAILY" ? 1 : 7) * DAY;
  return Math.max(0, Math.floor((from - series.start - series.span - 2 * DAY) / length) - 1);
}

/** The starts of a series before `to`. Bounded: it stops at `to`, at COUNT or UNTIL, and after 2,000 periods. */
function expand(series: Series, from: number, to: number): Wall[] {
  const { rule, start } = series;
  if (!rule) return [start];
  const walls: Wall[] = [];
  let made = 0;
  for (let n = firstPeriod(series, rule, from), steps = 0; steps < MAX_STEPS; n++, steps++) {
    for (const wall of period(start, rule, n)) {
      const at = toInstant(wall, series.zone);
      if (at >= to || (rule.until !== null && at > rule.until) || (rule.count !== null && made >= rule.count)) return walls;
      made++;
      walls.push(wall);
    }
  }
  return walls;
}

// ---------------------------------------------------------------- events

/** The instant of a date property with its own zone, or null. */
function instantOf(prop: Prop | undefined, value: string = prop?.value ?? ""): number | null {
  const stamp = prop ? parseStamp(value) : null;
  return prop && stamp ? toInstant(stamp.wall, zoneOf(prop, stamp)) : null;
}

/** One VEVENT as a series. Null when it has no usable DTSTART. */
function buildSeries(props: Prop[]): Series | null {
  const find = (name: string): Prop | undefined => props.find((p) => p.name === name);
  const dtstart = find("DTSTART");
  const stamp = dtstart ? parseStamp(dtstart.value) : null;
  if (!dtstart || !stamp) return null;
  const zone = zoneOf(dtstart, stamp);
  const rrule = find("RRULE");
  const exdates = props
    .filter((p) => p.name === "EXDATE")
    .flatMap((p) => p.value.split(",").map((value) => instantOf(p, value)))
    .filter((at): at is number => at !== null);
  return {
    uid: find("UID")?.value.trim() ?? "",
    title: unescapeText(find("SUMMARY")?.value ?? ""),
    location: unescapeText(find("LOCATION")?.value ?? ""),
    attendees: attendeesOf(props),
    allDay: stamp.dateOnly,
    zone,
    start: stamp.wall,
    span: spanOf(find, stamp, zone),
    rule: rrule ? parseRule(rrule.value, stamp.wall, zone) : null,
    excluded: new Set(exdates),
    recurrenceId: instantOf(find("RECURRENCE-ID")),
    cancelled: (find("STATUS")?.value ?? "").trim().toUpperCase() === "CANCELLED",
  };
}

/** `buildSeries`, with a broken event skipped and not thrown. */
function safeSeries(props: Prop[]): Series | null {
  try {
    return buildSeries(props);
  } catch (error) {
    log.debug("calendar event skipped", { reason: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

function eventAt(series: Series, wall: Wall): CalendarEvent {
  const start = toInstant(wall, series.zone);
  const end = series.allDay ? toInstant(wall + series.span, series.zone) : start + series.span;
  return {
    uid: series.uid,
    title: series.title,
    start: new Date(start),
    end: new Date(end),
    allDay: series.allDay,
    location: series.location,
    attendees: series.attendees,
  };
}

/** True when [start, end) overlaps [from, to). An event without a length counts at its start. */
function overlaps(event: CalendarEvent, from: number, to: number): boolean {
  const start = event.start.getTime();
  const end = event.end.getTime();
  return start < to && (end > from || (end === start && start >= from));
}

/** The instants that RECURRENCE-ID overrides replace, for each UID. A cancelled override removes its instance. */
function overridden(all: Series[]): Map<string, Set<number>> {
  const byUid = new Map<string, Set<number>>();
  for (const series of all) {
    if (series.recurrenceId === null) continue;
    const set = byUid.get(series.uid) ?? new Set<number>();
    byUid.set(series.uid, set.add(series.recurrenceId));
  }
  return byUid;
}

/**
 * Pure. Parses ICS text and returns the events that overlap [from, to), recurring ones expanded, sorted by start.
 * Never throws on bad input: a broken event is skipped.
 * A recurrence rule that is out of scope (see `parseRule`) gives only the first instance of that event.
 */
export function parseCalendar(ics: string, from: Date, to: Date): CalendarEvent[] {
  if (typeof ics !== "string") return [];
  const fromMs = from.getTime();
  const toMs = to.getTime();
  const all = eventBlocks(ics)
    .map(safeSeries)
    .filter((series): series is Series => series !== null);
  const replaced = overridden(all);
  const events: CalendarEvent[] = [];
  for (const series of all) {
    if (series.cancelled) continue;
    const override = series.recurrenceId !== null;
    const gone = override ? undefined : replaced.get(series.uid);
    for (const wall of override ? [series.start] : expand(series, fromMs, toMs)) {
      const event = eventAt(series, wall);
      const at = event.start.getTime();
      if (!override && (series.excluded.has(at) || gone?.has(at))) continue;
      if (overlaps(event, fromMs, toMs)) events.push(event);
    }
  }
  return events.sort((a, b) => a.start.getTime() - b.start.getTime());
}

const byStart = (a: CalendarEvent, b: CalendarEvent): number => a.start.getTime() - b.start.getTime();

/** Timed (not all-day) events that start in (now, now + withinMs], soonest first. */
export function upcoming(events: CalendarEvent[], now: Date, withinMs: number): CalendarEvent[] {
  const from = now.getTime();
  return events
    .filter((event) => !event.allDay && event.start.getTime() > from && event.start.getTime() <= from + withinMs)
    .sort(byStart);
}

/** Timed events of the local day of `now` (those that start on that day), sorted by start. */
export function today(events: CalendarEvent[], now: Date): CalendarEvent[] {
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  return events
    .filter((event) => !event.allDay && event.start.getTime() >= from && event.start.getTime() < to)
    .sort(byStart);
}

// ---------------------------------------------------------------- fetch

/** The body as text. Throws when it is over 5 MB, and stops the download at that point. */
async function readCapped(response: Response): Promise<string> {
  const tooBig = new Error("the calendar is over 5 MB");
  if (Number(response.headers.get("content-length") ?? 0) > MAX_BYTES) throw tooBig;
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_BYTES) {
      await reader.cancel();
      throw tooBig;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/** Why a fetch failed, with the URL removed: the URL is a secret. */
function safeReason(error: unknown, url: string): string {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return message.split(url).join("[calendar url]");
}

export class Calendar {
  private cached: CalendarEvent[] = [];
  private fetchedAt = Number.NEGATIVE_INFINITY;
  private warned = false;

  /** `url` null means no calendar: every method returns []. `fetcher` defaults to global fetch. */
  constructor(
    private readonly url: string | null,
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  /**
   * Events from now - 1 day to now + 2 days. Fetches at most once per 5 minutes, a failed fetch included.
   * On a failed fetch it keeps the last good list and logs one warning (one for each run of failures, never the URL: it is a secret).
   * Never throws.
   */
  async events(now: Date = new Date()): Promise<CalendarEvent[]> {
    if (this.url === null) return [];
    const at = now.getTime();
    if (at - this.fetchedAt < REFRESH_MS) return this.cached;
    this.fetchedAt = at;
    try {
      const ics = await this.load(this.url);
      this.cached = parseCalendar(ics, new Date(at - DAY), new Date(at + 2 * DAY));
      this.warned = false;
    } catch (error) {
      if (!this.warned) log.warn("calendar fetch failed, keeping the last list", { reason: safeReason(error, this.url) });
      this.warned = true;
    }
    return this.cached;
  }

  /** The ICS text. Throws on a network error, a timeout, a bad status, a body over 5 MB or a body that is not a calendar. */
  private async load(url: string): Promise<string> {
    const response = await this.fetcher(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const ics = await readCapped(response);
    if (!/BEGIN:VCALENDAR/i.test(ics)) throw new Error("the response is not a calendar");
    return ics;
  }
}

/** The https form of a calendar address, or null. `webcal://` is https under another name. */
function httpsUrl(raw: string): string | null {
  const candidate = raw.replace(/^webcal:\/\//i, "https://");
  return URL.canParse(candidate) && new URL(candidate).protocol === "https:" ? candidate : null;
}

/**
 * The calendar from `CALENDAR_ICS_URL`, or one with a null url.
 * Only https URLs (and `webcal://`, rewritten to https) are accepted; anything else logs a warning and gives a null url.
 */
export function calendarFromEnv(env: Record<string, string | undefined> = process.env): Calendar {
  const raw = (env.CALENDAR_ICS_URL ?? "").trim();
  if (!raw) return new Calendar(null);
  const url = httpsUrl(raw);
  if (url === null) log.warn("CALENDAR_ICS_URL is not an https or webcal address, the calendar is off");
  return new Calendar(url);
}
