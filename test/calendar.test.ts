import { afterEach, describe, expect, it, vi } from "vitest";
import { Calendar, calendarFromEnv, parseCalendar, today, upcoming, type CalendarEvent } from "../server/calendar";
import { log } from "../server/log";

/** Every person, title and address here is made up. */
const event = (...lines: string[]): string => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");
const calendar = (...events: string[]): string =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//EN", ...events, "END:VCALENDAR", ""].join("\r\n");

const utc = (text: string): Date => new Date(text);
const YEAR_START = utc("2027-01-01T00:00:00Z");
const YEAR_END = utc("2028-01-01T00:00:00Z");
/** The events of 2027. */
const parse = (...events: string[]): CalendarEvent[] => parseCalendar(calendar(...events), YEAR_START, YEAR_END);
/** The only event of a one-event calendar. */
const only = (...lines: string[]): CalendarEvent => {
  const events = parse(event(...lines));
  expect(events).toHaveLength(1);
  return events[0] as CalendarEvent;
};
const starts = (events: CalendarEvent[]): string[] => events.map((e) => e.start.toISOString());

describe("parseCalendar: lines and text", () => {
  it("joins folded lines, with a space or a tab", () => {
    const ics = calendar(
      "BEGIN:VEVENT\r\nUID:fold-1\r\nDTSTART:20270309T140000Z\r\nDTEND:20270309T150000Z\r\nSUMMARY:Quarterly pla\r\n nning with the\r\n\t harbour team\r\nEND:VEVENT",
    );
    const events = parseCalendar(ics, YEAR_START, YEAR_END);
    expect(events[0]?.title).toBe("Quarterly planning with the harbour team");
  });

  it("reads a file with bare line feeds", () => {
    const ics = calendar(event("UID:lf-1", "DTSTART:20270309T140000Z", "SUMMARY:Stand\r\n -up")).replace(/\r\n/g, "\n");
    expect(parseCalendar(ics, YEAR_START, YEAR_END)[0]?.title).toBe("Stand-up");
  });

  it("undoes escaped text", () => {
    const e = only(
      "UID:esc-1",
      "DTSTART:20270309T140000Z",
      "SUMMARY:Budget\\, plan\\; part 1\\nnext \\\\ end",
      "LOCATION:Room 4\\, North Wing",
    );
    expect(e.title).toBe("Budget, plan; part 1\nnext \\ end");
    expect(e.location).toBe("Room 4, North Wing");
  });

  it("gives every field of a plain event", () => {
    const e = only("UID:plain-1", "DTSTART:20270309T140000Z", "DTEND:20270309T150000Z", "SUMMARY:Roadmap review", "LOCATION:Room 4");
    expect(e).toEqual({
      uid: "plain-1",
      title: "Roadmap review",
      start: utc("2027-03-09T14:00:00Z"),
      end: utc("2027-03-09T15:00:00Z"),
      allDay: false,
      location: "Room 4",
      attendees: [],
    });
  });

  it("ignores the DURATION of an alarm inside the event", () => {
    const e = only(
      "UID:alarm-1",
      "DTSTART:20270309T140000Z",
      "DTEND:20270309T150000Z",
      "SUMMARY:Roadmap review",
      "BEGIN:VALARM",
      "TRIGGER:-PT10M",
      "DURATION:PT5M",
      "DESCRIPTION:Reminder",
      "END:VALARM",
    );
    expect(e.end).toEqual(utc("2027-03-09T15:00:00Z"));
    expect(e.title).toBe("Roadmap review");
  });
});

