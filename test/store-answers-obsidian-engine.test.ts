import { describe, expect, it, vi } from "vitest";
import { memoryRelay } from "../mailbox/src/relay";
import { renderNote } from "../server/notes";
import { deriveKeys, mailbox, newCode, type MailboxHttp, type MailboxIndex } from "../src/core/mailbox";
import { NO_NAME_STATUS, createAnswersEngine } from "../src/store/answers";
import type { Engine } from "../src/store/backend";
import { memoryKeyValue } from "../src/store/mapstore";
import { NO_INDEX_MESSAGE } from "../src/store/mailboxstore";
import { memoryNoteCache } from "../src/store/vaultscan";
import { SETTINGS, clock, services, speak, sse, summaryReply, userText, type Services } from "./answerskit";
import { ORIGIN } from "./obsidiankit";
import { rig } from "./storekit";

/**
 * Answers with an Obsidian vault, end to end over the relay's own handler (mailbox/src/relay.ts): the plugin side
 * uploads an index and reads the inbox with the shared client, the engine scans, recalls and saves through it.
 */

const SARAH = `---
tags: [person]
role: Head of partnerships
company: Acme
---
Sarah Chen leads partnerships at Acme. She prefers short emails.
`;
const PRICING = `---
source: "Even G2"
started: "2026-11-20T10:00:00.000Z"
people: ["Sarah Chen"]
topics: ["pricing"]
tags: [meeting]
---
# Pricing call

## Summary

Sarah wants a yearly price for the studio.

## Action items

- [ ] **Me:** Send Sarah the pricing sheet
`;
const BLOCKED = `---
recall: false
tags: [person]
---
TOPSECRETBODY Dana Blocked works on a hidden project.
`;
const NOTES = {
  "People/Sarah Chen.md": SARAH,
  "People/Dana Blocked.md": BLOCKED,
  "Meetings/2026-11-20 10-00 Pricing call.md": PRICING,
  "Projects/Orion.md": "---\naliases: [Project Orion]\n---\nOrion is the redesign of the booking flow.\n",
};

function world(over: Services = {}, now: () => number = clock().now) {
  const relay = memoryRelay(now);
  const svc = services(over);
  const state = { down: false };
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith(ORIGIN)) return svc.fetch(input, init);
    if (state.down) throw new TypeError("Failed to fetch");
    return relay.handle(new Request(url, init));
  }) as typeof fetch;
  const http: MailboxHttp = async ({ method, url, headers, body }) => {
    const res = await relay.handle(new Request(url, { method, headers, ...(body ? { body: body as Uint8Array<ArrayBuffer> } : {}) }));
    return { status: res.status, body: new Uint8Array(await res.arrayBuffer()) };
  };
  return { relay, svc, state, fetchFn, http, now };
}

async function pluginOf(w: ReturnType<typeof world>, code = newCode()) {
  const box = mailbox(ORIGIN, await deriveKeys(code), w.http);
  return {
    code,
    share: (notes: Record<string, string>, at = w.now() - 3 * 60_000): Promise<void> =>
      box.putIndex({
        v: 1,
        at,
        vault: "Work",
        folders: ["People", "Meetings", "Projects"],
        notes: Object.entries(notes).map(([path, head]) => ({ path, version: `${head.length}`, size: head.length, head })),
      } satisfies MailboxIndex),
    inbox: async () => Promise.all((await box.listInbox()).map(async (item) => (await box.getNote(item.id))!)),
  };
}

const vault = (code: string) => ({ kind: "obsidian" as const, code, meetingsFolder: "Meetings", recallFolders: [] as string[] });

function start(w: ReturnType<typeof world>, settings: object, indexCache = memoryKeyValue()) {
  const r = rig(settings as never, w.fetchFn, w.now);
  const engine: Engine = createAnswersEngine({ cache: memoryNoteCache, audioGapMs: 5, mailbox: { origin: ORIGIN, cache: indexCache } })(r.ctx);
  return { ...r, engine };
}

