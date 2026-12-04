import { RecallGraphSchema, type RecallGraph } from "../src/core/protocol";
import { nodeTitle, TITLE_CHARS } from "./graph";
import { log } from "./log";
import { clamp, findSubjects, fold, itemFacts, itemsOf, namesBlocked, sanitize, type RecallIndex, type Subject } from "./recall";
import { itemLine, norm, type NoteItem, type VaultNote } from "./vaultparse";

/**
 * A person's graph: every note, chat and person the vault connects to one person, for the Recall · Explore view.
 * Pure: the recall index and the notes in, plain data out. The server (server/index.ts) and the store engine
 * (src/store/answers.ts) send the same graph with each cue, and answer `recall_open` with `personDetail`.
 *
 * Privacy: only what recall may already quote. The notes hold no blocked, excluded or hidden note; the wearer's own
 * notes (`index.own`) are skipped; a chat that a person note cites is left out when it is a blocked or own note; and
 * a title or a line that names a blocked note is never sent.
 */

export const MAX_CONNECTIONS = 24, ABOUT_LINES = 3, ABOUT_CHARS = 80, MAX_FACTS = 6, DETAIL_LINES = 24, DETAIL_CHARS = 240, MAX_CROSS_LINKS = 48;

export type ConnectionKind = "person" | "meeting" | "project" | "daily" | "chat" | "note";
export type Connection = {
  /** Opaque and stable for one vault: the key of `recall_open`. */
  id: string;
  kind: ConnectionKind;
  /** At most 40 characters, by the graph's title rules. */
  title: string;
  /** When the note or the newest line that cites it happened, ms since 1970; null when not known. */
  date: number | null;
  /** Links, mentions and co-mentions counted together. */
  strength: number;
  /** 1 to 3 lines of what that note says about the person, at most 80 characters each. */
  about: string[];
  /**
   * The strength as a share of this graph, 0 to 1: the part of the sent connections whose strength is at most this
   * one's (the strongest is 1; equal strengths share a weight). The lens puts a link at radius 0.62 + 0.38 (1 - weight),
   * so the links spread over the whole range whatever the counts are.
   */
  weight: number;
};
export type PersonGraph = {
  /** The id of the person's own node: `recall_open` with it gives the person's own note. */
  id: string;
  name: string;
  /** The person's own facts: the lead, the importer's lines and open tasks. At most 6, 80 characters each. */
  facts: string[];
  /** Strongest and newest first, at most 24. */
  connections: Connection[];
  /** How many connections there are in all. */
  total: number;
  /** How many connections of each kind there are in all (not only the 24 sent). */
  counts: Partial<Record<ConnectionKind, number>>;
  /** Pairs of sent connections that link or name each other (a note that links or names the other), by id, in rank order. */
  links: [string, string][];
};
export type PersonDetail = { title: string; lines: string[] };
/**
 * The prose of daily notes by path (parseNoteFull's `diary`): for the lens only. It is never in a VaultNote or the
 * recall index, so it never reaches <vault_notes>; here it gives a daily connection the sentences that name the person.
 */
export type Diary = ReadonlyMap<string, string[]>;

const DAY = 86_400_000;
/** The rank: log2(1 + strength), plus up to 2 for recency, halved every 60 days. */
const RECENCY = 2, HALF_LIFE = 60 * DAY;
/** At most this many connections of one kind, while other kinds have some left: a person's graph shows its range. */
const KIND_SHARE = 8;

type Draft = {
  key: string;
  kind: ConnectionKind;
  title: string;
  date: number | null;
  strength: number;
  /** The connected note; null for a chat outside the index and a person without a note. */
  note: VaultNote | null;
  /** The person subject of a person connection. */
  person: Subject | null;
  /** Lines of this note that name the subject. */
  lines: string[];
  /** The subject's note links to this one. */
  outbound: boolean;
  /** The subject's dated lines that cite this one. */
  items: NoteItem[];
  /** Notes that name both the subject and this person. */
  shared: VaultNote[];
};

type Mentions = {
  count: number;
  diary: Diary | undefined;
  /** Subject id → the lines that name it. */
  bySubject: Map<string, { note: VaultNote; line: string }[]>;
  /** Note path → subject id → how many links, people or topics of that note reach it. */
  linked: Map<string, Map<string, number>>;
  /** Note path → every subject the note names or links. */
  byNote: Map<string, Set<string>>;
};

const memo = new WeakMap<RecallIndex, Mentions>();