describe("parseCalendar: dates", () => {
  it("reads floating local time", () => {
    const e = only("UID:float-1", "DTSTART:20270309T143000", "DTEND:20270309T151500", "SUMMARY:Coffee");
    expect(e.start).toEqual(new Date(2027, 2, 9, 14, 30));
    expect(e.end).toEqual(new Date(2027, 2, 9, 15, 15));
    expect(e.allDay).toBe(false);
  });

  it("converts a TZID time, in winter and in summer", () => {
    const winter = only("UID:tz-1", "DTSTART;TZID=America/New_York:20270115T090000", "DTEND;TZID=America/New_York:20270115T100000");
    expect(winter.start).toEqual(utc("2027-01-15T14:00:00Z"));
    expect(winter.end).toEqual(utc("2027-01-15T15:00:00Z"));
    const summer = only("UID:tz-2", "DTSTART;TZID=Europe/Amsterdam:20270705T100000", "DTEND;TZID=Europe/Amsterdam:20270705T110000");
    expect(summer.start).toEqual(utc("2027-07-05T08:00:00Z"));
    expect(summer.end).toEqual(utc("2027-07-05T09:00:00Z"));
  });

  it("reads a quoted TZID and an end in another zone", () => {
    const e = only("UID:tz-3", 'DTSTART;TZID="Europe/Amsterdam":20270705T100000', "DTEND;TZID=Europe/London:20270705T100000");
    expect(e.start).toEqual(utc("2027-07-05T08:00:00Z"));
    expect(e.end).toEqual(utc("2027-07-05T09:00:00Z"));
  });

  it("falls back to local time for an unknown zone", () => {
    const e = only("UID:tz-4", "DTSTART;TZID=Mars/Olympus_Mons:20270309T143000", "DTEND;TZID=Mars/Olympus_Mons:20270309T150000");
    expect(e.start).toEqual(new Date(2027, 2, 9, 14, 30));
    expect(e.end).toEqual(new Date(2027, 2, 9, 15, 0));
  });

  it("reads an all-day event", () => {
    const e = only("UID:day-1", "DTSTART;VALUE=DATE:20270310", "DTEND;VALUE=DATE:20270312", "SUMMARY:Offsite");
    expect(e.allDay).toBe(true);
    expect(e.start).toEqual(new Date(2027, 2, 10));
    expect(e.end).toEqual(new Date(2027, 2, 12));
  });

  it("gives an all-day event without an end one day", () => {
    const e = only("UID:day-2", "DTSTART;VALUE=DATE:20270310", "SUMMARY:Birthday of Sarah Chen");
    expect(e.allDay).toBe(true);
    expect(e.end).toEqual(new Date(2027, 2, 11));
  });

  it("uses DURATION when there is no DTEND", () => {
    const timed = only("UID:dur-1", "DTSTART:20270309T140000Z", "DURATION:PT1H30M");
    expect(timed.end).toEqual(utc("2027-03-09T15:30:00Z"));
    const days = only("UID:dur-2", "DTSTART;VALUE=DATE:20270310", "DURATION:P2D");
    expect(days.end).toEqual(new Date(2027, 2, 12));
    const week = only("UID:dur-3", "DTSTART:20270309T140000Z", "DURATION:P1W");
    expect(week.end).toEqual(utc("2027-03-16T14:00:00Z"));
  });

  it("skips a cancelled event", () => {
    const events = parse(
      event("UID:gone-1", "DTSTART:20270309T140000Z", "SUMMARY:Cancelled sync", "STATUS:CANCELLED"),
      event("UID:kept-1", "DTSTART:20270309T160000Z", "SUMMARY:Kept sync", "STATUS:CONFIRMED"),
    );
    expect(events.map((e) => e.title)).toEqual(["Kept sync"]);
  });

  it("skips a broken event and keeps the others", () => {
    const events = parse(
      event("UID:bad-1", "DTSTART:not-a-date", "SUMMARY:Broken"),
      event("UID:bad-2", "DTSTART:20271345T990000Z", "SUMMARY:No such day"),
      event("UID:bad-3", "SUMMARY:No start"),
      event("UID:good-1", "DTSTART:20270309T140000Z", "SUMMARY:Good"),
    );
    expect(events.map((e) => e.title)).toEqual(["Good"]);
  });

  it("does not throw on text that is not a calendar", () => {
    expect(parseCalendar("", YEAR_START, YEAR_END)).toEqual([]);
    expect(parseCalendar("<html><body>Sign in</body></html>", YEAR_START, YEAR_END)).toEqual([]);
    expect(parseCalendar("BEGIN:VEVENT\r\nDTSTART;TZID=\r\nRRULE:FREQ=\r\n:::\r\n", YEAR_START, YEAR_END)).toEqual([]);
    expect(parseCalendar(undefined as unknown as string, YEAR_START, YEAR_END)).toEqual([]);
  });

  it("sorts the events by start", () => {
    const events = parse(
      event("UID:s-2", "DTSTART:20270309T160000Z", "SUMMARY:Second"),
      event("UID:s-3", "DTSTART:20270310T090000Z", "SUMMARY:Third"),
      event("UID:s-1", "DTSTART:20270309T080000Z", "SUMMARY:First"),
    );
    expect(events.map((e) => e.title)).toEqual(["First", "Second", "Third"]);
  });
});

