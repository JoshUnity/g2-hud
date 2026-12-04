import { afterEach, describe, expect, it, vi } from "vitest";
import { renderNote } from "../server/notes";
import { createAnswersEngine, VAULT_ERROR } from "../src/store/answers";
import type { Engine } from "../src/store/backend";
import { memoryNoteCache, recallConfigFor, RemoteVault } from "../src/store/vaultscan";
import { githubStore } from "../src/store/vaultstore";
import { GITHUB, SETTINGS, bodyOf, claudeError, clock, speak, sse, summaryReply, systemText, userText, services, type Services } from "./answerskit";
import { repoFetch } from "./githubkit";
import { rig } from "./storekit";

afterEach(() => vi.useRealTimers());

const SARAH = `---
tags: [person]
role: Head of partnerships
company: Acme
---
Sarah Chen leads partnerships at Acme. She prefers short emails.

She is planning a launch in March.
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

## Decisions

- Keep the yearly price

## Action items

- [ ] **Me:** Send Sarah the pricing sheet

## Transcript

- 10:00:00 **Them:** hello
`;
const BLOCKED = `---
recall: false
aliases: [Dee]
tags: [person]
---
TOPSECRETBODY Dana Blocked works on a hidden project.
`;
const ORION = `---
aliases: [Project Orion]
---
Orion is the redesign of the booking flow.
`;
const FILES = {
  "People/Sarah Chen.md": SARAH,
  "People/Dana Blocked.md": BLOCKED,
  "Meetings/2026-11-20 10-00 Pricing call.md": PRICING,
  "Projects/Orion.md": ORION,
  "Private/Diary.md": "I should never be read. Josh Diary.",
  ".obsidian/workspace.md": "hidden",
};

const make = (settings: object, over: Services = {}, now?: () => number, extra: { idleMs?: number } = {}) => {
  const svc = services(over);
  const r = rig(settings as never, svc.fetch, now);
  const engine: Engine = createAnswersEngine({ cache: memoryNoteCache, audioGapMs: 5, ...extra })(r.ctx);
  return { ...svc, ...r, engine };
};
const withVault = { ...SETTINGS, vault: GITHUB };
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

