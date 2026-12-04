import { clamp, fold, namesBlocked, sanitize, stripStamp, when, type RecallIndex, type Subject } from "./recall";
import type { VaultNote } from "./vault";

export const MAX_NODES = 80, MAX_LINKS = 240, TITLE_CHARS = 40;

export type GraphNode = { id: number; title: string; kind: "person" | "topic" | "meeting" };
export type VaultGraph = {
  nodes: GraphNode[];
  links: [number, number][];
  /** Recall subject id → node id, for `recall.id`. Not sent. */
  ids: Map<string, number>;
  /** Counts only: the notes recall may quote and the people it knows, graph or not. */
  total: { notes: number; people: number };
};

/** The title the glasses see for a note: no date stamp on a meeting, only characters the lens can draw, at most 40. */
export function nodeTitle(note: Pick<VaultNote, "kind" | "title">): string {
  return clamp(sanitize(note.kind === "meeting" ? stripStamp(note.title) : note.title), TITLE_CHARS);
}

const num = (a: number, b: number) => a - b;

/** A possible node: a person or topic subject, or a meeting note. */
type Candidate = { kind: GraphNode["kind"]; title: string; subject: Subject | null; note: VaultNote | null; recency: number };

const KIND_RANK: Record<GraphNode["kind"], number> = { person: 0, topic: 1, meeting: 2 };

/**
 * The vault as titles and links, from the recall index: people, topics and meetings, up to 80. When there are more,
 * the best connected stay: the most links in the graph of all of them, then people before topics before meetings,
 * then the newest, then by name. Nodes are listed people, then topics (by name), then meetings (newest first).
 * Only what recall may already quote: the index holds no blocked, excluded, hidden or own note. A title that
 * contains the name of a blocked note, or a subject that its own name does not reach, is left out too.
 * Pure and ordered, so one vault gives one graph.
 */