describe("parseCalendar: people", () => {
  it("takes names from CN, quoted or not, the organiser first", () => {
    const e = only(
      "UID:who-1",
      "DTSTART:20270309T140000Z",
      'ATTENDEE;CN="Chen, Sarah";PARTSTAT=ACCEPTED:mailto:sarah.chen@example.com',
      "ATTENDEE;ROLE=REQ-PARTICIPANT;CN=Priya Raman;PARTSTAT=TENTATIVE:mailto:priya@example.com",
      "ORGANIZER;CN=Milan Okafor:mailto:milan@example.com",
    );
    expect(e.attendees).toEqual(["Milan Okafor", "Chen, Sarah", "Priya Raman"]);
  });

  it("makes a name from the address when there is no CN", () => {
    const e = only(
      "UID:who-2",
      "DTSTART:20270309T140000Z",
      "ORGANIZER:mailto:tom.de_vries@example.com",
      "ATTENDEE;PARTSTAT=ACCEPTED:MAILTO:LENA.BROOK@example.com",
      "ATTENDEE;CN=noor.haddad@example.com:mailto:noor.haddad@example.com",
      'ATTENDEE;CN="Ravi Patel <ravi@example.com>":mailto:ravi@example.com',
    );
    expect(e.attendees).toEqual(["Tom De Vries", "Lena Brook", "Noor Haddad", "Ravi Patel"]);
  });

  it("never returns an email address", () => {
    const e = only(
      "UID:who-3",
      "DTSTART:20270309T140000Z",
      "ORGANIZER;CN=team@example.com:mailto:team@example.com",
      "ATTENDEE:mailto:a.b@example.com",
      "ATTENDEE;CN=someone@example.com:someone@example.com",
    );
    expect(e.attendees.length).toBe(3);
    for (const name of e.attendees) expect(name).not.toMatch(/@|mailto|example\.com/i);
  });

  it("leaves out people who declined and removes duplicate names", () => {
    const e = only(
      "UID:who-4",
      "DTSTART:20270309T140000Z",
      "ORGANIZER;CN=Sarah Chen:mailto:sarah.chen@example.com",
      "ATTENDEE;CN=Sarah Chen;PARTSTAT=ACCEPTED:mailto:sarah.chen@example.com",
      "ATTENDEE;CN=Jonas Weller;PARTSTAT=DECLINED:mailto:jonas@example.com",
      "ATTENDEE;CN=Priya Raman;PARTSTAT=NEEDS-ACTION:mailto:priya@example.com",
      "ATTENDEE;PARTSTAT=ACCEPTED:mailto:priya.raman@example.com",
    );
    expect(e.attendees).toEqual(["Sarah Chen", "Priya Raman"]);
  });
});

