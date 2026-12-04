import { fold } from "./recall";
import { safeFileName } from "./notes";
import { mergeSection, oneLine, readSection, wrapSection } from "./notesection";
import { parseFrontmatter } from "./vaultparse";

/**
 * Importers that turn the owner's contact lists into person notes: a vCard export (contacts),
 * LinkedIn's Connections.csv (linkedin) and Instagram's followers / following JSON (instagram).
 * Everything here is pure: text in, text out. `scripts/import-people.ts` does the file work.
 *
 * Privacy: a vault note can be quoted to a model later. So these importers DO NOT import phone numbers,
 * email addresses, street addresses, postal codes or the free NOTE text of a card. From an address they keep
 * only the city and the country. A field value that looks like an email address or a phone number is dropped.
 *
 * Merge rule (notesection): each importer owns one section (`contact`, `linkedin`, `instagram`).
 * A new run replaces only that section. The owner's text, other sections and the frontmatter of an existing
 * note stay byte for byte.
 */

export type Source = "contacts" | "linkedin" | "instagram";
export type SectionId = "contact" | "linkedin" | "instagram";

/** A birthday. `year` is null when the card has none. */
export type Birthday = { year: number | null; month: number; day: number };

/** One person from a contact list. An empty string means "not known". */
export type Person = {
  name: string;
  title: string;
  company: string;
  city: string;
  country: string;
  birthday: Birthday | null;
  /** http or https only. */
  urls: string[];
  /** LinkedIn: the day of the connection, as LinkedIn wrote it. */
  connectedOn: string;
  /** LinkedIn: the profile address. */
  linkedinUrl: string;
};

/** Why entries were left out: reason to count. */
export type Skips = Record<string, number>;
export type Parsed = { people: Person[]; skipped: Skips };

export const SKIP_NO_NAME = "no full name";
export const SKIP_COMPANY = "company card";
export const SKIP_LONG_NAME = "name too long";
export const SKIP_DUPLICATE = "duplicate in the file (merged)";
export const SKIP_NO_DETAILS = "no details besides the name";

export const MAX_NAME_CHARS = 60;
const MAX_FIELD_CHARS = 120;
const MAX_URLS = 5;
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const bump = (skips: Skips, reason: string): void => {
  skips[reason] = (skips[reason] ?? 0) + 1;
};

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const PHONE = /\+?\d[\d\s().-]{6,}\d/;

/** A field value as one safe line. "" when it looks like an email address or a phone number. */
function field(text: string): string {
  const clean = oneLine(text).replace(/\|/g, "/");
  if (EMAIL.test(clean) || PHONE.test(clean)) return "";
  return clean.slice(0, MAX_FIELD_CHARS).trim();
}

/** A web address, or "" when it is not http or https. */
function webUrl(text: string): string {
  const clean = text.trim();
  if (!/^https?:\/\/[^\s<>()]+$/i.test(clean)) return "";
  // An address can carry a login ("https://user:pass@host") or be a mailto in disguise: keep neither.
  if (EMAIL.test(clean)) return "";
  return clean.slice(0, 300);
}

