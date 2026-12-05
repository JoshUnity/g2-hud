import type { Vault as ObsidianVault } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HEAD_BYTES, MailboxError, deriveKeys, mailbox, newCode, normalizeCode, type Mailbox, type MailboxHttp, type MailboxNote } from "../src/core/mailbox";
import { parseNote } from "../server/vaultparse";
import { deliverInbox } from "../obsidian-plugin/src/inbox";
import { checkNotePath, cutHead, effectiveFolders, noteTitle } from "../obsidian-plugin/src/paths";
import { Debouncer, RelayError, Syncer, describe as describeError, emptyStatus, loadData, relayOrigin, requestHttp, type PluginData, type RequestUrl } from "../obsidian-plugin/src/sync";
import { biggestFolders, headOf, planIndex, sharedFiles, versionOf } from "../obsidian-plugin/src/vaultindex";
import { Vault, notices } from "./obsidian-fake";
import { ORIGIN, fakeRelay } from "./obsidiankit";

vi.mock("obsidian", () => import("./obsidian-fake"));

const asVault = (v: Vault): ObsidianVault => v as unknown as ObsidianVault;
const quiet = { warn: vi.fn() };

async function vaultWith(files: Record<string, string>): Promise<Vault> {
  const vault = new Vault("Work");
  for (const [path, text] of Object.entries(files)) await vault.put(path, text);
  return vault;
}

// ---- Paths ---------------------------------------------------------------------------------

describe("paths", () => {
  it("adds the meetings folder when no shared folder holds it, and drops nested folders", () => {
    expect(effectiveFolders(["People", "Projects"], "Meetings")).toEqual(["Meetings", "People", "Projects"]);
    expect(effectiveFolders(["People", "Work"], "Work/Meetings")).toEqual(["People", "Work"]);
    expect(effectiveFolders(["People", "people/Team"], "Meetings")).toEqual(["Meetings", "People"]);
    expect(effectiveFolders(["", "People"], "Meetings")).toEqual([""]);
    expect(effectiveFolders(["/People/"], "Meetings")).toEqual(["Meetings", "People"]);
  });

  it("allows only vault-relative Markdown paths inside the allowed folders", () => {
    const allowed = ["Meetings", "People"];
    expect(checkNotePath("Meetings/2026-12-04 10-30 Budget.md", allowed)).toBe("Meetings/2026-12-04 10-30 Budget.md");
    expect(checkNotePath("meetings/Sub/Note.md", allowed)).toBe("meetings/Sub/Note.md");
    expect(checkNotePath("People/Ann.md", allowed)).toBe("People/Ann.md");
    for (const bad of [
      "Projects/Plan.md",
      "Meetings/../Secrets/x.md",
      "../x.md",
      "/Meetings/x.md",
      "Meetings//x.md",
      "Meetings/./x.md",
      "Meetings/.hidden/x.md",
      "Meetings/x.txt",
      "Meetings/x.md.js",
      "Meetings/.md",
      "Meetings\\x.md",
      "Meetings/a:b.md",
      "Meetings/a\u0000.md",
      ".obsidian/plugins/x.md",
      "",
    ]) {
      expect(checkNotePath(bad, allowed), bad).toBeNull();
    }
    expect(checkNotePath("Anything/x.md", [""])).toBe("Anything/x.md");
    expect(checkNotePath(".obsidian/x.md", [""])).toBeNull();
  });

  it("cuts a head at a character boundary", () => {
    expect(cutHead("abc", 10)).toBe("abc");
    const text = "a".repeat(9) + "é" + "z";
    // "é" is 2 bytes at bytes 9-10: a cut at 10 drops it.
    expect(cutHead(text, 10)).toBe("a".repeat(9));
    expect(cutHead(text, 11)).toBe("a".repeat(9) + "é");
    const emoji = "😀".repeat(30_000);
    const head = cutHead(emoji, HEAD_BYTES);
    expect(new TextEncoder().encode(head).length).toBeLessThanOrEqual(HEAD_BYTES);
    expect(head).toBe("😀".repeat(HEAD_BYTES / 4));
  });

  it("takes the meeting title from a note name", () => {
    expect(noteTitle("Meetings/2026-12-04 10-30 Budget review.md")).toBe("Budget review");
    expect(noteTitle("Meetings/2026-12-04 Café.md")).toBe("Café");
    expect(noteTitle("Notes/Plain.md")).toBe("Plain");
  });
});

// ---- Index ---------------------------------------------------------------------------------