export function buildGraph(index: RecallIndex, notes: Iterable<VaultNote>): VaultGraph {
  const safe = (title: string) => title !== "" && !namesBlocked(index, title);
  const byName = (a: { name: string; id: string }, b: { name: string; id: string }) =>
    fold(a.name).localeCompare(fold(b.name)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const subjects = [...index.subjects.values()].filter((s) => index.names.get(fold(s.name))?.id === s.id);

  // Every possible node, in the order the graph lists them.
  const all: Candidate[] = [];
  const subjectAt = new Map<string, number>();
  for (const kind of ["person", "topic"] as const) {
    for (const subject of subjects.filter((s) => s.kind === kind).sort(byName)) {
      const title = subject.note ? nodeTitle(subject.note) : clamp(sanitize(subject.name), TITLE_CHARS);
      if (!safe(title)) continue;
      subjectAt.set(subject.id, all.length);
      all.push({ kind, title, subject, note: subject.note, recency: subject.note ? when(subject.note) : 0 });
    }
  }
  const meetingAt = new Map<string, number>();
  const meetings = [...notes]
    .filter((n) => n.kind === "meeting")
    .sort((a, b) => when(b) - when(a) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const note of meetings) {
    const title = nodeTitle(note);
    if (!safe(title)) continue;
    meetingAt.set(fold(stripStamp(note.title)), all.length);
    meetingAt.set(fold(note.title), all.length);
    all.push({ kind: "meeting", title, subject: null, note, recency: when(note) });
  }

  // The links of all of them: wikilinks of a subject's note, and a meeting's people, topics and links.
  const resolve = (name: string): number | undefined => {
    const key = fold(name);
    const id = index.names.get(key)?.id;
    return (id ? subjectAt.get(id) : undefined) ?? meetingAt.get(key);
  };
  const subjectPairs: [number, number][] = [];
  const meetingPairs: [number, number][] = [];
  all.forEach((c, from) => {
    if (c.kind === "meeting" && c.note) {
      for (const name of [...c.note.people, ...c.note.topics, ...c.note.links]) {
        const to = resolve(name);
        if (to !== undefined && to !== from) meetingPairs.push([Math.min(from, to), Math.max(from, to)]);
      }
    } else if (c.note) {
      for (const link of c.note.links) {
        const to = resolve(link);
        if (to !== undefined && to !== from) subjectPairs.push([Math.min(from, to), Math.max(from, to)]);
      }
    }
  });

  // The 80 best connected.
  let chosen = all.map((_, i) => i);
  if (all.length > MAX_NODES) {
    const degree = all.map(() => new Set<number>());
    for (const [a, b] of [...subjectPairs, ...meetingPairs]) {
      degree[a]!.add(b);
      degree[b]!.add(a);
    }
    chosen = chosen
      .sort((a, b) => degree[b]!.size - degree[a]!.size || KIND_RANK[all[a]!.kind] - KIND_RANK[all[b]!.kind] || all[b]!.recency - all[a]!.recency || fold(all[a]!.title).localeCompare(fold(all[b]!.title)) || a - b)
      .slice(0, MAX_NODES)
      .sort((a, b) => a - b);
  }
  const nodeOf = new Map(chosen.map((c, id) => [c, id]));
  const nodes: GraphNode[] = chosen.map((c, id) => ({ id, title: all[c]!.title, kind: all[c]!.kind }));
  const ids = new Map<string, number>();
  for (const [subjectId, c] of subjectAt) {
    const node = nodeOf.get(c);
    if (node !== undefined) ids.set(subjectId, node);
  }

  const order = (pairs: [number, number][]) => {
    const out = new Set<string>();
    for (const [a, b] of pairs) {
      const x = nodeOf.get(a);
      const y = nodeOf.get(b);
      if (x !== undefined && y !== undefined && x !== y) out.add(Math.min(x, y) + "," + Math.max(x, y));
    }
    return [...out].map((s) => s.split(",").map(Number) as [number, number]).sort((a, b) => num(a[0], b[0]) || num(a[1], b[1]));
  };
  const links: [number, number][] = [];
  const seen = new Set<string>();
  for (const [a, b] of [...order(subjectPairs), ...order(meetingPairs)]) {
    if (links.length >= MAX_LINKS) break;
    if (seen.has(a + "," + b)) continue;
    seen.add(a + "," + b);
    links.push([a, b]);
  }
  return { nodes, links, ids, total: { notes: index.quotable, people: subjects.filter((s) => s.kind === "person").length } };
}

/**
 * The graph with a node for the subject of a recall cue, and for its strongest neighbours: up to 3 of `neighbours`
 * (connection keys from the person graph, strongest first: "n:" + a note's path, or a person's id) that can be nodes
 * (a person, a topic or a meeting), so the Recall view lights and labels them. A missing node is added below 80
 * nodes, else it takes the place (and the id) of the weakest node: the fewest links, the last of those, never one in
 * `keep` or one just placed. The subject's links to the neighbours come first in the links, then the links of every
 * new node to the nodes already there (its note's links, the meetings that name it, the subjects whose notes link it),
 * within 240. Null when the subject is unknown, its title may not be sent, or the graph is empty. The graph passed in
 * is not changed.
 */
export function withSubject(
  index: RecallIndex,
  notes: Iterable<VaultNote>,
  graph: VaultGraph,
  subjectId: string,
  keep: ReadonlySet<number> = new Set(),
  neighbours: readonly string[] = [],
): VaultGraph | null {
  const subject = index.subjects.get(subjectId);
  if (!subject || graph.nodes.length === 0) return null;
  const safe = (title: string) => title !== "" && !namesBlocked(index, title);
  const subjectTitle = (s: Subject) => (s.note ? nodeTitle(s.note) : clamp(sanitize(s.name), TITLE_CHARS));
  const noteList = [...notes];
  const meetingByPath = new Map(noteList.filter((n) => n.kind === "meeting").map((n) => [n.path, n]));

  const nodes = graph.nodes.map((node) => ({ ...node }));
  const ids = new Map(graph.ids);
  let links = graph.links.map((l) => [...l] as [number, number]);
  const meetingNode = new Map<string, number>();
  nodes.forEach((node, i) => {
    if (node.kind === "meeting" && !meetingNode.has(fold(node.title))) meetingNode.set(fold(node.title), i);
  });
  const taken = new Set(keep);

  /** A place for a new node: the next id below 80, else the weakest node not taken. */
  const place = (kind: GraphNode["kind"], title: string): number | null => {
    let slot = nodes.length;
    if (slot >= MAX_NODES) {
      const degree = nodes.map(() => 0);
      for (const [a, b] of links) {
        degree[a] = (degree[a] ?? 0) + 1;
        degree[b] = (degree[b] ?? 0) + 1;
      }
      slot = -1;
      for (let i = nodes.length - 1; i >= 0; i--) if (!taken.has(i) && (slot < 0 || (degree[i] ?? 0) < (degree[slot] ?? 0))) slot = i;
      if (slot < 0) return null;
      for (const [id, node] of [...ids]) if (node === slot) ids.delete(id);
      for (const [key, node] of [...meetingNode]) if (node === slot) meetingNode.delete(key);
      links = links.filter(([a, b]) => a !== slot && b !== slot);
    }
    nodes[slot] = { id: slot, title, kind };
    if (kind === "meeting") meetingNode.set(fold(title), slot);
    taken.add(slot);
    return slot;
  };

  // The subject.
  let self = ids.get(subjectId);
  if (self === undefined) {
    const title = subjectTitle(subject);
    if (!safe(title)) return null;
    const slot = place(subject.kind, title);
    if (slot === null) return null;
    self = slot;
    ids.set(subjectId, self);
  }
  taken.add(self);

  // The strongest neighbours that can be nodes: up to 3, in the graph already or put in now.
  type Placed = { node: number; subject: Subject | null; meeting: VaultNote | null };
  const placed: Placed[] = [{ node: self, subject, meeting: null }];
  const lit: number[] = [];
  for (const key of neighbours) {
    if (lit.length >= 3) break;
    if (key === subjectId) continue;
    const other = index.subjects.get(key);
    const meeting = other ? null : key.startsWith("n:") ? (meetingByPath.get(key.slice(2)) ?? null) : null;
    let node = other ? ids.get(key) : meeting ? meetingNode.get(fold(nodeTitle(meeting))) : undefined;
    if (node === undefined) {
      if (!other && !meeting) continue;
      const title = other ? subjectTitle(other) : nodeTitle(meeting!);
      if (!safe(title)) continue;
      const slot = place(other ? other.kind : "meeting", title);
      if (slot === null) continue;
      node = slot;
      if (other) ids.set(key, node);
      placed.push({ node, subject: other ?? null, meeting });
    }
    if (node !== self && !lit.includes(node)) {
      lit.push(node);
      taken.add(node);
    }
  }

  // The links: the subject to its neighbours first, then each new node's own links to the graph.
  const resolve = (name: string): number | undefined => {
    const id = index.names.get(fold(name))?.id;
    return (id ? ids.get(id) : undefined) ?? meetingNode.get(fold(name)) ?? meetingNode.get(fold(stripStamp(name)));
  };
  const front: [number, number][] = lit.map((n) => [Math.min(self!, n), Math.max(self!, n)]);
  const more: [number, number][] = [];
  const add = (a: number, b: number | undefined) => {
    if (b !== undefined && a !== b) more.push([Math.min(a, b), Math.max(a, b)]);
  };
  for (const p of placed) {
    if (p.meeting) {
      for (const name of [...p.meeting.people, ...p.meeting.topics, ...p.meeting.links]) add(p.node, resolve(name));
      continue;
    }
    const s = p.subject!;
    const reaches = (name: string) => index.names.get(fold(name))?.id === s.id;
    for (const link of s.note?.links ?? []) add(p.node, resolve(link));
    for (const note of noteList) {
      if (note.kind === "meeting" && [...note.people, ...note.topics, ...note.links].some(reaches)) add(p.node, meetingNode.get(fold(nodeTitle(note))));
    }
    for (const [id, node] of ids) if (index.subjects.get(id)?.note?.links.some(reaches)) add(p.node, node);
  }
  const out: [number, number][] = [];
  const have = new Set<string>();
  const push = (pair: [number, number]) => {
    const key = pair.join(",");
    if (have.has(key)) return;
    have.add(key);
    out.push(pair);
  };
  for (const pair of front) push(pair);
  for (const pair of links) push(pair);
  for (const pair of more) push(pair);
  return { nodes, links: out.slice(0, MAX_LINKS), ids, total: graph.total };
}

/**
 * The graph a page holds: the signature of the vault's own graph it came from (`base`), the graph as sent, and the
 * nodes of the latest cues and their neighbours (newest last), which a later cue never takes the place of.
 */
export type SentGraph = { base: string; graph: VaultGraph; pinned: number[] };

/** How many cue nodes are kept from being replaced: the latest two cues with their three neighbours each. */
const PINNED = 8;

const same = (a: VaultGraph, b: VaultGraph): boolean => JSON.stringify([a.nodes, a.links]) === JSON.stringify([b.nodes, b.links]);

/**
 * Before a cue for `subjectId`: the page's graph with nodes for the subject and its strongest `neighbours` (see
 * withSubject). `changed`: the graph changed, so send `sent.graph` as `vault_graph` before the `recall`; then use
 * `sent.graph.ids`. The subject and its lit neighbours are pinned. `sent` stays as it was when the subject cannot get a node.
 */
export function graphForCue(index: RecallIndex, notes: Iterable<VaultNote>, sent: SentGraph, subjectId: string, neighbours: readonly string[] = []): { sent: SentGraph; changed: boolean } {
  const graph = withSubject(index, notes, sent.graph, subjectId, new Set(sent.pinned), neighbours);
  const node = graph?.ids.get(subjectId);
  if (!graph || node === undefined) return { sent, changed: false };
  const lit = graph.links.filter(([a, b]) => a === node || b === node).slice(0, 3).map(([a, b]) => (a === node ? b : a));
  const fresh = [node, ...lit];
  const pinned = [...sent.pinned.filter((n) => !fresh.includes(n)), ...lit, node].slice(-PINNED);
  const changed = !same(graph, sent.graph);
  return { sent: { base: sent.base, graph: changed ? graph : sent.graph, pinned }, changed };
}