/** A person's name as one line, without the characters that break a heading or a wiki link. */
const cleanName = (text: string): string => oneLine(text).replace(/[[\]#|*_`<>]/g, " ").replace(/\s+/g, " ").trim();

/** Null when the name is usable, or the reason it is not. */
function nameProblem(name: string): string | null {
  if (name.length > MAX_NAME_CHARS) return SKIP_LONG_NAME;
  const words = fold(name).split(" ").filter((word) => /\p{L}/u.test(word));
  return words.length < 2 ? SKIP_NO_NAME : null;
}

const emptyPerson = (name: string): Person => ({
  name,
  title: "",
  company: "",
  city: "",
  country: "",
  birthday: null,
  urls: [],
  connectedOn: "",
  linkedinUrl: "",
});

/** `a` with the gaps filled from `b`: the first value of a field wins, web addresses are joined. */
function mergePeople(a: Person, b: Person): Person {
  return {
    name: a.name,
    title: a.title || b.title,
    company: a.company || b.company,
    city: a.city || b.city,
    country: a.country || b.country,
    birthday: a.birthday ?? b.birthday,
    urls: [...new Set([...a.urls, ...b.urls])].slice(0, MAX_URLS),
    connectedOn: a.connectedOn || b.connectedOn,
    linkedinUrl: a.linkedinUrl || b.linkedinUrl,
  };
}

/** Entries with the same folded name become one. */
function dedupe(people: Person[], skipped: Skips): Person[] {
  const byName = new Map<string, Person>();
  for (const person of people) {
    const key = fold(person.name);
    const seen = byName.get(key);
    if (seen) bump(skipped, SKIP_DUPLICATE);
    byName.set(key, seen ? mergePeople(seen, person) : person);
  }
  return [...byName.values()];
}

// ---------------------------------------------------------------------------------------------------------
// vCard (3.0 and 4.0)

type VLine = { name: string; params: Map<string, string>; value: string };

/** One content line: `[group.]NAME[;PARAM=value]:value`. A quoted parameter value can hold ":" and ";". */
function vcardLine(raw: string): VLine | null {
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === ":" && !quoted) {
      colon = i;
      break;
    }
  }
  if (colon < 1) return null;
  const head: string[] = [];
  let part = "";
  quoted = false;
  for (const ch of raw.slice(0, colon)) {
    if (ch === '"') quoted = !quoted;
    if (ch === ";" && !quoted) {
      head.push(part);
      part = "";
    } else part += ch;
  }
  head.push(part);
  // "item1.URL" is a grouped property: the group is not part of the name.
  const name = (head[0] ?? "").replace(/^[^.]*\./, "").trim().toUpperCase();
  if (!name) return null;
  const params = new Map<string, string>();
  for (const param of head.slice(1)) {
    const eq = param.indexOf("=");
    const key = (eq < 0 ? param : param.slice(0, eq)).trim().toUpperCase();
    params.set(key, eq < 0 ? "" : param.slice(eq + 1).trim().replace(/^"|"$/g, ""));
  }
  return { name, params, value: raw.slice(colon + 1) };
}

/** A vCard value split on a separator that is not escaped, with the escapes of each part resolved. */
function vcardSplit(value: string, separator: string): string[] {
  const parts: string[] = [];
  let part = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i] ?? "";
    if (ch === "\\" && i + 1 < value.length) {
      const next = value[++i] ?? "";
      part += next === "n" || next === "N" ? " " : next;
    } else if (ch === separator) {
      parts.push(part);
      part = "";
    } else part += ch;
  }
  parts.push(part);
  return parts.map((text) => text.trim());
}

const vcardText = (value: string): string => vcardSplit(value, "\u0000").join("");