describe("parseCalendar: recurrence", () => {
  const daily = (rule: string, ...more: string[]): CalendarEvent[] =>
    parse(event("UID:rec-1", "DTSTART:20270301T090000Z", "DTEND:20270301T093000Z", "SUMMARY:Stand-up", `RRULE:${rule}`, ...more));

  it("expands DAILY with COUNT", () => {
    const events = daily("FREQ=DAILY;COUNT=3");
    expect(starts(events)).toEqual(["2027-03-01T09:00:00.000Z", "2027-03-02T09:00:00.000Z", "2027-03-03T09:00:00.000Z"]);
    expect(events[2]?.end).toEqual(utc("2027-03-03T09:30:00Z"));
    expect(events.every((e) => e.uid === "rec-1" && e.title === "Stand-up")).toBe(true);
  });

  it("uses INTERVAL", () => {
    expect(starts(daily("FREQ=DAILY;INTERVAL=3;COUNT=3"))).toEqual([
      "2027-03-01T09:00:00.000Z",
      "2027-03-04T09:00:00.000Z",
      "2027-03-07T09:00:00.000Z",
    ]);
  });

  it("stops at UNTIL, that instant included", () => {
    expect(starts(daily("FREQ=DAILY;UNTIL=20270303T090000Z"))).toEqual([
      "2027-03-01T09:00:00.000Z",
      "2027-03-02T09:00:00.000Z",
      "2027-03-03T09:00:00.000Z",
    ]);
    expect(daily("FREQ=DAILY;UNTIL=20270303T085959Z")).toHaveLength(2);
  });

  it("includes the whole day of a date-only UNTIL", () => {
    const events = parse(event("UID:rec-2", "DTSTART;VALUE=DATE:20270301", "RRULE:FREQ=DAILY;UNTIL=20270303", "SUMMARY:Conference"));
    expect(events.map((e) => e.start)).toEqual([new Date(2027, 2, 1), new Date(2027, 2, 2), new Date(2027, 2, 3)]);
    expect(events.every((e) => e.allDay)).toBe(true);
    expect(events[2]?.end).toEqual(new Date(2027, 2, 4));
  });

  it("expands WEEKLY without BYDAY", () => {
    expect(starts(daily("FREQ=WEEKLY;COUNT=3"))).toEqual([
      "2027-03-01T09:00:00.000Z",
      "2027-03-08T09:00:00.000Z",
      "2027-03-15T09:00:00.000Z",
    ]);
  });

  it("expands WEEKLY with BYDAY", () => {
    // 1 March 2027 is a Monday.
    expect(starts(daily("FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=5"))).toEqual([
      "2027-03-01T09:00:00.000Z",
      "2027-03-03T09:00:00.000Z",
      "2027-03-05T09:00:00.000Z",
      "2027-03-08T09:00:00.000Z",
      "2027-03-10T09:00:00.000Z",
    ]);
  });

  it("starts a BYDAY series at DTSTART, not earlier in that week", () => {
    const events = parse(event("UID:rec-3", "DTSTART:20270303T090000Z", "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=4"));
    expect(starts(events)).toEqual([
      "2027-03-03T09:00:00.000Z",
      "2027-03-15T09:00:00.000Z",
      "2027-03-17T09:00:00.000Z",
      "2027-03-29T09:00:00.000Z",
    ]);
  });

  it("expands MONTHLY and skips a month without that day", () => {
    const events = parse(event("UID:rec-4", "DTSTART:20270131T090000Z", "RRULE:FREQ=MONTHLY;COUNT=4"));
    expect(starts(events)).toEqual([
      "2027-01-31T09:00:00.000Z",
      "2027-03-31T09:00:00.000Z",
      "2027-05-31T09:00:00.000Z",
      "2027-07-31T09:00:00.000Z",
    ]);
  });

  it("expands YEARLY", () => {
    const ics = calendar(event("UID:rec-5", "DTSTART;VALUE=DATE:20250314", "RRULE:FREQ=YEARLY", "SUMMARY:Anniversary"));
    const events = parseCalendar(ics, utc("2026-01-01T00:00:00Z"), utc("2029-01-01T00:00:00Z"));
    expect(events.map((e) => e.start)).toEqual([new Date(2026, 2, 14), new Date(2027, 2, 14), new Date(2028, 2, 14)]);
  });

  it("accepts a BYMONTH and BYMONTHDAY that only repeat DTSTART", () => {
    const ics = calendar(event("UID:rec-6", "DTSTART;VALUE=DATE:20250314", "RRULE:FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=14"));
    expect(parseCalendar(ics, utc("2026-01-01T00:00:00Z"), utc("2028-01-01T00:00:00Z"))).toHaveLength(2);
  });

  it("leaves out EXDATE instances", () => {
    expect(starts(daily("FREQ=DAILY;COUNT=5", "EXDATE:20270302T090000Z,20270304T090000Z"))).toEqual([
      "2027-03-01T09:00:00.000Z",
      "2027-03-03T09:00:00.000Z",
      "2027-03-05T09:00:00.000Z",
    ]);
  });

  it("reads an EXDATE with a TZID, and more than one EXDATE line", () => {
    const events = parse(
      event(
        "UID:rec-7",
        "DTSTART;TZID=Europe/Amsterdam:20270301T100000",
        "RRULE:FREQ=DAILY;COUNT=4",
        "EXDATE;TZID=Europe/Amsterdam:20270302T100000",
        "EXDATE;TZID=Europe/Amsterdam:20270304T100000",
      ),
    );
    expect(starts(events)).toEqual(["2027-03-01T09:00:00.000Z", "2027-03-03T09:00:00.000Z"]);
  });

  it("replaces one instance with its RECURRENCE-ID override", () => {
    const events = parse(
      event("UID:rec-8", "DTSTART:20270301T090000Z", "DTEND:20270301T093000Z", "SUMMARY:Stand-up", "RRULE:FREQ=DAILY;COUNT=3"),
      event(
        "UID:rec-8",
        "RECURRENCE-ID:20270302T090000Z",
        "DTSTART:20270302T130000Z",
        "DTEND:20270302T140000Z",
        "SUMMARY:Stand-up (moved)",
        "LOCATION:Room 7",
      ),
    );
    expect(events.map((e) => [e.start.toISOString(), e.title])).toEqual([
      ["2027-03-01T09:00:00.000Z", "Stand-up"],
      ["2027-03-02T13:00:00.000Z", "Stand-up (moved)"],
      ["2027-03-03T09:00:00.000Z", "Stand-up"],
    ]);
    expect(events[1]?.location).toBe("Room 7");
  });

  it("removes an instance whose override is cancelled", () => {
    const events = parse(
      event("UID:rec-9", "DTSTART:20270301T090000Z", "SUMMARY:Stand-up", "RRULE:FREQ=DAILY;COUNT=3"),
      event("UID:rec-9", "RECURRENCE-ID:20270302T090000Z", "DTSTART:20270302T090000Z", "SUMMARY:Stand-up", "STATUS:CANCELLED"),
    );
    expect(starts(events)).toEqual(["2027-03-01T09:00:00.000Z", "2027-03-03T09:00:00.000Z"]);
  });

  it("does not let an override of one series touch another", () => {
    const events = parse(
      event("UID:rec-10", "DTSTART:20270301T090000Z", "SUMMARY:A", "RRULE:FREQ=DAILY;COUNT=2"),
      event("UID:rec-11", "DTSTART:20270301T090000Z", "SUMMARY:B", "RRULE:FREQ=DAILY;COUNT=2"),
      event("UID:rec-11", "RECURRENCE-ID:20270302T090000Z", "DTSTART:20270302T100000Z", "SUMMARY:B moved"),
    );
    expect(events.map((e) => e.title)).toEqual(["A", "B", "A", "B moved"]);
  });

  it("shows only the first instance of a rule that is out of scope", () => {
    const rules = [
      "FREQ=MONTHLY;BYDAY=1MO",
      "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1",
      "FREQ=MONTHLY;BYMONTHDAY=1,15",
      "FREQ=WEEKLY;BYDAY=2TU",
      "FREQ=HOURLY",
    ];
    for (const rule of rules) expect(starts(daily(rule)), rule).toEqual(["2027-03-01T09:00:00.000Z"]);
  });

  it("keeps the local wall time of a weekly event across the DST change in Europe/Amsterdam", () => {
    // The clocks go forward on Sunday 28 March 2027 and back on Sunday 31 October 2027.
    const weekly = (start: string): string[] =>
      starts(
        parse(
          event(
            "UID:dst-1",
            `DTSTART;TZID=Europe/Amsterdam:${start}`,
            "DURATION:PT1H",
            "SUMMARY:Weekly with Sarah Chen",
            "RRULE:FREQ=WEEKLY;COUNT=2",
          ),
        ),
      );
    expect(weekly("20270322T100000")).toEqual(["2027-03-22T09:00:00.000Z", "2027-03-29T08:00:00.000Z"]);
    expect(weekly("20271025T100000")).toEqual(["2027-10-25T08:00:00.000Z", "2027-11-01T09:00:00.000Z"]);
    const amsterdam = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Amsterdam", hour: "2-digit", minute: "2-digit" });
    for (const iso of [...weekly("20270322T100000"), ...weekly("20271025T100000")]) {
      expect(amsterdam.format(new Date(iso))).toBe("10:00");
    }
  });
});