describe("index building", () => {
  it("lists the Markdown files of the shared folders, without hidden folders, drawings or sync conflicts", async () => {
    const vault = await vaultWith({
      "People/Ann.md": "Ann",
      "people/Bob.md": "Bob",
      "People/.drafts/Ann.md": "draft",
      "People/photo.png": "png",
      "People/Plan.excalidraw.md": "drawing",
      "People/Ann.sync-conflict-20261204.md": "conflict",
      "Projects/Plan.md": "plan",
      "Private/Diary.md": "diary",
      ".obsidian/snippets/x.md": "config",
      ".trash/Old.md": "old",
      "Top.md": "top",
    });
    expect(sharedFiles(asVault(vault), ["People", "Projects"]).map((f) => f.path)).toEqual(["People/Ann.md", "Projects/Plan.md", "people/Bob.md"]);
    expect(sharedFiles(asVault(vault), [""]).map((f) => f.path)).toEqual(["People/Ann.md", "Private/Diary.md", "Projects/Plan.md", "Top.md", "people/Bob.md"]);
  });

  it("uses mtime and size as the version", async () => {
    const vault = await vaultWith({ "People/Ann.md": "Ann ✓" });
    const file = vault.getFileByPath("People/Ann.md")!;
    expect(versionOf(file as never)).toBe(`${file.stat.mtime}-7`);
  });

  it("sends only the frontmatter of a recall: false note, and Answers parses it the same way", () => {
    const text = "---\ntags: [person]\naliases: [Annie]\nrecall: false\n---\n# Ann\nPrivate things about Ann.\n";
    const head = headOf(text);
    expect(head).toBe("---\ntags: [person]\naliases: [Annie]\nrecall: false\n---");
    const config = { people: ["People"], meetings: "Meetings" };
    expect(parseNote("People/Ann Lee.md", head, 0, config)).toEqual(parseNote("People/Ann Lee.md", text, 0, config));
    // An unclosed block: up to the first blank line, as the parser reads it.
    expect(headOf("---\nrecall: false\n\nSecret body")).toBe("---\nrecall: false");
    // A normal note keeps its text.
    expect(headOf("---\nrecall: true\n---\nBody")).toBe("---\nrecall: true\n---\nBody");
  });

  it("changes the plan hash only when a shared file, the folders or the scope change", async () => {
    const vault = await vaultWith({ "People/Ann.md": "Ann", "Private/Diary.md": "diary" });
    const a = await planIndex(asVault(vault), ["People"], "scope");
    expect((await planIndex(asVault(vault), ["People"], "scope")).sig).toBe(a.sig);
    await vault.put("Private/Diary.md", "more diary");
    expect((await planIndex(asVault(vault), ["People"], "scope")).sig).toBe(a.sig);
    expect((await planIndex(asVault(vault), ["People", "Private"], "scope")).sig).not.toBe(a.sig);
    expect((await planIndex(asVault(vault), ["People"], "other")).sig).not.toBe(a.sig);
    await vault.put("People/Ann.md", "Ann, changed");
    expect((await planIndex(asVault(vault), ["People"], "scope")).sig).not.toBe(a.sig);
  });

  it("names the biggest folders", () => {
    const items = [
      { path: "People/A.md", size: 3 * 1024 * 1024 },
      { path: "Projects/B.md", size: 12 * 1024 * 1024 },
      { path: "Daily/C.md", size: 1024 * 1024 },
      { path: "Top.md", size: 10 },
    ];
    expect(biggestFolders(items)).toBe("Biggest folders: Projects (12 MB), People (3.0 MB), Daily (1.0 MB).");
    expect(biggestFolders([{ path: "Work/A/x.md", size: 5 }, { path: "Work/B/y.md", size: 9 }], "notes")).toBe("Biggest folders: Work/B (9 notes), Work/A (5 notes).");
  });
});

// ---- Debounce ------------------------------------------------------------------------------