const validDay = (month: number, day: number): boolean => month >= 1 && month <= 12 && day >= 1 && day <= [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;

/**
 * A BDAY value: `1988-03-14`, `19880314`, `--0314`, `--03-14`, each with or without a time after "T".
 * `omitYear`: macOS Contacts writes a birthday without a year as `BDAY;X-APPLE-OMIT-YEAR=1604:1604-03-14`.
 */
export function parseBirthday(value: string, omitYear = ""): Birthday | null {
  const text = value.trim().split(/[T ]/)[0] ?? "";
  const full = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(text);
  const short = /^--(\d{2})-?(\d{2})$/.exec(text);
  const month = Number(full?.[2] ?? short?.[1]);
  const day = Number(full?.[3] ?? short?.[2]);
  if (!(full || short) || !validDay(month, day)) return null;
  const year = full ? Number(full[1]) : null;
  const omitted = year !== null && (String(year) === omitYear.trim() || year === 1604 || year < 1800 || year > 2200);
  return { year: omitted ? null : year, month, day };
}

function vcardPerson(lines: VLine[], skipped: Skips): Person | null {
  let fn = "";
  let family = "";
  let given = "";
  let company = "";
  const person = emptyPerson("");
  let isCompany = false;
  for (const line of lines) {
    switch (line.name) {
      case "FN":
        fn ||= cleanName(vcardText(line.value));
        break;
      case "N": {
        const parts = vcardSplit(line.value, ";");
        family ||= cleanName(parts[0] ?? "");
        given ||= cleanName(parts[1] ?? "");
        break;
      }
      case "ORG":
        // "Company;Department": the company only.
        company ||= field(vcardSplit(line.value, ";")[0] ?? "");
        break;
      case "TITLE":
        person.title ||= field(vcardText(line.value));
        break;
      case "BDAY":
        person.birthday ??= parseBirthday(line.value, line.params.get("X-APPLE-OMIT-YEAR") ?? "");
        break;
      case "ADR": {
        // PO box; extended; street; city; region; postal code; country. The city and the country only.
        const parts = vcardSplit(line.value, ";");
        if (!person.city && !person.country) {
          person.city = field(parts[3] ?? "");
          person.country = field(parts[6] ?? "");
        }
        break;
      }
      case "URL": {
        const href = webUrl(vcardText(line.value));
        if (href && !person.urls.includes(href) && person.urls.length < MAX_URLS) person.urls.push(href);
        break;
      }
      case "X-ABSHOWAS":
        isCompany = line.value.trim().toUpperCase() === "COMPANY";
        break;
      case "KIND":
        if (line.value.trim().toLowerCase() !== "individual") isCompany = true;
        break;
      default:
      // TEL, EMAIL, NOTE, LABEL, PHOTO and the rest are not imported.
    }
  }
  person.company = company;
  const fromParts = given && family ? `${given} ${family}` : "";
  const name = fromParts || fn;
  if (isCompany || (!given && !family && fn !== "" && fold(fn) === fold(company))) {
    bump(skipped, SKIP_COMPANY);
    return null;
  }
  const problem = nameProblem(name);
  if (problem) {
    bump(skipped, problem);
    return null;
  }
  person.name = name;
  return person;
}

/** The people of a vCard file (one card or many). Folded lines, `item1.` groups and escaped characters are handled. */
export function parseVCards(text: string): Parsed {
  const skipped: Skips = {};
  const unfolded = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "");
  const people: Person[] = [];
  let card: VLine[] | null = null;
  for (const raw of unfolded.split("\n")) {
    const line = vcardLine(raw);
    if (!line) continue;
    if (line.name === "BEGIN" && line.value.trim().toUpperCase() === "VCARD") card = [];
    else if (line.name === "END" && line.value.trim().toUpperCase() === "VCARD") {
      const person = card ? vcardPerson(card, skipped) : null;
      if (person) people.push(person);
      card = null;
    } else card?.push(line);
  }
  return { people: dedupe(people, skipped), skipped };
}

// ---------------------------------------------------------------------------------------------------------
// CSV and LinkedIn

/** The rows of a CSV text. A quoted field can hold commas, line breaks and doubled quotes (""). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let wasQuoted = false;
  const endCell = (): void => {
    row.push(cell);
    cell = "";
    wasQuoted = false;
  };
  const endRow = (): void => {
    endCell();
    // A blank line is not a row.
    if (row.length > 1 || row[0] !== "") rows.push(row);
    row = [];
  };
  const source = text.replace(/^﻿/, "");
  for (let i = 0; i < source.length; i++) {
    const ch = source[i] ?? "";
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (source[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && cell === "" && !wasQuoted) {
      quoted = true;
      wasQuoted = true;
    } else if (ch === ",") endCell();
    else if (ch === "\n") endRow();
    else if (ch === "\r") {
      if (source[i + 1] === "\n") i++;
      endRow();
    } else cell += ch;
  }
  if (cell !== "" || wasQuoted || row.length > 0) endRow();
  return rows;
}

/** A connection date as LinkedIn wrote it ("14 Mar 2024"), or "" when it does not look like a date. */
function connectedDate(text: string): string {
  const clean = oneLine(text);
  return /^[\p{L}\d ,./-]{6,24}$/u.test(clean) && /\b\d{4}\b/.test(clean) ? clean : "";
}

/**
 * The people of LinkedIn's Connections.csv. The file starts with a few "Notes:" lines before the header row
 * `First Name,Last Name,URL,Email Address,Company,Position,Connected On`. The email column is not read.
 */