describe("parseCalendar: the window", () => {
  const meeting = calendar(event("UID:edge-1", "DTSTART:20270309T090000Z", "DTEND:20270309T100000Z", "SUMMARY:Edge"));
  const count = (from: string, to: string): number => parseCalendar(meeting, utc(from), utc(to)).length;

  it("includes an event that overlaps an edge of the window", () => {
    expect(count("2027-03-09T09:30:00Z", "2027-03-09T12:00:00Z")).toBe(1);
    expect(count("2027-03-09T08:00:00Z", "2027-03-09T09:30:00Z")).toBe(1);
    expect(count("2027-03-09T09:59:59Z", "2027-03-09T12:00:00Z")).toBe(1);
  });

  it("treats both the event and the window as half-open", () => {
    expect(count("2027-03-09T10:00:00Z", "2027-03-09T12:00:00Z")).toBe(0);
    expect(count("2027-03-09T08:00:00Z", "2027-03-09T09:00:00Z")).toBe(0);
    expect(count("2027-03-09T08:00:00Z", "2027-03-09T09:00:01Z")).toBe(1);
  });

  it("counts an event without a length at its start", () => {
    const ics = calendar(event("UID:edge-2", "DTSTART:20270309T090000Z", "SUMMARY:Reminder"));
    expect(parseCalendar(ics, utc("2027-03-09T09:00:00Z"), utc("2027-03-09T10:00:00Z"))).toHaveLength(1);
    expect(parseCalendar(ics, utc("2027-03-09T09:00:01Z"), utc("2027-03-09T10:00:00Z"))).toHaveLength(0);
  });

  it("returns only the instances of a series inside the window", () => {
    const ics = calendar(event("UID:edge-3", "DTSTART:20270301T090000Z", "DTEND:20270301T093000Z", "RRULE:FREQ=DAILY"));
    const events = parseCalendar(ics, utc("2027-03-09T09:15:00Z"), utc("2027-03-11T09:00:00Z"));
    expect(starts(events)).toEqual(["2027-03-09T09:00:00.000Z", "2027-03-10T09:00:00.000Z"]);
  });

  it("reaches the window for a daily series that started many years ago", () => {
    const ics = calendar(event("UID:edge-4", "DTSTART:20100104T090000Z", "DTEND:20100104T093000Z", "RRULE:FREQ=DAILY"));
    const events = parseCalendar(ics, utc("2027-03-09T00:00:00Z"), utc("2027-03-11T00:00:00Z"));
    expect(starts(events)).toEqual(["2027-03-09T09:00:00.000Z", "2027-03-10T09:00:00.000Z"]);
  });

  it("stops an endless series in bounded time", () => {
    const ics = calendar(event("UID:edge-5", "DTSTART:19700101T090000Z", "RRULE:FREQ=YEARLY"));
    const began = Date.now();
    const events = parseCalendar(ics, utc("9000-01-01T00:00:00Z"), utc("9999-01-01T00:00:00Z"));
    expect(events).toEqual([]);
    expect(Date.now() - began).toBeLessThan(2000);
  });
});