/** Every text line of a note: its body lines (or, on an older note, its extracts), its importer lines, and a daily note's diary. */
function linesOf(note: VaultNote, diary?: Diary): string[] {
  const body = note.lines ?? [note.lead, ...note.paras, ...note.decisions, ...note.tasks.map((t) => "Open: " + t)];
  const items = (note.items ?? []).filter((item) => item.intake).map(itemLine);
  const prose = note.kind === "daily" ? (diary?.get(note.path) ?? []) : [];
  return [...prose, ...body, ...items].filter(Boolean);
}

/** Who each note names and links, built once per index. */
function mentionsOf(index: RecallIndex, notes: VaultNote[], diary: Diary | undefined): Mentions {
  const hit = memo.get(index);
  if (hit && hit.count === notes.length && hit.diary === diary) return hit;
  const out: Mentions = { count: notes.length, diary, bySubject: new Map(), linked: new Map(), byNote: new Map() };
  for (const note of notes) {
    if (index.own?.has(note.path) || index.blocked?.has(note.path)) continue;
    const ids = new Set<string>();
    const linked = new Map<string, number>();
    const self = "n:" + note.path;
    for (const name of [...note.links, ...note.people, ...note.topics]) {
      const id = index.names.get(fold(name))?.id;
      if (!id || id === self) continue;
      linked.set(id, (linked.get(id) ?? 0) + 1);
      ids.add(id);
    }
    for (const line of linesOf(note, diary)) {
      for (const id of findSubjects(index, line)) {
        if (id === self) continue;
        ids.add(id);
        let list = out.bySubject.get(id);
        if (!list) out.bySubject.set(id, (list = []));
        list.push({ note, line });
      }
    }
    if (linked.size > 0) out.linked.set(note.path, linked);
    if (ids.size > 0) out.byNote.set(note.path, ids);
  }
  memo.set(index, out);
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "3 Aug", or "3 Aug 2025" in another year than now: at most 11 characters. */
export function shortWhen(ms: number, now: number): string {
  const d = new Date(ms);
  return d.getDate() + " " + MONTHS[d.getMonth()] + (d.getFullYear() !== new Date(now).getFullYear() ? " " + d.getFullYear() : "");
}

/** FNV-1a of a key, as a short opaque id: no path or name ever leaves the vault through an id. */
function hashId(key: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
  return "c" + (hash >>> 0).toString(36);
}

const SENTENCE = /(?<=[.!?…])\s+(?=[\p{Lu}\p{N}"“'‘(])/u;

/** The part of a sentence around the first of these names, at most `max` characters. */
function around(sentence: string, names: string[], max: number): string {
  if (sentence.length <= max) return sentence;
  const lower = sentence.toLowerCase();
  let at = -1;
  for (const name of names) {
    const i = name ? lower.indexOf(name.toLowerCase()) : -1;
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at <= max / 2) return clamp(sentence, max);
  const space = sentence.lastIndexOf(" ", at - 20);
  return clamp("…" + sentence.slice(space < 0 ? 0 : space + 1), max);
}

type Built = {
  subject: Subject;
  name: string;
  names: string[];
  drafts: Draft[];
  selfLines: string[];
  diary: Diary | undefined;
  /** The keys of the connections a connection's note links or names. */
  reach: (d: Draft) => Set<string>;
};

/** The connections of a subject, all of them, ranked. Null for an unknown or blocked subject. */
function build(index: RecallIndex, notes: VaultNote[], subjectId: string, now: number, diary: Diary | undefined): Built | null {
  const subject = index.subjects.get(subjectId);
  if (!subject) return null;
  const name = clamp(sanitize(subject.name), 60);
  if (!name || namesBlocked(index, name)) return null;
  const self = subject.note;
  /** The person's own note and the importer-only notes merged into it. */
  const selves = [...(self ? [self] : []), ...(subject.merged ?? [])];
  const selfPaths = new Set(selves.map((n) => n.path));
  const m = mentionsOf(index, notes, diary);
  const hidden = (path: string) => index.own?.has(path) === true || index.blocked?.has(path) === true;

  const byPath = new Map<string, VaultNote>();
  const byTitle = new Map<string, VaultNote | null>();
  for (const note of notes) {
    if (hidden(note.path)) continue;
    byPath.set(norm(note.path.replace(/\.md$/i, "")), note);
    const key = fold(note.title);
    byTitle.set(key, byTitle.has(key) && byTitle.get(key) !== note ? null : note);
  }
  /** The note a link names: by its path, by a recall name, or by a title only one note has. */
  const resolve = (link: string): VaultNote | Subject | null => {
    if (link.includes("/")) return byPath.get(norm(link)) ?? null;
    const id = index.names.get(fold(link))?.id;
    const found = id ? index.subjects.get(id) : undefined;
    if (found) return found.note ?? (found.kind === "person" ? found : null);
    return byTitle.get(fold(link)) ?? null;
  };

  const drafts = new Map<string, Draft>();
  const blank = (key: string, kind: ConnectionKind, title: string, date: number | null): Draft => ({
    key,
    kind,
    title,
    date,
    strength: 0,
    note: null,
    person: null,
    lines: [],
    outbound: false,
    items: [],
    shared: [],
  });
  const kindOf = (note: VaultNote): ConnectionKind => {
    if (note.kind !== "note") return note.kind;
    const dir = note.path.includes("/") ? note.path.slice(0, note.path.lastIndexOf("/")) : "";
    return /(^|\/)projects?(\/|$)/i.test(dir) ? "project" : "note";
  };
  const noteDraft = (note: VaultNote): Draft | null => {
    if (selfPaths.has(note.path) || hidden(note.path)) return null;
    const key = "n:" + note.path;
    let draft = drafts.get(key);
    if (!draft) {
      draft = { ...blank(key, kindOf(note), nodeTitle(note), note.date), note };
      if (draft.kind === "person") draft.person = index.subjects.get(key) ?? null;
      drafts.set(key, draft);
    }
    return draft;
  };
  const personDraft = (person: Subject): Draft | null => {
    if (person.note) return noteDraft(person.note);
    if (person.id === subjectId) return null;
    let draft = drafts.get(person.id);
    if (!draft) {
      draft = { ...blank(person.id, "person", clamp(sanitize(person.name), TITLE_CHARS), null), person };
      drafts.set(person.id, draft);
    }
    return draft;
  };
  const target = (found: VaultNote | Subject | null): Draft | null => (found === null ? null : "path" in found ? noteDraft(found) : personDraft(found));

  // 1. Notes that link to the person (a meeting's people and topics count as links).
  for (const [path, ids] of m.linked) {
    const count = ids.get(subjectId);
    const note = count ? byPath.get(norm(path.replace(/\.md$/i, ""))) : undefined;
    const draft = note ? noteDraft(note) : null;
    if (draft && count) draft.strength += 2 * count;
  }
  // 2. Notes whose text names the person.
  for (const { note, line } of m.bySubject.get(subjectId) ?? []) {
    const draft = noteDraft(note);
    if (!draft) continue;
    draft.strength += 1;
    draft.lines.push(line);
  }
  // 3. What the person's own note links to.
  for (const link of selves.flatMap((n) => n.links)) {
    const draft = target(resolve(link));
    if (!draft) continue;
    draft.strength += 2;
    draft.outbound = true;
  }
  // 4. The chats, transcripts and notes the person's dated lines cite.
  for (const item of itemsOf(subject)) {
    if (!item.source) continue;
    const path = item.source.path;
    if (hidden(path + ".md") || hidden(path)) continue;
    const note = byPath.get(norm(path)) ?? (path.includes("/") ? undefined : (byTitle.get(fold(path)) ?? undefined));
    let draft: Draft | null;
    if (note) draft = noteDraft(note);
    else {
      const key = "c:" + norm(path);
      draft = drafts.get(key) ?? null;
      if (!draft) {
        draft = blank(key, "chat", chatTitle(item.source), null);
        drafts.set(key, draft);
      }
    }
    if (!draft) continue;
    draft.strength += 1;
    draft.items.push(item);
    if (draft.kind === "chat" && item.date !== null && (draft.date === null || item.date > draft.date)) draft.date = item.date;
  }
  // 5. People named in the same notes.
  const sharedNotes = [...drafts.values()].map((d) => d.note).filter((n): n is VaultNote => n !== null && n.kind !== "person");
  for (const note of sharedNotes) {
    for (const id of m.byNote.get(note.path) ?? []) {
      const person = id === subjectId ? undefined : index.subjects.get(id);
      if (!person || person.kind !== "person" || (person.note !== null && selfPaths.has(person.note.path))) continue;
      const draft = personDraft(person);
      if (!draft || draft.shared.includes(note)) continue;
      draft.strength += 1;
      draft.shared.push(note);
      if (draft.kind === "person" && note.date !== null && (draft.date === null || note.date > draft.date)) draft.date = note.date;
    }
  }

  const score = (d: Draft) => Math.log2(1 + d.strength) + (d.date === null ? 0 : RECENCY * 0.5 ** (Math.max(0, now - d.date) / HALF_LIFE));
  const sorted = [...drafts.values()]
    .filter((d) => d.strength > 0 && d.title !== "" && !namesBlocked(index, d.title))
    .map((d) => ({ d, s: score(d) }))
    .sort((a, b) => b.s - a.s || (b.d.date ?? -Infinity) - (a.d.date ?? -Infinity) || (a.d.title < b.d.title ? -1 : a.d.title > b.d.title ? 1 : 0) || (a.d.key < b.d.key ? -1 : 1))
    .map(({ d }) => d);
  // The first 24: at most KIND_SHARE of a kind while the others have more; then the rest in rank order.
  const picked = new Set<Draft>();
  const perKind = new Map<ConnectionKind, number>();
  for (const d of sorted) {
    if (picked.size >= MAX_CONNECTIONS) break;
    const n = perKind.get(d.kind) ?? 0;
    if (n >= KIND_SHARE) continue;
    perKind.set(d.kind, n + 1);
    picked.add(d);
  }
  for (const d of sorted) if (picked.size < MAX_CONNECTIONS) picked.add(d);
  const top = sorted.filter((d) => picked.has(d));
  const ranked = [...top, ...sorted.filter((d) => !picked.has(d))];
  const names = [subject.name, ...selves.flatMap((n) => [n.title, ...n.aliases]), subject.name.trim().split(/\s+/)[0] ?? ""].filter(Boolean);
  /** A link or a named subject as a connection key: "n:" + the note's path, or a person's id. */
  const keyOf = (found: VaultNote | Subject | null): string | null =>
    found === null ? null : "path" in found ? "n:" + found.path : found.note ? "n:" + found.note.path : found.id;
  const reach = (d: Draft): Set<string> => {
    const out = new Set<string>();
    if (!d.note) return out;
    for (const link of d.note.links) {
      const key = keyOf(resolve(link));
      if (key) out.add(key);
    }
    for (const id of m.byNote.get(d.note.path) ?? []) {
      const key = keyOf(index.subjects.get(id) ?? null);
      if (key) out.add(key);
    }
    return out;
  };
  return { subject, name, names, drafts: ranked, selfLines: selves.flatMap((n) => linesOf(n)), diary, reach };
}

/** A chat's title: the label of the link, or the file name without its date and id. */
function chatTitle(source: { path: string; label: string }): string {
  const base = source.path.split("/").pop() ?? source.path;
  const clean = base
    .replace(/\s*\[[0-9a-f]{4,}\]$/i, "")
    .replace(/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}[-:]\d{2}(?:[-:]\d{2})?)?[\s_-]*/, "")
    .replace(/[_]+/g, " ")
    .trim();
  const label = source.label.trim();
  const generic = !label || /^(transcript|chat|source|link|log|here|open)$/i.test(label) || fold(label) === fold(base);
  let title: string;
  if (generic) title = clean || base;
  else if (!clean || /^\d{4}-\d{2}(?:-\d{2})?$/.test(base)) title = label + " " + base;
  else title = clean;
  return clamp(sanitize(title.replace(/\s+/g, " ")), TITLE_CHARS);
}

/** Lines about the subject in one connection, best first: at most `max`, each cut to `chars` (or wrapped for detail). */
function aboutLines(index: RecallIndex, built: Built, d: Draft, now: number, detail: boolean): string[] {
  const id = built.subject.id;
  const out: string[] = [];
  const seen = new Set<string>();
  const max = detail ? DETAIL_LINES : ABOUT_LINES;
  const add = (text: string, names: string[] = built.names): boolean => {
    if (out.length >= max) return false;
    const clean = sanitize(text);
    if (!clean || seen.has(clean) || namesBlocked(index, clean)) return true;
    seen.add(clean);
    if (detail) {
      for (const sentence of clean.split(SENTENCE)) if (out.length < max && sentence.trim()) out.push(clamp(sentence.trim(), DETAIL_CHARS));
    } else out.push(around(clean, names, ABOUT_CHARS));
    return out.length < max;
  };
  /** The sentences of a line that pass a test; the whole line when it has one sentence. */
  const sentences = (line: string, test: (s: string) => boolean) => line.split(SENTENCE).filter(test);
  const naming = (s: string) => findSubjects(index, s).includes(id);

  for (const line of d.lines) for (const s of sentences(line, naming)) add(s);
  if (d.outbound && d.note) {
    const otherId = "n:" + d.note.path;
    const title = fold(d.note.title);
    const namesTarget = (s: string) => findSubjects(index, s).includes(otherId) || (title !== "" && fold(s).includes(title));
    for (const line of built.selfLines) for (const s of sentences(line, namesTarget)) add(s, [d.note.title]);
  }
  for (const item of d.items) {
    const when = item.date === null ? "" : shortWhen(item.date, now) + "  ·  ";
    if (detail) {
      add(itemLine(item));
      continue;
    }
    const said = item.did || item.who || item.asked || item.text;
    if (said) add(when + said);
  }
  if (d.person) {
    for (const note of d.shared) {
      const other = d.person.id;
      for (const line of linesOf(note, built.diary)) for (const s of sentences(line, (x) => naming(x) && findSubjects(index, x).includes(other))) add(s, [d.person.name]);
    }
    if (out.length === 0 && d.shared[0]) add("Both in " + nodeTitle(d.shared[0]));
    const lead = d.person.note?.lead;
    if (detail && lead) add(lead);
  }
  if (d.note && (out.length === 0 || detail)) {
    if (d.note.lead) add(detail ? d.note.lead : (d.note.lead.split(SENTENCE)[0] ?? d.note.lead));
    if (detail) {
      for (const decision of d.note.decisions) add("Decided: " + decision);
      // A daily note shows only its sentences that name the person (and its open tasks): never the rest of the diary.
      for (const line of linesOf(d.note, built.diary)) {
        if (d.note.kind !== "daily" || line.startsWith("Open: ")) add(line);
        else for (const s of sentences(line, naming)) add(s);
      }
    }
  }
  return out;
}

/** The person's own facts: lead sentences, the importer's lines, open tasks. */
function factsOf(index: RecallIndex, built: Built, now: number, max: number, chars: number): string[] {
  const note = built.subject.note;
  const raw = [
    ...(note?.lead ? note.lead.split(SENTENCE).slice(0, 2) : []),
    ...itemFacts(built.subject, new Date(now)),
    ...built.subject.tasks.map((t) => "Open: " + t.text),
  ];
  const out: string[] = [];
  for (const text of raw) {
    const clean = clamp(sanitize(text), chars);
    if (!clean || out.includes(clean) || namesBlocked(index, clean)) continue;
    out.push(clean);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * The graph of one person: up to 24 connections, strongest and newest first, each with 1 to 3 lines about the
 * person, and the person's own facts. Null for an unknown subject, or one whose name names a blocked note.
 */
export function personGraph(index: RecallIndex, notes: VaultNote[], subjectId: string, now: number | Date, diary?: Diary): PersonGraph | null {
  const at = typeof now === "number" ? now : now.getTime();
  const built = build(index, notes, subjectId, at, diary);
  if (!built) return null;
  const ids = new Set<string>();
  const unique = (key: string) => {
    let id = hashId(key);
    for (let n = 1; ids.has(id); n++) id = hashId(key + "#" + n);
    ids.add(id);
    return id;
  };
  const selfId = unique(built.subject.id);
  const sent = built.drafts.slice(0, MAX_CONNECTIONS);
  const strengths = sent.map((d) => Math.min(999, d.strength));
  const weight = (s: number) => Math.round((strengths.filter((x) => x <= s).length / strengths.length) * 1000) / 1000;
  const connections = sent.map(
    (d, i): Connection => ({ id: unique(d.key), kind: d.kind, title: d.title, date: d.date, strength: strengths[i]!, weight: weight(strengths[i]!), about: aboutLines(index, built, d, at, false) }),
  );
  const counts: Partial<Record<ConnectionKind, number>> = {};
  for (const d of built.drafts) counts[d.kind] = (counts[d.kind] ?? 0) + 1;
  // Cross links: two sent connections whose notes link or name each other, in rank order.
  const reach = sent.map((d) => built.reach(d));
  const links: [string, string][] = [];
  for (let i = 0; i < sent.length; i++)
    for (let j = i + 1; j < sent.length; j++)
      if (links.length < MAX_CROSS_LINKS && (reach[i]!.has(sent[j]!.key) || reach[j]!.has(sent[i]!.key))) links.push([connections[i]!.id, connections[j]!.id]);
  return { id: selfId, name: built.name, facts: factsOf(index, built, at, MAX_FACTS, ABOUT_CHARS), connections, total: built.drafts.length, counts, links };
}

/**
 * The keys of a subject's strongest connections that can be vault-graph nodes (people, meetings, projects and notes;
 * not chats or daily notes), strongest first, at most `max`: "n:" + a note's path, or a person's id. For the graph
 * the page holds, so the Recall view lights the person's strongest links (see `withSubject` in graph.ts).
 */
export function strongestKeys(index: RecallIndex, notes: VaultNote[], subjectId: string, now: number, diary?: Diary, max = 12): string[] {
  try {
    const built = build(index, notes, subjectId, now, diary);
    return built ? built.drafts.filter((d) => d.kind !== "chat" && d.kind !== "daily").slice(0, max).map((d) => d.key) : [];
  } catch (error) {
    log.warn("strongest connections failed", { error: String(error) });
    return [];
  }
}

/**
 * More of one connection (or, with the graph's own id, of the person's own note): up to 24 lines of at most 80
 * characters, from the same notes and by the same rules as the graph. Null when the id is not in the graph.
 */
export function personDetail(index: RecallIndex, notes: VaultNote[], subjectId: string, id: string, now: number | Date, diary?: Diary): PersonDetail | null {
  const at = typeof now === "number" ? now : now.getTime();
  const built = build(index, notes, subjectId, at, diary);
  if (!built) return null;
  const ids = new Set<string>();
  const unique = (key: string) => {
    let out = hashId(key);
    for (let n = 1; ids.has(out); n++) out = hashId(key + "#" + n);
    ids.add(out);
    return out;
  };
  if (unique(built.subject.id) === id) {
    const lines: string[] = [];
    const seen = new Set<string>();
    const sources = [...factsOf(index, built, at, DETAIL_LINES, 240), ...built.selfLines, ...itemsOf(built.subject).filter((i) => !i.intake).map(itemLine)];
    for (const text of sources) {
      const clean = sanitize(text);
      if (!clean || seen.has(clean) || namesBlocked(index, clean)) continue;
      seen.add(clean);
      for (const sentence of clean.split(SENTENCE)) if (lines.length < DETAIL_LINES && sentence.trim()) lines.push(clamp(sentence.trim(), DETAIL_CHARS));
      if (lines.length >= DETAIL_LINES) break;
    }
    return { title: clamp(built.name, TITLE_CHARS), lines };
  }
  for (const d of built.drafts) {
    if (unique(d.key) !== id) continue;
    return { title: d.title, lines: aboutLines(index, built, d, at, true).slice(0, DETAIL_LINES) };
  }
  return null;
}

/**
 * The person graph as the `recall` message carries it, checked against the protocol's limits. Undefined when the
 * subject has none or the graph fails: a cue never waits for, or breaks on, its graph.
 */
export function recallGraph(index: RecallIndex, notes: VaultNote[], subjectId: string, now: number, diary?: Diary): RecallGraph | undefined {
  try {
    const graph = personGraph(index, notes, subjectId, now, diary);
    if (!graph) return undefined;
    const wire: RecallGraph = {
      id: graph.id,
      facts: graph.facts,
      connections: graph.connections.map((c) => ({
        id: c.id,
        kind: c.kind,
        title: c.title,
        ...(c.date === null ? {} : { date: Math.round(c.date), when: shortWhen(c.date, now) }),
        strength: Math.max(1, c.strength),
        weight: c.weight,
        about: c.about,
      })),
      total: graph.total,
      counts: graph.counts,
      links: graph.links,
    };
    const parsed = RecallGraphSchema.safeParse(wire);
    if (parsed.success) return parsed.data;
    log.warn("person graph out of limits; the cue goes without it", { error: parsed.error.issues[0]?.message });
  } catch (error) {
    log.warn("person graph failed; the cue goes without it", { error: String(error) });
  }
  return undefined;
}

/** A line that is only a heading label, such as "LOG:" or "Notes:": it says nothing on its own. */
export const isLabelOnly = (line: string): boolean => /^[\p{L}\p{N} _/&-]{1,30}:\s*$/u.test(line.trim());

/** The answer to `recall_open`: the detail lines, or none when the connection is not found. Never throws. */
export function recallDetail(index: RecallIndex | null, notes: VaultNote[], subjectId: string | undefined, id: string, now: number, diary?: Diary): { title?: string; lines: string[] } {
  try {
    const detail = index && subjectId ? personDetail(index, notes, subjectId, id, now, diary) : null;
    if (detail) return { ...(detail.title ? { title: detail.title } : {}), lines: detail.lines.filter((line) => !isLabelOnly(line)) };
  } catch (error) {
    log.warn("person detail failed", { error: String(error) });
  }
  return { lines: [] };
}