describe("debounce", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs once, 30 s after the last change", () => {
    const fn = vi.fn();
    const d = new Debouncer(30_000, fn);
    d.trigger();
    vi.advanceTimersByTime(20_000);
    d.trigger();
    vi.advanceTimersByTime(29_000);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(fn).toHaveBeenCalledTimes(1);
    d.trigger();
    d.cancel();
    vi.advanceTimersByTime(60_000);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

// ---- Inbox ---------------------------------------------------------------------------------

/** A mailbox with only an inbox, failing where a test says. */
function fakeBox(notes: MailboxNote[]) {
  const inbox = new Map(notes.map((n, i) => [`n${i}`, n]));
  const state = { failDelete: false, deleted: [] as string[] };
  const box: Mailbox = {
    putIndex: async () => undefined,
    getIndex: async () => null,
    postNote: async () => "x",
    listInbox: async () => [...inbox.keys()].map((id, i) => ({ id, size: 1, at: i })),
    getNote: async (id) => inbox.get(id) ?? null,
    async deleteNote(id) {
      if (state.failDelete) throw new MailboxError("The mailbox had an error (HTTP 500).", 500);
      inbox.delete(id);
      state.deleted.push(id);
    },
    deleteRoom: async () => undefined,
  };
  return { box, inbox, state };
}
const note = (path: string, text: string): MailboxNote => ({ v: 1, at: 1, path, text });

describe("inbox", () => {
  it("writes a new note, making its folders, then deletes it from the inbox", async () => {
    const vault = await vaultWith({ "People/Ann.md": "Ann" });
    const { box, inbox } = fakeBox([note("Meetings/2026/2026-12-04 10-30 Budget.md", "# Budget\n")]);
    const result = await deliverInbox(box, asVault(vault), ["Meetings", "People"], { log: quiet });
    expect(vault.text("Meetings/2026/2026-12-04 10-30 Budget.md")).toBe("# Budget\n");
    expect(result.saved).toEqual([{ path: "Meetings/2026/2026-12-04 10-30 Budget.md", title: "Budget" }]);
    expect(inbox.size).toBe(0);
  });

  it("never replaces a file: a clash gets \" 2\", then \" 3\"", async () => {
    const vault = await vaultWith({ "Meetings/2026-12-04 Sync.md": "old", "Meetings/2026-12-04 Sync 2.md": "older" });
    const { box } = fakeBox([note("Meetings/2026-12-04 Sync.md", "new")]);
    const result = await deliverInbox(box, asVault(vault), ["Meetings"], { log: quiet });
    expect(vault.text("Meetings/2026-12-04 Sync.md")).toBe("old");
    expect(vault.text("Meetings/2026-12-04 Sync 2.md")).toBe("older");
    expect(vault.text("Meetings/2026-12-04 Sync 3.md")).toBe("new");
    expect(result.saved[0]!.path).toBe("Meetings/2026-12-04 Sync 3.md");
  });

  it("uses an existing folder whatever its case", async () => {
    const vault = await vaultWith({ "Meetings/a.md": "a" });
    const { box } = fakeBox([note("meetings/b.md", "b")]);
    await deliverInbox(box, asVault(vault), ["Meetings"], { log: quiet });
    expect(vault.text("Meetings/b.md")).toBe("b");
    expect(vault.getFolderByPath("meetings")).toBeNull();
  });

  it("refuses a path outside the allowed folders, logs it and removes it from the inbox", async () => {
    const vault = await vaultWith({});
    const warn = vi.fn();
    const { box, inbox } = fakeBox([note("../escape.md", "x"), note("Private/x.md", "x"), note(".obsidian/plugins/evil.md", "x")]);
    const result = await deliverInbox(box, asVault(vault), ["Meetings"], { log: { warn } });
    expect(result.refused).toEqual(["../escape.md", "Private/x.md", ".obsidian/plugins/evil.md"]);
    expect(inbox.size).toBe(0);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(vault.getMarkdownFiles()).toEqual([]);
  });

  it("keeps a note in the inbox when the write fails, and saves it on the next run", async () => {
    const vault = await vaultWith({});
    vault.failCreate.add("Meetings/x.md");
    const { box, inbox, state } = fakeBox([note("Meetings/x.md", "x"), note("Meetings/y.md", "y")]);
    const first = await deliverInbox(box, asVault(vault), ["Meetings"], { log: quiet });
    expect(first.kept).toHaveLength(1);
    expect(first.kept[0]!.reason).toContain("Disk full");
    expect(state.deleted).toEqual(["n1"]);
    expect([...inbox.keys()]).toEqual(["n0"]);
    vault.failCreate.clear();
    const second = await deliverInbox(box, asVault(vault), ["Meetings"], { log: quiet });
    expect(second.saved.map((s) => s.path)).toEqual(["Meetings/x.md"]);
    expect(inbox.size).toBe(0);
  });

  it("does not write twice when the delete failed after a write", async () => {
    const vault = await vaultWith({});
    const { box, inbox, state } = fakeBox([note("Meetings/x.md", "x")]);
    state.failDelete = true;
    const first = await deliverInbox(box, asVault(vault), ["Meetings"], { log: quiet });
    expect(first.saved).toHaveLength(1);
    expect(first.kept).toHaveLength(1);
    expect(inbox.size).toBe(1);
    state.failDelete = false;
    const second = await deliverInbox(box, asVault(vault), ["Meetings"], { log: quiet });
    expect(second.saved).toEqual([]);
    expect(inbox.size).toBe(0);
    expect(vault.getMarkdownFiles().map((f) => f.path)).toEqual(["Meetings/x.md"]);
  });
});

// ---- Codes, relay calls, the sync engine -------------------------------------------------------

describe("pairing code", () => {
  it("is made on first load and kept after", () => {
    const first = loadData(null);
    expect(normalizeCode(first.code)).toBe(first.code);
    expect(first.folders).toBeNull();
    expect(first.meetingsFolder).toBe("Meetings");
    expect(loadData(JSON.parse(JSON.stringify(first))).code).toBe(first.code);
    expect(loadData({ code: "", status: { notes: 3 } }).code).toHaveLength(20);
    expect(loadData({ status: { notes: 3 } }).status).toEqual({ ...emptyStatus(), notes: 3 });
  });
});

describe("relay calls", () => {
  it("accepts https, or http on this device only", () => {
    expect(relayOrigin("https://relay.example.com/some/path")).toBe("https://relay.example.com");
    expect(relayOrigin("http://127.0.0.1:8790")).toBe("http://127.0.0.1:8790");
    expect(() => relayOrigin("http://relay.example.com")).toThrow(RelayError);
    expect(() => relayOrigin("")).toThrow("No relay address");
    expect(() => relayOrigin("relay")).toThrow(RelayError);
  });

  it("sends bodies as ArrayBuffer without throwing on HTTP errors, and words a lost connection", async () => {
    const seen: Parameters<RequestUrl>[0][] = [];
    const http = requestHttp(async (r) => {
      seen.push(r);
      return { status: 404, arrayBuffer: new ArrayBuffer(0) };
    });
    const res = await http({ method: "PUT", url: "https://r.test/x", headers: { Authorization: "Bearer a", "Content-Type": "application/octet-stream" }, body: new Uint8Array([1, 2, 3]).subarray(1) });
    expect(res.status).toBe(404);
    expect(seen[0]!.throw).toBe(false);
    expect(seen[0]!.contentType).toBe("application/octet-stream");
    expect([...new Uint8Array(seen[0]!.body!)]).toEqual([2, 3]);
    const down = requestHttp(async () => {
      throw new Error("net::ERR_INTERNET_DISCONNECTED");
    });
    await expect(down({ method: "GET", url: "https://r.test/x", headers: {} })).rejects.toThrow("No connection to the relay.");
    const slow = requestHttp(() => new Promise(() => undefined), 10);
    await expect(slow({ method: "GET", url: "https://r.test/x", headers: {} })).rejects.toThrow("did not answer in time");
  });

  it("words relay refusals", () => {
    expect(describeError(new MailboxError("x", 403))).toContain("another vault");
    expect(describeError(new MailboxError("x", 429))).toContain("Trying again soon");
  });
});

/** A plugin's sync engine over a vault and a relay, with the status kept in `data`. */
function engine(vault: Vault, http: MailboxHttp, data: PluginData = loadData({ folders: ["People"] })) {
  const saved: string[] = [];
  const syncer = new Syncer({
    vault: asVault(vault),
    data,
    save: async () => void saved.push(JSON.stringify(data)),
    http,
    defaultRelay: ORIGIN,
    now: () => Date.now(),
    notice: (m) => void notices.push(m),
    changed: () => undefined,
    log: quiet,
  });
  /** The plugin data as last saved to disk. */
  const lastSaved = (): unknown => JSON.parse(saved[saved.length - 1]!);
  return { syncer, data, saved, lastSaved };
}

describe("sync engine", () => {
  it("uploads on change only, and again when forced", async () => {
    const relay = fakeRelay();
    const vault = await vaultWith({ "People/Ann.md": "Ann", "Private/Diary.md": "secret" });
    const { syncer, data } = engine(vault, relay.http);
    const puts = () => relay.calls.filter((c) => c.method === "PUT").length;

    await syncer.upload();
    expect(puts()).toBe(1);
    expect(data.status).toMatchObject({ notes: 1, uploadError: null });
    expect(data.status.bytes).toBeGreaterThan(0);
    const callsBefore = relay.calls.length;
    await syncer.upload();
    expect(puts()).toBe(1);
    // An unchanged index costs no relay call at all (the relay's request quota is shared by every user).
    expect(relay.calls.length).toBe(callsBefore);
    expect(data.status.checkAt).not.toBeNull();

    await vault.put("Private/Diary.md", "more secret");
    await syncer.upload();
    expect(puts()).toBe(1);

    await vault.put("People/Bob.md", "Bob");
    await syncer.upload();
    expect(puts()).toBe(2);

    await syncer.upload(true);
    expect(puts()).toBe(3);

    // The phone sees the shared notes and the meetings folder, never the private one.
    const phone = mailbox(ORIGIN, await deriveKeys(data.code), relay.http);
    const index = (await phone.getIndex())!;
    expect(index.vault).toBe("Work");
    expect(index.folders).toEqual(["Meetings", "People"]);
    expect(index.notes.map((n) => n.path)).toEqual(["People/Ann.md", "People/Bob.md"]);
  });

  it("puts a plain error in the status and clears it once it works", async () => {
    const relay = fakeRelay();
    const vault = await vaultWith({ "People/Ann.md": "Ann" });
    const { syncer, data } = engine(vault, relay.http);
    relay.state.down = true;
    await syncer.upload();
    expect(data.status.uploadError).toBe("No connection to the relay.");
    relay.state.down = false;
    await syncer.upload();
    expect(data.status.uploadError).toBeNull();
  });

  it("names the biggest folders when the relay finds the index too big", async () => {
    const vault = await vaultWith({ "People/Ann.md": "a".repeat(5000), "Projects/Plan.md": "b".repeat(9000) });
    const http: MailboxHttp = async () => ({ status: 413, body: new Uint8Array() });
    const { syncer, data } = engine(vault, http, loadData({ folders: ["People", "Projects"] }));
    await syncer.upload();
    expect(data.status.uploadError).toMatch(/^The shared folders are too big to send .*Biggest folders: Projects \(0\.0 MB\), People \(0\.0 MB\)\. Share fewer folders\.$/);
  });

  it("delivers the inbox with a notice per note", async () => {
    const relay = fakeRelay();
    const vault = await vaultWith({ "People/Ann.md": "Ann" });
    const { syncer, data } = engine(vault, relay.http);
    const phone = mailbox(ORIGIN, await deriveKeys(data.code), relay.http);
    await phone.postNote(note("Meetings/2026-12-04 10-30 Budget review.md", "# Budget review\n"));
    notices.length = 0;
    await syncer.inbox();
    expect(vault.text("Meetings/2026-12-04 10-30 Budget review.md")).toBe("# Budget review\n");
    expect(notices).toEqual(["Answers saved a meeting: Budget review"]);
    expect(data.status).toMatchObject({ delivered: 1, inboxError: null });
    expect(await phone.listInbox()).toEqual([]);
  });

  it("looks at the inbox on focus at most once a minute", async () => {
    const relay = fakeRelay();
    const vault = await vaultWith({});
    let now = 1_000_000;
    const data = loadData({ folders: ["People"] });
    const syncer = new Syncer({ vault: asVault(vault), data, save: async () => undefined, http: relay.http, defaultRelay: ORIGIN, now: () => now, notice: () => undefined, changed: () => undefined, log: quiet });
    const lists = () => relay.calls.filter((c) => c.method === "GET" && c.path.endsWith("/inbox")).length;
    await syncer.inbox();
    await syncer.inboxIfDue();
    expect(lists()).toBe(1);
    now += 61_000;
    await syncer.inboxIfDue();
    expect(lists()).toBe(2);
  });

  it("makes a new code: the old room is deleted and the new one gets the index", async () => {
    const relay = fakeRelay();
    const vault = await vaultWith({ "People/Ann.md": "Ann" });
    const { syncer, data } = engine(vault, relay.http);
    await syncer.upload();
    const oldCode = data.code;
    const oldRoom = (await deriveKeys(oldCode)).room;
    await mailbox(ORIGIN, await deriveKeys(oldCode), relay.http).postNote(note("Meetings/Late.md", "late"));
    const next = newCode();
    await syncer.replaceCode(next);
    expect(data.code).toBe(next);
    // The old room, index and inbox, is gone from the relay.
    expect(relay.rooms.has(oldRoom)).toBe(false);
    expect(relay.calls).toContainEqual({ method: "DELETE", path: `/v1/rooms/${oldRoom}` });
    const newPhone = mailbox(ORIGIN, await deriveKeys(next), relay.http);
    expect((await newPhone.getIndex())!.notes.map((n) => n.path)).toEqual(["Meetings/Late.md", "People/Ann.md"]);
    expect(data.status.uploadAt).not.toBeNull();
    // The note sent to the old code was saved before the switch.
    expect(vault.text("Meetings/Late.md")).toBe("late");
    const oldPhone = mailbox(ORIGIN, await deriveKeys(oldCode), relay.http);
    expect(await oldPhone.getIndex()).toBeNull();
    expect(await oldPhone.listInbox()).toEqual([]);
  });

  it("makes a new code: a delete that works leaves nothing pending", async () => {
    const relay = fakeRelay();
    const vault = await vaultWith({ "People/Ann.md": "Ann" });
    const { syncer, data, lastSaved } = engine(vault, relay.http);
    await syncer.upload();
    await syncer.replaceCode(newCode());
    expect(data.pendingClears).toEqual([]);
    expect(data.status.clearError).toBeNull();
    expect(loadData(lastSaved()).pendingClears).toEqual([]);
  });

  it("makes a new code: a failed delete stays pending, is saved, and is retried and cleared on the next sync", async () => {
    const relay = fakeRelay();
    const vault = await vaultWith({ "People/Ann.md": "Ann" });
    const { syncer, data, lastSaved } = engine(vault, relay.http);
    await syncer.upload();
    const first = data.code;
    const firstRoom = (await deriveKeys(first)).room;
    relay.state.failRoomDelete = true;
    await syncer.replaceCode(newCode());
    expect(data.pendingClears).toEqual([{ code: first, relayUrl: ORIGIN }]);
    expect(data.status.clearError).toContain("not cleared yet");
    expect(relay.rooms.has(firstRoom)).toBe(true);
    // Saved to disk, so a restart still knows.
    expect(loadData(lastSaved()).pendingClears).toEqual([{ code: first, relayUrl: ORIGIN }]);

    // A second new code while the relay still fails does not forget the first old code.
    const second = data.code;
    const secondRoom = (await deriveKeys(second)).room;
    await syncer.replaceCode(newCode());
    expect(data.pendingClears.map((c) => c.code)).toEqual([first, second]);

    // A meeting note sent to an old code meanwhile is saved before its room goes.
    await mailbox(ORIGIN, await deriveKeys(first), relay.http).postNote(note("Meetings/Late.md", "late"));
    relay.state.failRoomDelete = false;
    await syncer.syncNow();
    expect(data.pendingClears).toEqual([]);
    expect(data.status.clearError).toBeNull();
    expect(relay.rooms.has(firstRoom)).toBe(false);
    expect(relay.rooms.has(secondRoom)).toBe(false);
    expect(vault.text("Meetings/Late.md")).toBe("late");
    expect(loadData(lastSaved()).pendingClears).toEqual([]);
  });

  it("makes a new code: a note the old code cannot open does not keep the old room pending", async () => {
    const relay = fakeRelay();
    const vault = await vaultWith({ "People/Ann.md": "Ann" });
    const { syncer, data } = engine(vault, relay.http);
    await syncer.upload();
    const oldRoom = (await deriveKeys(data.code)).room;
    await mailbox(ORIGIN, await deriveKeys(data.code), relay.http).postNote(note("Meetings/Late.md", "late"));
    // A blob of a future mailbox version: it never opens with this plugin.
    relay.rooms.get(oldRoom)!.inbox.push({ id: "future", body: new Uint8Array(64).fill(9), at: 0 });
    await syncer.replaceCode(newCode());
    expect(vault.text("Meetings/Late.md")).toBe("late");
    expect(relay.rooms.has(oldRoom)).toBe(false);
    expect(data.pendingClears).toEqual([]);
    expect(data.status.clearError).toBeNull();
  });

  it("makes a new code: an old room another code holds counts as cleared", async () => {
    const relay = fakeRelay();
    const vault = await vaultWith({ "People/Ann.md": "Ann" });
    const { syncer, data } = engine(vault, relay.http);
    await syncer.upload();
    const oldRoom = (await deriveKeys(data.code)).room;
    relay.rooms.get(oldRoom)!.auth = "someone-else";
    await syncer.replaceCode(newCode());
    expect(relay.rooms.has(oldRoom)).toBe(true);
    expect(data.pendingClears).toEqual([]);
    expect(data.status.clearError).toBeNull();
  });
});