describe("notes recall from a GitHub repository", () => {
  it("sends the graph, a cue for a known person and the notes behind the answer", async () => {
    const t = make(withVault, { repo: { files: FILES }, claude: () => sse(["- She wants a yearly price."]) });
    await vi.waitFor(() => expect(t.of("vault_graph")).toHaveLength(1));
    const graph = t.of("vault_graph")[0]!;
    expect(graph.nodes.map((n) => n.title).sort()).toEqual(["Orion", "Pricing call", "Sarah Chen"]);
    expect(graph.total).toEqual({ notes: 3, people: 1 });
    // The first message is the greeting, the graph comes after the first scan.
    expect(t.messages[0]).toEqual({ type: "status", text: "Listening…" });

    t.engine.onMessage({ type: "ask", text: "What did Sarah say about pricing?" });
    await vi.waitFor(() => expect(t.of("answer_done")).toHaveLength(1));
    const order = t.messages.map((m) => m.type).filter((x) => x !== "vault_graph");
    expect(order).toEqual(["status", "utterance", "recall", "thinking", "answer_start", "answer_delta", "answer_done"]);
    const cue = t.of("recall")[0]!;
    expect(cue.name).toBe("Sarah Chen");
    expect(cue.id).toBe(graph.nodes.find((n) => n.title === "Sarah Chen")!.id);
    expect(cue.facts.join(" ")).toContain("Pricing call");
    expect(t.of("answer_start")[0]!.notes).toEqual(["Pricing call", "Sarah Chen"]);

    const call = t.questions()[0]!;
    expect(systemText(call)).toContain("A <vault_notes> block can come before the transcript");
    expect(userText(call)).toContain("<vault_notes>");
    expect(userText(call)).toContain("## Sarah Chen (person)");
    expect(userText(call)).toContain("Open from that meeting (2026-11-20, may be done already): Me: Send Sarah the pricing sheet");
    t.engine.stop();
  });

  it("never lets a note marked recall: false leave the page, or a folder that was not named", async () => {
    const t = make(withVault, { repo: { files: FILES }, claude: () => sse(["- x"]) });
    await vi.waitFor(() => expect(t.of("vault_graph")).toHaveLength(1));
    t.engine.onMessage({ type: "ask", text: "Is Dana Blocked coming? Dee said maybe." });
    await vi.waitFor(() => expect(t.of("answer_done")).toHaveLength(1));
    // No cue, no notes, no extract.
    expect(t.of("recall")).toHaveLength(0);
    expect(t.of("answer_start")[0]!.notes).toBeUndefined();
    expect(userText(t.questions()[0]!)).not.toContain("<vault_notes>");
    // Everything that went out of the page to Claude and the speech service.
    const out = JSON.stringify([...t.questions(), ...t.summaries()].map((c) => c.body));
    expect(out).not.toContain("TOPSECRETBODY");
    expect(out).not.toContain("hidden project");
    // And nothing the page sent back to the app.
    expect(JSON.stringify(t.messages)).not.toContain("TOPSECRETBODY");
    expect(JSON.stringify(t.of("vault_graph"))).not.toMatch(/Dana|Dee/);
    // The folders that were not named, and hidden folders, were not read at all.
    const read = t.github().map((c) => decodeURIComponent(c.url));
    expect(read.some((u) => u.includes("Private/Diary"))).toBe(false);
    expect(read.some((u) => u.includes(".obsidian"))).toBe(false);
    t.engine.stop();
  });

  it("does not cue a person again after the lens showed the cue", async () => {
    const c = clock();
    const t = make(withVault, { repo: { files: FILES }, claude: () => sse(["- x"]) }, c.now);
    await vi.waitFor(() => expect(t.of("vault_graph")).toHaveLength(1));
    t.engine.onMessage({ type: "ask", text: "Is Sarah joining today?" });
    await vi.waitFor(() => expect(t.of("recall")).toHaveLength(1));
    t.engine.onMessage({ type: "recall_shown", name: "Sarah Chen" });
    c.advance(60_000);
    t.engine.onMessage({ type: "ask", text: "Did Sarah reply yet?" });
    await vi.waitFor(() => expect(t.of("utterance")).toHaveLength(2));
    expect(t.of("recall")).toHaveLength(1);
    t.engine.stop();
  });

  it("has no recall when no folder is named, but still saves meetings", async () => {
    const t = make({ ...SETTINGS, vault: { ...GITHUB, recallFolders: [] } }, { repo: { files: FILES }, claude: () => sse(["- x"]) });
    t.engine.onMessage({ type: "ask", text: "Is Sarah joining today?" });
    await vi.waitFor(() => expect(t.of("answer_done")).toHaveLength(1));
    expect(t.of("vault_graph")).toHaveLength(0);
    expect(t.of("recall")).toHaveLength(0);
    // Only the folder of the meetings was listed, to find past meetings.
    expect(t.github().every((c) => !c.url.includes("People"))).toBe(true);
    t.engine.stop();
  });

  it("tells the lens once when the token is refused", async () => {
    const t = make({ ...SETTINGS, vault: { ...GITHUB, token: "ghp-wrong" } }, { repo: { files: FILES } });
    await vi.waitFor(() => expect(t.of("error")).toHaveLength(1));
    expect(t.of("error")[0]!.message).toBe("GitHub token was refused. Check it on your phone.");
    expect(JSON.stringify(t.messages)).not.toContain("ghp-wrong");
    t.engine.stop();
  });
});