describe("upcoming and today", () => {
  const at = (title: string, start: Date, allDay = false): CalendarEvent => ({
    uid: title,
    title,
    start,
    end: new Date(start.getTime() + (allDay ? 86_400_000 : 1_800_000)),
    allDay,
    location: "",
    attendees: [],
  });
  const now = new Date(2027, 2, 9, 10, 0);
  const events = [
    at("Tomorrow", new Date(2027, 2, 10, 9, 0)),
    at("In 30 minutes", new Date(2027, 2, 9, 10, 30)),
    at("Holiday", new Date(2027, 2, 9), true),
    at("In 10 minutes", new Date(2027, 2, 9, 10, 10)),
    at("Now", new Date(2027, 2, 9, 10, 0)),
    at("Earlier", new Date(2027, 2, 9, 8, 0)),
    at("Late", new Date(2027, 2, 9, 23, 59)),
    at("Yesterday", new Date(2027, 2, 8, 23, 59)),
  ];
  const titles = (list: CalendarEvent[]): string[] => list.map((e) => e.title);

  it("upcoming gives timed events in (now, now + withinMs], soonest first", () => {
    expect(titles(upcoming(events, now, 30 * 60_000))).toEqual(["In 10 minutes", "In 30 minutes"]);
    expect(titles(upcoming(events, now, 29 * 60_000))).toEqual(["In 10 minutes"]);
    expect(upcoming(events, now, 0)).toEqual([]);
  });

  it("today gives the timed events of the local day, sorted by start", () => {
    expect(titles(today(events, now))).toEqual(["Earlier", "Now", "In 10 minutes", "In 30 minutes", "Late"]);
  });

  it("does not change the list it reads", () => {
    const before = titles(events);
    upcoming(events, now, 86_400_000);
    today(events, now);
    expect(titles(events)).toEqual(before);
  });
});