export function parseLinkedIn(text: string): Parsed {
  const skipped: Skips = {};
  const clean = text.replace(/^﻿/, "");
  const header = /^[ \t]*"?First Name"?[ \t]*,/im.exec(clean);
  if (!header) throw new Error('This is not a LinkedIn connections file: it has no header row that starts with "First Name".');
  const rows = parseCsv(clean.slice(header.index));
  const columns = (rows[0] ?? []).map((name) => name.trim().toLowerCase());
  const at = (name: string): number => columns.indexOf(name);
  const [first, last, url, company, position, connected] = [at("first name"), at("last name"), at("url"), at("company"), at("position"), at("connected on")];
  if (last < 0) throw new Error('This is not a LinkedIn connections file: it has no "Last Name" column.');
  const cell = (row: string[], index: number): string => (index < 0 ? "" : row[index] ?? "");
  const people: Person[] = [];
  for (const row of rows.slice(1)) {
    // "Chen, PhD": a credential after a comma is not part of the name.
    const lastName = (cell(row, last).split(",")[0] ?? "").trim();
    const name = cleanName(`${cell(row, first)} ${lastName}`);
    const problem = nameProblem(name);
    if (problem) {
      bump(skipped, problem);
      continue;
    }
    people.push({
      ...emptyPerson(name),
      title: field(cell(row, position)),
      company: field(cell(row, company)),
      connectedOn: connectedDate(cell(row, connected)),
      linkedinUrl: webUrl(cell(row, url)),
    });
  }
  return { people: dedupe(people, skipped), skipped };
}

// ---------------------------------------------------------------------------------------------------------
// Instagram

const HANDLE = /^[a-z0-9._]{1,30}$/;