describe("the scan", () => {
  const config = () => recallConfigFor({ ...SETTINGS, vault: GITHUB })!;
  const vaultOver = (r: ReturnType<typeof repoFetch>, cache = memoryNoteCache(), options: Partial<ConstructorParameters<typeof RemoteVault>[3]> = {}) =>
    new RemoteVault(config(), githubStore(GITHUB, r.fetch), cache, { scope: "me/notes@main", ...options });
  const reads = (r: ReturnType<typeof repoFetch>) => r.calls.filter((c) => c.url.includes("/contents/")).length;

  it("reads a file again only when its blob sha changed", async () => {
    const r = repoFetch({ files: FILES });
    const v = vaultOver(r);
    expect(await v.refresh(true)).toBe(true);
    // Under the named folders: Sarah, Dana (blocked), Pricing, Orion.
    expect(reads(r)).toBe(4);
    expect(v.info).toMatchObject({ files: 4, fetched: 4, cached: 0 });
    expect(await v.refresh(true)).toBe(false);
    expect(reads(r)).toBe(4);
    r.files.set("People/Sarah Chen.md", SARAH + "\nShe moved to Rotterdam.\n");
    expect(await v.refresh(true)).toBe(true);
    expect(reads(r)).toBe(5);
    expect(v.notes.find((n) => n.title === "Sarah Chen")!.paras.join(" ")).toContain("Rotterdam");
    r.files.delete("Projects/Orion.md");
    expect(await v.refresh(true)).toBe(true);
    expect(v.info!.removed).toBe(1);
    expect(v.notes.map((n) => n.title)).not.toContain("Orion");
  });

  it("keeps parsed notes in the cache, so a new visit reads nothing", async () => {
    const r = repoFetch({ files: FILES });
    const cache = memoryNoteCache();
    await vaultOver(r, cache).refresh(true);
    const before = reads(r);
    const second = vaultOver(r, cache);
    expect(await second.refresh(true)).toBe(true);
    expect(reads(r)).toBe(before);
    expect(second.info).toMatchObject({ fetched: 0, cached: 4 });
    expect(second.blocked.map((b) => b.path)).toEqual(["People/Dana Blocked.md"]);
  });

  it("does not use a cached note made under other settings", async () => {
    const r = repoFetch({ files: FILES });
    const cache = memoryNoteCache();
    await vaultOver(r, cache).refresh(true);
    const other = new RemoteVault({ ...config(), meetings: "Talks" }, githubStore(GITHUB, r.fetch), cache, { scope: "me/notes@main" });
    await other.refresh(true);
    expect(other.info!.cached).toBe(0);
  });

  it("caps the reads per scan and finishes at the next one", async () => {
    const r = repoFetch({ files: FILES });
    const v = vaultOver(r, memoryNoteCache(), { maxReads: 2 });
    await v.refresh(true);
    expect(v.info).toMatchObject({ fetched: 2, deferred: 2 });
    expect(v.notes.length + v.blocked.length).toBe(2);
    await v.refresh(true);
    expect(v.info).toMatchObject({ fetched: 2, deferred: 0 });
    expect(v.notes.length + v.blocked.length).toBe(4);
  });

  it("caps the number of notes and says so", async () => {
    const r = repoFetch({ files: FILES });
    const v = vaultOver(r, memoryNoteCache(), { maxNotes: 3 });
    await v.refresh(true);
    expect(v.info).toMatchObject({ files: 3, capped: true });
  });

  it("scans at most once a minute unless forced", async () => {
    const c = clock();
    const r = repoFetch({ files: FILES });
    const v = vaultOver(r, memoryNoteCache(), { now: c.now });
    await v.refresh();
    const calls = r.calls.length;
    r.files.set("People/New Person.md", "New Person is a person.\n\nMore text.");
    expect(await v.refresh()).toBe(false);
    expect(r.calls.length).toBe(calls);
    c.advance(61_000);
    expect(await v.refresh()).toBe(true);
  });

  it("keeps the last index and reports a refused token, without throwing", async () => {
    const r = repoFetch({ files: FILES });
    const problems: unknown[] = [];
    const bad = new RemoteVault(config(), githubStore({ ...GITHUB, token: "nope" }, r.fetch), memoryNoteCache(), { scope: "x", onProblem: (e) => problems.push(e) });
    expect(await bad.refresh(true)).toBe(false);
    expect(problems).toHaveLength(1);
    expect(bad.index).toBeNull();
  });

  it("skips a binary file and a file marked as a draft", async () => {
    const r = repoFetch({ files: { "People/Bin.md": "a\0b", "People/Draft.md": "---\nstatus: recording\n---\nx y z w", "People/Ok Person.md": "---\ntags: [person]\n---\nOk Person is fine." } });
    const v = vaultOver(r);
    await v.refresh(true);
    expect(v.notes.map((n) => n.title)).toEqual(["Ok Person"]);
  });
});