describe("Calendar", () => {
  const SECRET = "https://calendar.example.com/private-7f3a9c2e/basic.ics";
  const now = utc("2027-03-09T08:00:00Z");
  const later = (minutes: number): Date => new Date(now.getTime() + minutes * 60_000);
  const feed = (title: string): string =>
    calendar(event("UID:c-1", "DTSTART:20270309T090000Z", "DTEND:20270309T100000Z", `SUMMARY:${title}`));
  /** A fetcher that gives each answer in turn. An Error answer is thrown. */
  const fakeFetch = (...answers: (Response | Error)[]) => {
    let call = 0;
    return vi.fn(async (..._args: Parameters<typeof fetch>): Promise<Response> => {
      const answer = answers[Math.min(call++, answers.length - 1)];
      if (!answer || answer instanceof Error) throw answer ?? new Error("no answer");
      return answer;
    });
  };
  /** Spies on every log level and returns all that was logged, as one string. */
  const spyOnLog = () => {
    const spies = (["debug", "info", "warn", "error"] as const).map((level) => vi.spyOn(log, level).mockImplementation(() => {}));
    return {
      warn: spies[2]!,
      text: (): string => JSON.stringify(spies.flatMap((spy) => spy.mock.calls)),
    };
  };
  const titles = (list: CalendarEvent[]): string[] => list.map((e) => e.title);

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("returns [] and does not fetch when the url is null", async () => {
    const fetcher = fakeFetch(new Response(feed("Never")));
    expect(await new Calendar(null, fetcher).events(now)).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("fetches the url with a timeout signal and parses the events", async () => {
    const fetcher = fakeFetch(new Response(feed("Roadmap review")));
    const events = await new Calendar(SECRET, fetcher).events(now);
    expect(titles(events)).toEqual(["Roadmap review"]);
    expect(fetcher.mock.calls[0]?.[0]).toBe(SECRET);
    expect(fetcher.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("keeps the window to one day back and two days ahead", async () => {
    const ics = calendar(
      event("UID:w-1", "DTSTART:20270308T070000Z", "DTEND:20270308T073000Z", "SUMMARY:Too old"),
      event("UID:w-2", "DTSTART:20270308T090000Z", "DTEND:20270308T093000Z", "SUMMARY:Yesterday"),
      event("UID:w-3", "DTSTART:20270311T070000Z", "DTEND:20270311T073000Z", "SUMMARY:In two days"),
      event("UID:w-4", "DTSTART:20270311T090000Z", "DTEND:20270311T093000Z", "SUMMARY:Too far"),
    );
    const events = await new Calendar(SECRET, fakeFetch(new Response(ics))).events(now);
    expect(titles(events)).toEqual(["Yesterday", "In two days"]);
  });

  it("fetches once for two calls within 5 minutes, and again after that", async () => {
    const fetcher = fakeFetch(new Response(feed("First")), new Response(feed("Second")));
    const cal = new Calendar(SECRET, fetcher);
    expect(titles(await cal.events(now))).toEqual(["First"]);
    expect(titles(await cal.events(later(4.9)))).toEqual(["First"]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(titles(await cal.events(later(5)))).toEqual(["Second"]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("keeps the last good list when a fetch fails, and logs one warning", async () => {
    const logged = spyOnLog();
    const fetcher = fakeFetch(new Response(feed("Good")), new Error("socket hang up"), new Error("socket hang up"), new Response(feed("Back")));
    const cal = new Calendar(SECRET, fetcher);
    expect(titles(await cal.events(now))).toEqual(["Good"]);
    expect(titles(await cal.events(later(6)))).toEqual(["Good"]);
    expect(logged.warn).toHaveBeenCalledTimes(1);
    expect(titles(await cal.events(later(7)))).toEqual(["Good"]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(titles(await cal.events(later(12)))).toEqual(["Good"]);
    expect(logged.warn).toHaveBeenCalledTimes(1);
    expect(titles(await cal.events(later(18)))).toEqual(["Back"]);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("treats a bad status as a failed fetch", async () => {
    const logged = spyOnLog();
    const fetcher = fakeFetch(new Response(feed("Good")), new Response("Forbidden", { status: 403 }));
    const cal = new Calendar(SECRET, fetcher);
    await cal.events(now);
    expect(titles(await cal.events(later(6)))).toEqual(["Good"]);
    expect(logged.warn).toHaveBeenCalledTimes(1);
  });

  it("keeps the last list when the body is not a calendar", async () => {
    const logged = spyOnLog();
    const fetcher = fakeFetch(new Response(feed("Good")), new Response("<html>Sign in</html>"));
    const cal = new Calendar(SECRET, fetcher);
    await cal.events(now);
    expect(titles(await cal.events(later(6)))).toEqual(["Good"]);
    expect(logged.warn).toHaveBeenCalledTimes(1);
  });

  it("ignores a body over 5 MB", async () => {
    const logged = spyOnLog();
    const huge = feed("Huge") + "X-PAD:" + "x".repeat(5 * 1024 * 1024);
    const declared = new Response(feed("Declared"), { headers: { "content-length": String(6 * 1024 * 1024) } });
    const cal = new Calendar(SECRET, fakeFetch(new Response(feed("Good")), new Response(huge), declared));
    await cal.events(now);
    expect(titles(await cal.events(later(6)))).toEqual(["Good"]);
    expect(titles(await cal.events(later(12)))).toEqual(["Good"]);
    expect(logged.warn).toHaveBeenCalledTimes(1);
    expect(titles(await new Calendar(SECRET, fakeFetch(new Response(huge))).events(now))).toEqual([]);
  });

  it("never throws and never puts the URL in a log line", async () => {
    const logged = spyOnLog();
    const errors = [
      new Error(`request to ${SECRET} failed, reason: getaddrinfo ENOTFOUND`),
      new TypeError(`Failed to parse URL from ${SECRET}`),
      Object.assign(new Error("fetch failed"), { cause: new Error(`connect ECONNREFUSED ${SECRET}`) }),
    ];
    for (const error of errors) {
      const cal = new Calendar(SECRET, fakeFetch(error));
      await expect(cal.events(now)).resolves.toEqual([]);
    }
    const rejecting = vi.fn(async (): Promise<Response> => Promise.reject(`plain string with ${SECRET}`));
    await expect(new Calendar(SECRET, rejecting).events(now)).resolves.toEqual([]);
    expect(logged.warn).toHaveBeenCalledTimes(4);
    expect(logged.text()).not.toContain(SECRET);
    expect(logged.text()).not.toContain("private-7f3a9c2e");
    expect(logged.text()).not.toContain("calendar.example.com");
    expect(logged.text()).toContain("ENOTFOUND");
  });

  describe("calendarFromEnv", () => {
    const stubFetch = () => {
      const fetcher = fakeFetch(new Response(feed("From env")));
      vi.stubGlobal("fetch", fetcher);
      return fetcher;
    };

    it("gives an empty calendar when the variable is not set", async () => {
      const fetcher = stubFetch();
      expect(await calendarFromEnv({}).events(now)).toEqual([]);
      expect(await calendarFromEnv({ CALENDAR_ICS_URL: "  " }).events(now)).toEqual([]);
      expect(fetcher).not.toHaveBeenCalled();
    });

    it("accepts an https URL", async () => {
      const fetcher = stubFetch();
      expect(titles(await calendarFromEnv({ CALENDAR_ICS_URL: ` ${SECRET} ` }).events(now))).toEqual(["From env"]);
      expect(fetcher.mock.calls[0]?.[0]).toBe(SECRET);
    });

    it("accepts webcal:// and fetches it over https", async () => {
      const fetcher = stubFetch();
      const cal = calendarFromEnv({ CALENDAR_ICS_URL: SECRET.replace("https://", "webcal://") });
      expect(titles(await cal.events(now))).toEqual(["From env"]);
      expect(fetcher.mock.calls[0]?.[0]).toBe(SECRET);
    });

    it("refuses a URL that is not https, with a warning that does not show it", async () => {
      const refused = [
        SECRET.replace("https://", "http://"),
        "file:///Users/someone/private-7f3a9c2e.ics",
        "ftp://calendar.example.com/private-7f3a9c2e.ics",
        "calendar.example.com/private-7f3a9c2e/basic.ics",
        "webcal:calendar.example.com/private-7f3a9c2e",
      ];
      for (const value of refused) {
        const logged = spyOnLog();
        const fetcher = stubFetch();
        expect(await calendarFromEnv({ CALENDAR_ICS_URL: value }).events(now), value).toEqual([]);
        expect(fetcher, value).not.toHaveBeenCalled();
        expect(logged.warn, value).toHaveBeenCalledTimes(1);
        expect(logged.text()).not.toContain("private-7f3a9c2e");
        expect(logged.text()).not.toContain("calendar.example.com");
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
      }
    });
  });
});