describe("Answers with an Obsidian vault", () => {
  it("draws the graph and recalls notes from the plugin's index", async () => {
    const w = world({ claude: () => sse(["- She wants a yearly price."]) });
    const p = await pluginOf(w);
    await p.share(NOTES);
    const t = start(w, { ...SETTINGS, vault: vault(p.code) });
    await vi.waitFor(() => expect(t.of("vault_graph")).toHaveLength(1));
    const graph = t.of("vault_graph")[0]!;
    expect(graph.nodes.map((n) => n.title).sort()).toEqual(["Orion", "Pricing call", "Sarah Chen"]);

    t.engine.onMessage({ type: "ask", text: "What did Sarah say about pricing?" });
    await vi.waitFor(() => expect(t.of("answer_done")).toHaveLength(1));
    expect(t.of("recall")[0]!.name).toBe("Sarah Chen");
    expect(t.of("answer_start")[0]!.notes).toEqual(["Pricing call", "Sarah Chen"]);
    const question = userText(w.svc.questions()[0]!);
    expect(question).toContain("## Sarah Chen (person)");
    expect(question).toContain("Send Sarah the pricing sheet");
    // A note marked recall: false never leaves the page.
    expect(JSON.stringify([...w.svc.calls.map((c) => c.body), ...t.messages])).not.toContain("TOPSECRETBODY");
    // A fresh index: no age on the lens.
    expect(t.of("status").map((m) => m.text)).toEqual(["Listening…"]);
    t.engine.stop();
  });

  it("sends the person's graph with the cue and answers recall_open, as the server does", async () => {
    const w = world({ claude: () => sse(["- She wants a yearly price."]) });
    const p = await pluginOf(w);
    await p.share({ ...NOTES, "Daily/2026-11-21.md": "Coffee with [[Sarah Chen]] at noon. PRIVATEDIARY rest of the day.\n" });
    const t = start(w, { ...SETTINGS, vault: vault(p.code) });
    await vi.waitFor(() => expect(t.of("vault_graph")).toHaveLength(1));
    t.engine.onMessage({ type: "ask", text: "What did Sarah say about pricing?" });
    await vi.waitFor(() => expect(t.of("recall")).toHaveLength(1));
    await vi.waitFor(() => expect(t.of("answer_done")).toHaveLength(1));
    // Daily prose: the sentence that names her is on the lens only; nothing of the diary goes to Claude.
    expect(t.of("recall")[0]!.graph!.connections.find((c) => c.kind === "daily")!.about).toEqual(["Coffee with Sarah Chen at noon."]);
    expect(JSON.stringify(w.svc.calls.map((c) => c.body))).not.toMatch(/Coffee with|PRIVATEDIARY/);
    expect(JSON.stringify(t.messages)).not.toContain("PRIVATEDIARY");
    const cue = t.of("recall")[0]!;
    const meeting = cue.graph!.connections.find((c) => c.title === "Pricing call")!;
    expect(meeting).toMatchObject({ kind: "meeting", about: ["Sarah wants a yearly price for the studio.", "Open: Me: Send Sarah the pricing sheet"] });
    expect(cue.graph!.facts[0]).toBe("Head of partnerships, Acme.");
    t.engine.onMessage({ type: "recall_open", name: cue.name, id: meeting.id });
    const detail = t.of("recall_detail")[0]!;
    expect(detail).toMatchObject({ name: "Sarah Chen", id: meeting.id, title: "Pricing call" });
    expect(detail.lines).toContain("Sarah wants a yearly price for the studio.");
    expect(JSON.stringify(t.messages)).not.toContain("TOPSECRETBODY");
    t.engine.stop();
  });

  it("saves a meeting as one note in the inbox, with the server's file name and content", async () => {
    const c = clock();
    const w = world({ speech: ["What does it cost per seat?", "It costs forty dollars."], claude: () => sse(["- Forty dollars."]) }, c.now);
    const p = await pluginOf(w);
    await p.share(NOTES);
    const t = start(w, { ...SETTINGS, vault: vault(p.code) });
    speak(t.engine, "other");
    await vi.waitFor(() => expect(t.of("answer_done")).toHaveLength(1));
    speak(t.engine, "self");
    await vi.waitFor(() => expect(t.of("utterance")).toHaveLength(2));
    t.engine.onMessage({ type: "end_meeting" });
    await vi.waitFor(() => expect(t.of("status").map((m) => m.text)).toContain("Saved: Pricing call with Sarah"));

    const inbox = await p.inbox();
    expect(inbox).toHaveLength(1);
    expect(inbox[0]!.path).toBe("Meetings/2026-11-25 14-05 Pricing call with Sarah.md");
    const at = new Date(c.now());
    const summary = JSON.parse(((await summaryReply().json()) as { content: { text: string }[] }).content[0]!.text);
    const lines = [
      { at, speaker: "other" as const, text: "What does it cost per seat?" },
      { at, speaker: "self" as const, text: "It costs forty dollars." },
    ];
    expect(inbox[0]!.text).toBe(renderNote("Pricing call with Sarah", summary, lines, [{ at, question: "What does it cost per seat?", answer: "- Forty dollars." }], []));
    t.engine.stop();
  });

  it("tells the lens once to open Obsidian when the plugin has sent nothing, and still saves meetings", async () => {
    const w = world({ speech: ["Thanks, bye"] });
    const p = await pluginOf(w);
    const t = start(w, { ...SETTINGS, vault: vault(p.code) });
    await vi.waitFor(() => expect(t.of("error")).toHaveLength(1));
    expect(t.of("error")[0]!.message).toBe(NO_INDEX_MESSAGE);
    speak(t.engine, "other");
    await vi.waitFor(() => expect(t.of("utterance")).toHaveLength(1));
    t.engine.onMessage({ type: "end_meeting" });
    await vi.waitFor(() => expect(t.of("status").map((m) => m.text)).toContain("Saved: Pricing call with Sarah"));
    expect((await p.inbox()).map((n) => n.path)).toEqual(["Meetings/2026-11-25 14-05 Pricing call with Sarah.md"]);
    expect(t.of("error")).toHaveLength(1);
    t.engine.stop();
  });

  it("says when the notes from Obsidian are old", async () => {
    const w = world();
    const p = await pluginOf(w);
    await p.share(NOTES, w.now() - 3 * 86_400_000);
    const t = start(w, { ...SETTINGS, vault: vault(p.code) });
    await vi.waitFor(() => expect(t.of("status").map((m) => m.text)).toContain("Notes from Obsidian are from 3 days ago. Open Obsidian to update them."));
    t.engine.stop();
  });

  it("recalls from the index kept on the phone when there is no connection", async () => {
    const w = world({ claude: () => sse(["- x"]) });
    const p = await pluginOf(w);
    await p.share(NOTES);
    const kept = memoryKeyValue();
    const first = start(w, { ...SETTINGS, vault: vault(p.code) }, kept);
    await vi.waitFor(() => expect(first.of("vault_graph")).toHaveLength(1));
    first.engine.stop();
    await new Promise((resolve) => setTimeout(resolve, 10));

    w.state.down = true;
    const t = start(w, { ...SETTINGS, vault: vault(p.code) }, kept);
    await vi.waitFor(() => expect(t.of("vault_graph")).toHaveLength(1));
    expect(t.of("status").map((m) => m.text)).toContain("No connection. Using notes from 3 min ago.");
    t.engine.onMessage({ type: "ask", text: "Is Sarah joining today?" });
    await vi.waitFor(() => expect(t.of("recall")).toHaveLength(1));
    t.engine.stop();
  });

  it("asks for the wearer's name, which recall needs", async () => {
    const w = world();
    const p = await pluginOf(w);
    await p.share(NOTES);
    const t = start(w, { ...SETTINGS, userName: undefined, vault: vault(p.code) });
    expect(t.of("status").map((m) => m.text)).toContain(NO_NAME_STATUS);
    t.engine.stop();
  });
});