function handleOf(item: unknown): string {
  if (typeof item !== "object" || item === null) return "";
  const record = item as Record<string, unknown>;
  const list = Array.isArray(record.string_list_data) ? record.string_list_data : [];
  const data = (typeof list[0] === "object" && list[0] !== null ? list[0] : {}) as Record<string, unknown>;
  const fromHref = typeof data.href === "string" ? (/instagram\.com\/(?:_u\/)?([^/?#]+)\/?(?:[?#].*)?$/i.exec(data.href)?.[1] ?? "") : "";
  // Newer downloads put the handle in "title" and leave "value" out.
  for (const candidate of [data.value, record.title, fromHref]) {
    const handle = typeof candidate === "string" ? candidate.trim().replace(/^@/, "").toLowerCase() : "";
    if (HANDLE.test(handle)) return handle;
  }
  return "";
}

/**
 * The handles of Instagram's "followers and following" files: `following.json`
 * (`{ relationships_following: [{ string_list_data: [{ href, value, timestamp }] }] }`) and `followers_1.json`
 * (an array of the same items). Handles only: the files hold no real names.
 */
export function parseInstagram(text: string): string[] {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    throw new Error("This is not an Instagram followers or following file: it is not JSON.");
  }
  let items: unknown[] | null = null;
  if (Array.isArray(data)) items = data;
  else if (typeof data === "object" && data !== null) {
    const lists = Object.entries(data).filter(([key, value]) => key.startsWith("relationships_") && Array.isArray(value));
    if (lists.length > 0) items = lists.flatMap(([, value]) => value as unknown[]);
  }
  if (!items) throw new Error("This is not an Instagram followers or following file: it has no list of accounts.");
  return [...new Set(items.map(handleOf).filter(Boolean))];
}

/** A handle as a name key: no dots, underscores or digits. `sarah.chen_88` gives `sarahchen`. */
export const handleKey = (handle: string): string => fold(handle.replace(/[._\d]+/g, "")).replace(/ /g, "");

/** A full name as a name key: folded, without spaces. "" for a name of fewer than 2 words. */
export function nameKey(name: string): string {
  const words = fold(name).split(" ").filter(Boolean);
  return words.length < 2 ? "" : words.join("").replace(/\d+/g, "");
}

// ---------------------------------------------------------------------------------------------------------
// Notes

/** A note that is in the people folder now: its file name and its text. */
export type ExistingNote = { file: string; text: string };

/** The names a note answers to: its file name, its first `# heading` and its `aliases`. */
export function noteNames(note: ExistingNote): string[] {
  const names = [note.file.replace(/\.md$/i, "")];
  const { meta, body } = parseFrontmatter(note.text);
  const heading = /^# +(.+)$/m.exec(body);
  if (heading?.[1]) names.push(heading[1].trim());
  names.push(...(meta.aliases ?? []), ...(meta.alias ?? []));
  return names.filter(Boolean);
}

/** Finds notes by a key of their names. A key that two notes share finds neither (null). */
export type NoteIndex = Map<string, string | null>;

export function indexNotes(notes: ExistingNote[], key: (name: string) => string = fold): NoteIndex {
  const index: NoteIndex = new Map();
  for (const note of notes) {
    for (const k of new Set(noteNames(note).map(key))) {
      if (!k) continue;
      index.set(k, index.has(k) && index.get(k) !== note.file ? null : note.file);
    }
  }
  return index;
}

/** The file name of a person's new note. */
export const noteFileName = (name: string): string => `${safeFileName(name).replace(/^\.+/, "").trim() || "Person"}.md`;

const birthLong = (birth: Birthday): string => `${birth.day} ${MONTH_NAMES[birth.month - 1]}${birth.year === null ? "" : ` ${birth.year}`}`;
const pad = (n: number): string => String(n).padStart(2, "0");
/** `MM-DD`, or `YYYY-MM-DD` when the year is known. */
export const birthdayKey = (birth: Birthday): string => `${birth.year === null ? "" : `${birth.year}-`}${pad(birth.month)}-${pad(birth.day)}`;

export const sectionOf = (source: Source): SectionId => (source === "contacts" ? "contact" : source);

/** The bullet lines of a person's section for `source` ("contacts" or "linkedin"). "" when there is nothing to say. */
export function renderBody(source: "contacts" | "linkedin", person: Person): string {
  const rows: string[] = [];
  if (person.title) rows.push(`- Role: ${person.title}`);
  if (person.company) rows.push(`- Company: ${person.company}`);
  if (source === "contacts") {
    const place = [person.city, person.country].filter(Boolean).join(", ");
    if (place) rows.push(`- Based in: ${place}`);
    if (person.birthday) rows.push(`- Born: ${birthLong(person.birthday)}`);
    for (const href of person.urls) {
      const safe = webUrl(href);
      if (safe) rows.push(`- Link: ${safe}`);
    }
  } else {
    if (person.connectedOn) rows.push(`- Connected on LinkedIn: ${person.connectedOn}`);
    const safe = webUrl(person.linkedinUrl);
    if (safe) rows.push(`- LinkedIn: ${safe}`);
  }
  return rows.join("\n");
}

/** The Instagram section body for these handles. */
export const renderInstagramBody = (handles: string[]): string =>
  [...new Set(handles.map((handle) => handle.toLowerCase()).filter((handle) => HANDLE.test(handle)))]
    .sort()
    .map((handle) => `- Instagram: @${handle}`)
    .join("\n");

/** The handles in a note's Instagram section. */
export function instagramHandles(note: string): string[] {
  const body = readSection(note, "instagram") ?? "";
  return [...body.matchAll(/^- Instagram: @([a-z0-9._]{1,30})\s*$/gm)].map((match) => match[1] ?? "");
}

/** "<Title>, <Company>." as the first paragraph of a new note: recall reads it as the note's lead. */
export function leadOf(person: Person): string {
  const lead = [person.title, person.company].filter(Boolean).join(", ").replace(/[.\s]+$/, "");
  return lead ? `${lead}.` : "";
}

/** A new person note: frontmatter, the name, the lead paragraph, then the section. */
export function renderNewNote(source: "contacts" | "linkedin", person: Person): string {
  const body = renderBody(source, person);
  const lead = leadOf(person);
  return [
    "---",
    "tags: [person]",
    `source: "${source} import"`,
    ...(person.birthday ? [`birthday: "${birthdayKey(person.birthday)}"`] : []),
    "---",
    `# ${person.name}`,
    "",
    ...(lead ? [lead, ""] : []),
    ...(body ? [wrapSection(sectionOf(source), body), ""] : []),
  ].join("\n");
}

/** An existing note with the section `id` set to `body`. The same text comes back when nothing changes. */
export function updateNote(existing: string, id: SectionId, body: string): string {
  if (!body.trim()) return existing;
  const clean = body.replace(/<!--|-->/g, "").trim();
  if (readSection(existing, id) === clean) return existing;
  return mergeSection(existing, id, wrapSection(id, clean));
}

/** Which handles go to which note. A handle that matches no note, or more than one, is unmatched. */
export function matchHandles(handles: string[], notes: ExistingNote[]): { byFile: Map<string, string[]>; unmatched: number } {
  const index = indexNotes(notes, nameKey);
  const byFile = new Map<string, string[]>();
  let unmatched = 0;
  for (const handle of handles) {
    const key = handleKey(handle);
    const file = key ? index.get(key) : undefined;
    if (!file) {
      unmatched++;
      continue;
    }
    byFile.set(file, [...(byFile.get(file) ?? []), handle]);
  }
  return { byFile, unmatched };
}