describe("meetings saved to the repository", () => {
  const talk = async (t: ReturnType<typeof make>, other = "What does it cost per seat?", self = "It costs forty dollars.") => {
    speak(t.engine, "other");
    await vi.waitFor(() => expect(t.of("answer_done").length).toBeGreaterThan(0));
    speak(t.engine, "self");
    await vi.waitFor(() => expect(t.of("utterance")).toHaveLength(2));
    return { other, self };
  };

  it("writes the note to the meetings folder with the server's file name and content", async () => {
    const c = clock();
    const t = make({ ...SETTINGS, vault: { ...GITHUB, recallFolders: [] } }, { repo: { files: {} }, speech: ["What does it cost per seat?", "It costs forty dollars."], claude: () => sse(["- Forty dollars.\n", "- Per seat."]) }, c.now);
    await talk(t);
    t.engine.onMessage({ type: "end_meeting" });
    await vi.waitFor(() => expect(t.of("status").map((m) => m.text)).toContain("Saved: Pricing call with Sarah"));

    const repo = t.repo!;
    expect(repo.puts).toHaveLength(1);
    const at = new Date(c.now());
    expect(repo.puts[0]!.path).toBe("Meetings/2026-11-25 14-05 Pricing call with Sarah.md");
    const lines = [
      { at, speaker: "other" as const, text: "What does it cost per seat?" },
      { at, speaker: "self" as const, text: "It costs forty dollars." },
    ];
    const reply = (await summaryReply().json()) as { content: { text: string }[] };
    const summary = JSON.parse(reply.content[0]!.text);
    expect(repo.puts[0]!.text).toBe(renderNote("Pricing call with Sarah", summary, lines, [{ at, question: "What does it cost per seat?", answer: "- Forty dollars.\n- Per seat." }], []));
    expect(repo.puts[0]!.text).toContain('source: "Even G2"');
    expect(repo.puts[0]!.text).toContain("**A:** - Forty dollars. - Per seat.");

    // The summary asked Claude the server's question, with a JSON schema.
    const ask = t.summaries()[0]!;
    expect(systemText(ask)).toContain("You write meeting notes for Josh");
    expect(bodyOf(ask).system).toContain("never add facts");
    const format = (bodyOf(ask).output_config!.format as { type: string; schema: Record<string, unknown> });
    expect(format.type).toBe("json_schema");
    expect(format.schema.$schema).toBeUndefined();
    expect(Object.keys(format.schema.properties as object)).toEqual(["title", "summary", "decisions", "action_items", "people", "topics"]);
    expect(userText(ask)).toContain("- 14:05:00 **Them:** What does it cost per seat?");
    t.engine.stop();
  });

  it("never replaces a note with the same name: the second gets ' 2'", async () => {
    const c = clock();
    const t = make({ ...SETTINGS, vault: { ...GITHUB, recallFolders: [] } }, { repo: { files: {} }, speech: ["What does it cost per seat?", "It costs forty."], claude: () => sse(["- Forty."]) }, c.now);
    await talk(t);
    t.engine.onMessage({ type: "end_meeting" });
    await vi.waitFor(() => expect(t.repo!.puts).toHaveLength(1));
    t.engine.onMessage({ type: "ask", text: "And the next question?" });
    await vi.waitFor(() => expect(t.of("answer_done")).toHaveLength(2));
    t.engine.onMessage({ type: "end_meeting" });
    // The typed question is not a recorded line: nothing to save the second time.
    await vi.waitFor(() => expect(t.of("status").map((m) => m.text)).toContain("Nothing to save yet."));
    speak(t.engine, "other");
    await vi.waitFor(() => expect(t.of("utterance").length).toBeGreaterThan(3));
    t.engine.onMessage({ type: "end_meeting" });
    await vi.waitFor(() => expect(t.repo!.puts).toHaveLength(2));
    expect(t.repo!.puts.map((p) => p.path)).toEqual(["Meetings/2026-11-25 14-05 Pricing call with Sarah.md", "Meetings/2026-11-25 14-05 Pricing call with Sarah 2.md"]);
    t.engine.stop();
  });

  it("puts past meetings into the next prompt, and not the ones the wearer blocked", async () => {
    const own = PRICING.replace("recall: false", "");
    const optOut = PRICING.replace("tags: [meeting]", "tags: [meeting]\nrecall: false").replace("Sarah wants a yearly price", "OPTEDOUT");
    const t = make(withVault, { repo: { files: { "Meetings/2026-11-20 10-00 Pricing call.md": own, "Meetings/2026-11-21 10-00 Secret call.md": optOut, "Meetings/2026-11-22 10-00 Other.md": "# Not ours\nsome text" } }, claude: () => sse(["- x"]) });
    await vi.waitFor(() => expect(t.github().some((c) => c.url.includes("/contents/"))).toBe(true));
    await settle();
    t.engine.onMessage({ type: "ask", text: "What was decided last time?" });
    await vi.waitFor(() => expect(t.of("answer_done")).toHaveLength(1));
    const system = systemText(t.questions()[0]!);
    expect(system).toContain("### 2026-11-20 10-00 Pricing call\n");
    expect(system).toContain("Keep the yearly price");
    expect(system).not.toContain("OPTEDOUT");
    expect(system).not.toContain("Not ours");
    // A transcript never goes into the prompt: the digest stops before it.
    expect(system).not.toContain("**Them:** hello");
    t.engine.stop();
  });

  it("keeps the conversation when the repository refuses the note, and saves it at the next try", async () => {
    const t = make({ ...SETTINGS, vault: { ...GITHUB, recallFolders: [] } }, { repo: { files: {}, conflicts: 2 }, speech: ["What does it cost per seat?", "It costs forty."], claude: () => sse(["- Forty."]) });
    await talk(t);
    t.engine.onMessage({ type: "end_meeting" });
    await vi.waitFor(() => expect(t.of("error")).toHaveLength(1));
    expect(t.of("error")[0]!.message).toBe(VAULT_ERROR);
    expect(t.repo!.puts).toHaveLength(0);
    t.engine.onMessage({ type: "end_meeting" });
    await vi.waitFor(() => expect(t.repo!.puts).toHaveLength(1));
    expect(t.repo!.puts[0]!.text).toContain("**Me:** It costs forty.");
    expect(t.repo!.puts[0]!.text).toContain("**Them:** What does it cost per seat?");
    t.engine.stop();
  });

  it("saves the transcript alone when the summary fails", async () => {
    const c = clock();
    const t = make({ ...SETTINGS, vault: { ...GITHUB, recallFolders: [] } }, { repo: { files: {} }, speech: ["What does it cost per seat?", "It costs forty."], claude: () => sse(["- Forty."]), summary: () => claudeError(500, "api_error") }, c.now);
    await talk(t);
    t.engine.onMessage({ type: "end_meeting" });
    await vi.waitFor(() => expect(t.of("status").map((m) => m.text)).toContain("Saved: Conversation"));
    expect(t.repo!.puts[0]!.path).toMatch(/^Meetings\/2026-11-25 14-05 Conversation\.md$/);
    expect(t.repo!.puts[0]!.text).toContain("_No summary: the summary request failed. The transcript is complete._");
    t.engine.stop();
  });

  it("says there is nothing to save when no line was recorded", async () => {
    const t = make({ ...SETTINGS, vault: { ...GITHUB, recallFolders: [] } }, { repo: { files: {} } });
    t.engine.onMessage({ type: "end_meeting" });
    await vi.waitFor(() => expect(t.of("status").map((m) => m.text)).toContain("Nothing to save yet."));
    expect(t.repo!.puts).toHaveLength(0);
    t.engine.stop();
  });

  it("ends a conversation after ten quiet minutes", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const c = clock();
    const t = make({ ...SETTINGS, vault: { ...GITHUB, recallFolders: [] } }, { repo: { files: {} }, speech: ["Thanks, bye"] }, c.now);
    speak(t.engine, "other");
    await vi.waitFor(() => expect(t.of("utterance")).toHaveLength(1));
    c.advance(11 * 60_000);
    vi.advanceTimersByTime(30_000);
    await vi.waitFor(() => expect(t.repo!.puts).toHaveLength(1));
    t.engine.stop();
  });

  it("saves the conversation when the engine stops", async () => {
    const t = make({ ...SETTINGS, vault: { ...GITHUB, recallFolders: [] } }, { repo: { files: {} }, speech: ["Thanks, bye"] });
    speak(t.engine, "other");
    await vi.waitFor(() => expect(t.of("utterance")).toHaveLength(1));
    t.engine.stop();
    await vi.waitFor(() => expect(t.repo!.puts).toHaveLength(1));
    // A stopped engine takes no more messages.
    t.engine.onMessage({ type: "ask", text: "Still there?" });
    await settle();
    expect(t.of("utterance")).toHaveLength(1);
  });
});
