import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MailboxError, formatCode, newCode } from "../src/core/mailbox";
import { MeetingRecorder } from "../src/store/answermeetings";
import { memoryKeyValue } from "../src/store/mapstore";
import { FRESH_MS, NO_INDEX_MESSAGE, WRONG_CODE_MESSAGE, describeAge, describeMailboxError, isLastingMailbox, mailboxStore } from "../src/store/mailboxstore";
import { SCHEMAS, isReady, memoryStorage, missing, readSettings } from "../src/store/settings";
import { ANSWERS_SETUP, PLUGIN_PAGE } from "../src/store/setup/answers";
import { testVault } from "../src/store/setup/answerstests";
import { applySection, guideFor, isVisible, sectionValues, validate } from "../src/store/setup/model";
import { RemoteVault, memoryNoteCache, recallConfigFor } from "../src/store/vaultscan";
import { describeVaultError, vaultStoreFor } from "../src/store/vaultstore";
import { SETTINGS } from "./answerskit";
import { ORIGIN, fakeRelay, foreignIndex, plugin } from "./obsidiankit";

const NOTES = {
  "People/Sarah Chen.md": "---\ntags: [person]\n---\nSarah Chen leads partnerships at Acme.\n",
  "People/readme.txt": "not a note",
  "Projects/Alpha/plan.md": "plan",
  "Meetings/2026-11-20 10-00 Pricing.md": "meeting",
  "Inbox.md": "inbox",
};

const clock = (start = Date.UTC(2026, 11, 4, 12, 0)) => {
  let t = start;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
};

async function setup(notes: Record<string, string> | null = NOTES, over: { at?: number } = {}) {
  const relay = fakeRelay();
  const p = await plugin(relay.http);
  if (notes) await p.share(notes, { at: over.at ?? Date.UTC(2026, 11, 4, 11, 57) });
  const c = clock();
  const cache = memoryKeyValue();
  const make = () => mailboxStore(p.code, { origin: ORIGIN, http: relay.http, cache, now: c.now });
  relay.calls.length = 0;
  return { relay, p, c, cache, make, store: make() };
}

const gets = (relay: ReturnType<typeof fakeRelay>) => relay.calls.filter((x) => x.method === "GET" && x.path.endsWith("/index")).length;

describe("Obsidian settings", () => {
  const vault = (v: object) => SCHEMAS.answers.parse({ ...SETTINGS, vault: v }).vault;

  it("stores the pairing code in its canonical form, however it was typed", () => {
    const code = newCode();
    const typed = ` ${formatCode(code).toLowerCase().replace(/-/g, " - ")} `;
    expect(vault({ kind: "obsidian", code: typed })).toEqual({ kind: "obsidian", code, meetingsFolder: "Meetings", recallFolders: [] });
    expect(vault({ kind: "obsidian", code, meetingsFolder: " Notes/Meetings ", recallFolders: "People, Projects" })).toMatchObject({ meetingsFolder: "Notes/Meetings", recallFolders: ["People", "Projects"] });
  });

  it("refuses a code that is not one", () => {
    expect(() => vault({ kind: "obsidian", code: "short" })).toThrow(/not a pairing code/);
    expect(() => vault({ kind: "obsidian", code: "UUUUU-UUUUU-UUUUU-UUUUU" })).toThrow();
    expect(() => vault({ kind: "obsidian" })).toThrow();
  });

  it("still reads the settings saved before Obsidian existed", async () => {
    const github = { kind: "github", token: "ghp-x", repo: "me/notes", branch: "main", meetingsFolder: "Meetings", recallFolders: ["People"] };
    for (const saved of [{ kind: "none" }, github]) {
      const storage = memoryStorage({ "g2hud.settings.answers": JSON.stringify({ ...SETTINGS, vault: saved }) });
      expect(await readSettings(storage, "answers")).toEqual({ settings: { ...SETTINGS, vault: saved }, problem: null });
    }
  });

  it("is ready with a code, and names the code when it is missing", () => {
    const code = newCode();
    expect(isReady("answers", { ...SETTINGS, vault: { kind: "obsidian", code, meetingsFolder: "Meetings", recallFolders: [] } })).toBe(true);
    expect(missing("answers", { ...SETTINGS, vault: { kind: "obsidian", code: " ", meetingsFolder: "Meetings", recallFolders: [] } })).toEqual(["Obsidian pairing code"]);
  });

  it("recalls from every shared folder unless folders are named", () => {
    const code = newCode();
    expect(recallConfigFor({ ...SETTINGS, vault: { kind: "obsidian", code, meetingsFolder: "Meetings", recallFolders: [] } })).toMatchObject({ folders: [""], meetings: "Meetings", self: ["josh"] });
    expect(recallConfigFor({ ...SETTINGS, vault: { kind: "obsidian", code, meetingsFolder: "M", recallFolders: ["People"] } })).toMatchObject({ folders: ["People"], meetings: "M" });
    // Recall needs the wearer's name, as with GitHub.
    expect(recallConfigFor({ ...SETTINGS, userName: undefined, vault: { kind: "obsidian", code, meetingsFolder: "Meetings", recallFolders: [] } })).toBeNull();
  });
});

describe("the Obsidian vault: list and read from the index", () => {
  it("lists the markdown notes under the folders, with the plugin's version and size", async () => {
    const t = await setup();
    expect((await t.store.list(["People", "projects"])).map((f) => f.path)).toEqual(["People/Sarah Chen.md", "Projects/Alpha/plan.md"]);
    expect((await t.store.list([""])).map((f) => f.path)).toContain("Inbox.md");
    const [sarah] = await t.store.list(["People"]);
    expect(sarah).toEqual({ path: "People/Sarah Chen.md", version: expect.stringMatching(/^v-/), size: NOTES["People/Sarah Chen.md"].length });
  });

  it("reads from the index heads with no call, and cuts without half a character", async () => {
    const t = await setup({ "a.md": "aé☕".repeat(10) });
    await t.store.list([""]);
    const before = t.relay.calls.length;
    expect(await t.store.read("a.md", 4)).toBe("aé");
    expect(await t.store.read("a.md", 65_536)).toBe("aé☕".repeat(10));
    await expect(t.store.read("gone.md", 10)).rejects.toThrow(/No note/);
    expect(t.relay.calls.length).toBe(before);
  });

  it("downloads the index once per scan, and again after a while", async () => {
    const t = await setup();
    await Promise.all([t.store.list(["People"]), t.store.list(["Meetings"])]);
    await t.store.list([""]);
    expect(gets(t.relay)).toBe(1);
    t.c.advance(FRESH_MS + 1);
    await t.store.list([""]);
    expect(gets(t.relay)).toBe(2);
  });

  it("makes the scan read nothing again while the plugin sends the same index", async () => {
    const t = await setup();
    const config = recallConfigFor({ ...SETTINGS, vault: { kind: "obsidian", code: t.p.code, meetingsFolder: "Meetings", recallFolders: [] } })!;
    const vault = new RemoteVault(config, t.store, memoryNoteCache(), { scope: "o", now: t.c.now });
    expect(await vault.refresh(true)).toBe(true);
    expect(vault.notes.map((n) => n.title)).toContain("Sarah Chen");
    t.c.advance(FRESH_MS + 1);
    expect(await vault.refresh(true)).toBe(false);
    await t.p.share({ ...NOTES, "People/Sarah Chen.md": NOTES["People/Sarah Chen.md"] + "She moved to Rotterdam.\n" }, { at: Date.UTC(2026, 11, 4, 12, 1) });
    t.c.advance(FRESH_MS + 1);
    expect(await vault.refresh(true)).toBe(true);
    expect(vault.info).toMatchObject({ fetched: 1 });
  });

  it("says how old the index is", async () => {
    const t = await setup();
    expect(t.store.indexInfo()).toBeNull();
    await t.store.list([""]);
    expect(t.store.indexInfo()).toEqual({ vault: "Work", at: Date.UTC(2026, 11, 4, 11, 57), notes: 5, folders: [""], offline: false });
    expect(describeAge(t.c.now() - t.store.indexInfo()!.at)).toBe("3 min ago");
    expect([describeAge(10_000), describeAge(2 * 3600_000), describeAge(86_400_000), describeAge(4 * 86_400_000)]).toEqual(["just now", "2 h ago", "1 day ago", "4 days ago"]);
  });

  it("uses the index kept on the phone when the relay cannot be reached", async () => {
    const t = await setup();
    await t.store.list([""]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    t.relay.state.down = true;
    // A new visit: nothing in memory, no network.
    const later = t.make();
    expect((await later.list(["People"])).map((f) => f.path)).toEqual(["People/Sarah Chen.md"]);
    expect(await later.read("People/Sarah Chen.md", 100)).toContain("Sarah Chen leads");
    expect(later.indexInfo()).toMatchObject({ offline: true, vault: "Work" });
    // Another code never sees it.
    const other = mailboxStore(newCode(), { origin: ORIGIN, http: t.relay.http, cache: t.cache, now: t.c.now });
    await expect(other.list([""])).rejects.toBeInstanceOf(TypeError);
  });

  it("does not hide a wrong code or a missing index behind the kept copy", async () => {
    const t = await setup();
    await t.store.list([""]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    t.relay.rooms.get(t.p.keys.room)!.index = undefined;
    await expect(t.make().list([""])).rejects.toMatchObject({ status: 404 });
  });
});

describe("the Obsidian vault: write", () => {
  it("sends one sealed note to the inbox with the path and text", async () => {
    const t = await setup();
    await t.store.write("Meetings/2026-12-04 12-00 Café ☕.md", "# Café ☕\n");
    expect(t.relay.calls.filter((x) => x.method === "POST")).toHaveLength(1);
    expect(await t.p.inbox()).toEqual([{ v: 1, at: t.c.now(), path: "Meetings/2026-12-04 12-00 Café ☕.md", text: "# Café ☕\n" }]);
    // The relay holds only sealed bytes.
    expect(new TextDecoder().decode(t.relay.rooms.get(t.p.keys.room)!.inbox[0]!.body)).not.toContain("Café");
  });

  it("lists and reads a sent note until the index holds it", async () => {
    const t = await setup();
    await t.store.write("Meetings/new.md", "fresh");
    expect((await t.store.list(["Meetings"])).map((f) => f.path)).toEqual(["Meetings/2026-11-20 10-00 Pricing.md", "Meetings/new.md"]);
    expect(await t.store.read("Meetings/new.md", 100)).toBe("fresh");
    await t.p.share({ ...NOTES, "Meetings/new.md": "fresh" }, { at: Date.UTC(2026, 11, 4, 12, 2) });
    t.c.advance(FRESH_MS + 1);
    expect((await t.store.list(["Meetings"])).filter((f) => f.path === "Meetings/new.md")).toHaveLength(1);
  });

  it("saves a meeting even when there is no index yet or no listing: the plugin resolves name clashes", async () => {
    const t = await setup(null);
    const recorder = new MeetingRecorder(t.store, "Meetings");
    recorder.add({ at: new Date(2026, 11, 4, 12, 0), speaker: "other", text: "Hello there" });
    const saved = await recorder.finish(async () => null);
    expect(saved).toEqual({ title: "Conversation", path: "Meetings/2026-12-04 12-00 Conversation.md" });
    const [note] = await t.p.inbox();
    expect(note!.path).toBe("Meetings/2026-12-04 12-00 Conversation.md");
    expect(note!.text).toContain("Hello there");
  });

  it("gives a second meeting of the same minute ' 2' in this visit", async () => {
    const t = await setup();
    for (let i = 0; i < 2; i++) {
      const recorder = new MeetingRecorder(t.store, "Meetings");
      recorder.add({ at: new Date(2026, 11, 4, 12, 0), speaker: "other", text: "Hi" });
      await recorder.finish(async () => null);
    }
    expect((await t.p.inbox()).map((n) => n.path)).toEqual(["Meetings/2026-12-04 12-00 Conversation.md", "Meetings/2026-12-04 12-00 Conversation 2.md"]);
  });

  it("fails the save when the note cannot be sent, so the recorder keeps it", async () => {
    const t = await setup();
    t.relay.state.down = true;
    const recorder = new MeetingRecorder(t.store, "Meetings");
    recorder.add({ at: new Date(2026, 11, 4, 12, 0), speaker: "other", text: "Hi" });
    await expect(recorder.finish(async () => null)).rejects.toThrow();
    expect(recorder.hasLines).toBe(true);
  });
});

describe("Obsidian errors in plain words", () => {
  it("maps the relay's answers", async () => {
    const t = await setup(null);
    const noIndex = await t.store.list([""]).catch((e: unknown) => e);
    expect(describeMailboxError(noIndex)).toBe(NO_INDEX_MESSAGE);
    expect(NO_INDEX_MESSAGE).toBe("No notes yet. Open Obsidian so the plugin can send them, and check the code matches the plugin.");
    expect(isLastingMailbox(noIndex)).toBe(true);

    const forbidden = new MailboxError("This pairing code belongs to another vault.", 403);
    expect(describeMailboxError(forbidden)).toBe("This code belongs to another vault. Copy the code again from the plugin.");
    expect(isLastingMailbox(forbidden)).toBe(true);

    await foreignIndex(t.relay, t.p.keys);
    const sealedElsewhere = await t.make().list([""]).catch((e: unknown) => e);
    expect(describeMailboxError(sealedElsewhere)).toBe(WRONG_CODE_MESSAGE);
    expect(isLastingMailbox(sealedElsewhere)).toBe(true);

    expect(describeMailboxError(new TypeError("Failed to fetch"))).toBe("No connection to the notes mailbox.");
    expect(describeMailboxError(new DOMException("t", "TimeoutError"))).toBe("The notes mailbox did not answer in time.");
    expect(describeMailboxError(new MailboxError("Too many requests. Waiting.", 429))).toBe("Too many notes mailbox requests. Waiting.");
    expect(describeMailboxError(new MailboxError("x", 503))).toBe("The notes mailbox had an error (HTTP 503).");
    expect(isLastingMailbox(new MailboxError("x", 503))).toBe(false);
    expect(isLastingMailbox(new TypeError("Failed to fetch"))).toBe(false);
  });

  it("speaks of the mailbox, not GitHub, for an Obsidian vault", () => {
    expect(describeVaultError(new TypeError("x"), "obsidian")).toBe("No connection to the notes mailbox.");
    expect(describeVaultError(new TypeError("x"))).toBe("No connection to GitHub.");
  });

  it("gets a 403 from the relay when another code holds the room", async () => {
    const t = await setup();
    // A store that sends the wrong bearer for this room: the relay refuses it.
    const http: typeof t.relay.http = (req) => t.relay.http({ ...req, headers: { Authorization: "Bearer someone-else" } });
    const store = mailboxStore(t.p.code, { origin: ORIGIN, http, cache: memoryKeyValue(), now: t.c.now });
    const error = await store.list([""]).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 403 });
    expect(describeVaultError(error, "obsidian")).toBe(WRONG_CODE_MESSAGE);
  });
});

describe("vaultStoreFor", () => {
  it("picks the mailbox for Obsidian, over the page's fetch and the given relay", async () => {
    const t = await setup();
    const store = vaultStoreFor({ kind: "obsidian", code: t.p.code, meetingsFolder: "Meetings", recallFolders: [] }, t.relay.fetchOver(), { origin: ORIGIN, cache: memoryKeyValue() })!;
    expect((await store.list(["People"])).map((f) => f.path)).toEqual(["People/Sarah Chen.md"]);
    expect(store.resolvesClashes).toBe(true);
  });
});

describe("the set-up sheet for Obsidian", () => {
  const section = ANSWERS_SETUP.sections.find((s) => s.id === "vault")!;
  const field = (id: string) => section.fields.find((f) => f.id === id)!;

  it("offers None, Obsidian, GitHub, in that order", () => {
    expect(field("kind").options!.map((o) => o.label)).toEqual(["None", "Obsidian", "GitHub"]);
  });

  it("shows the pairing code and the meetings folder for Obsidian, and the plugin guide", () => {
    const values: Record<string, string> = { ...sectionValues(section, {}), kind: "obsidian" };
    const shown = section.fields.filter((f) => isVisible(f, values)).map((f) => f.label);
    expect(shown).toEqual(["Where", "Pairing code", "Meetings folder"]);
    expect(field("code").masked).toBe(true);
    expect(guideFor(section, values)).toEqual({
      text: "In Obsidian, install Answers for G2 from Community plugins. Open its settings and copy the code here.",
      linkLabel: PLUGIN_PAGE.label,
      href: PLUGIN_PAGE.href,
    });
  });

  it("checks the code as typed, with dashes or spaces", () => {
    const code = newCode();
    expect(validate(section, { kind: "obsidian", code: "" })).toEqual({ code: "Fill this in." });
    expect(validate(section, { kind: "obsidian", code: formatCode(code).toLowerCase() })).toEqual({});
    expect(validate(section, { kind: "obsidian", code: code.match(/.{4}/g)!.join(" ") })).toEqual({});
    expect(validate(section, { kind: "obsidian", code: "ABCDE-FGHIJ" })).toEqual({ code: "This is not a pairing code. Copy it again from the plugin." });
  });

  it("saves the code and the folder typed for Obsidian, and nothing of GitHub", () => {
    const code = newCode();
    const values = { ...sectionValues(section, {}), kind: "obsidian", code: formatCode(code), obsidianMeetingsFolder: "Work/Meetings", token: "ghp-left-over" };
    const saved = SCHEMAS.answers.parse(applySection(section, { ...SETTINGS }, values));
    expect(saved.vault).toEqual({ kind: "obsidian", code, meetingsFolder: "Work/Meetings", recallFolders: [] });
  });

  it("keeps the GitHub meetings folder when GitHub is chosen", () => {
    const values = { ...sectionValues(section, {}), kind: "github", token: "ghp-x", repo: "me/notes", meetingsFolder: "Calls", obsidianMeetingsFolder: "Ignored" };
    expect(SCHEMAS.answers.parse(applySection(section, { ...SETTINGS }, values)).vault).toMatchObject({ kind: "github", meetingsFolder: "Calls" });
  });
});

describe("the Test button for Obsidian", () => {
  const run = async (t: Awaited<ReturnType<typeof setup>>, code: string) => testVault({ kind: "obsidian", code }, t.relay.fetchOver(), { origin: ORIGIN, now: t.c.now, cache: memoryKeyValue() });

  it("says how many notes it found, in which vault, and how old they are", async () => {
    const t = await setup();
    expect(await run(t, formatCode(t.p.code).toLowerCase())).toEqual({ ok: true, message: "Found 5 notes in Work, updated 3 min ago." });
    // Only the index was read; nothing was written.
    expect(t.relay.calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it("says to open Obsidian when the plugin has sent nothing", async () => {
    const t = await setup(null);
    expect(await run(t, t.p.code)).toEqual({ ok: false, message: NO_INDEX_MESSAGE });
  });

  it("says the code is wrong when the data does not open or the room is someone else's", async () => {
    const t = await setup(null);
    await foreignIndex(t.relay, t.p.keys);
    expect(await run(t, t.p.code)).toEqual({ ok: false, message: WRONG_CODE_MESSAGE });
    t.relay.rooms.get(t.p.keys.room)!.auth = "another";
    expect(await run(t, t.p.code)).toEqual({ ok: false, message: WRONG_CODE_MESSAGE });
  });

  it("asks for a code, and refuses one that is not a code, with no call", async () => {
    const t = await setup(null);
    expect(await run(t, " ")).toEqual({ ok: false, message: "Paste the pairing code from the plugin first." });
    expect(await run(t, "hello")).toEqual({ ok: false, message: "This is not a pairing code. Copy it again from the plugin." });
    expect(t.relay.calls).toHaveLength(0);
  });

  it("says when there is no connection", async () => {
    const t = await setup();
    t.relay.state.down = true;
    expect(await run(t, t.p.code)).toEqual({ ok: false, message: "No connection to the notes mailbox." });
  });
});

describe("the store package of Answers", () => {
  type Manifest = { permissions?: { name: string; desc?: string; whitelist?: string[] }[] };
  type Pack = {
    STORE_APPS: Record<string, { whitelist: string[]; desc: Record<string, string> }>;
    storeManifest(manifest: Manifest, app: string, prefix: string, table?: unknown, mailboxOrigin?: string): Manifest;
    checkMailboxOrigin(value: string | undefined): string;
    checkBundleOrigin(dir: string, origin: string): void;
  };
  const load = async () => (await import(new URL("../scripts/pack.mjs", import.meta.url).href)) as Pack;
  const tracked = (): Manifest => JSON.parse(readFileSync(join(import.meta.dirname, "..", "apps", "answers", "app.json"), "utf8"));

  it("adds the mailbox origin to the whitelist of Answers only", async () => {
    const pack = await load();
    const origin = "https://mailbox.example.workers.dev";
    const manifest = pack.storeManifest(tracked(), "answers", "com.example.g2hud", pack.STORE_APPS, origin);
    const network = manifest.permissions!.find((p) => p.name === "network")!;
    expect(network.whitelist).toContain(origin);
    expect(network.whitelist).toContain("https://api.anthropic.com");
    expect(network.desc).toContain("encrypted mailbox that passes notes between Answers and the Answers for G2 plugin in your Obsidian; it cannot read them");
    expect(network.desc!.length).toBeLessThanOrEqual(300);
    const sky = JSON.parse(readFileSync(join(import.meta.dirname, "..", "apps", "sky", "app.json"), "utf8"));
    expect(JSON.stringify(pack.storeManifest(sky, "sky", "com.example.g2hud", pack.STORE_APPS, origin))).not.toContain(origin);
  });

  it("refuses a missing, plain http, placeholder or path origin in plain words", async () => {
    const pack = await load();
    expect(() => pack.storeManifest(tracked(), "answers", "com.example.g2hud")).toThrow(/MAILBOX_ORIGIN is not set/);
    expect(() => pack.checkMailboxOrigin("http://127.0.0.1:8790")).toThrow(/must start with https:\/\//);
    expect(() => pack.checkMailboxOrigin("https://mailbox-origin-not-set.invalid")).toThrow(/placeholder/);
    expect(() => pack.checkMailboxOrigin("https://m.example.com/v1")).toThrow(/origin only/);
    expect(() => pack.checkMailboxOrigin("mailbox")).toThrow(/not a URL/);
    expect(pack.checkMailboxOrigin("https://m.example.com")).toBe("https://m.example.com");
  });

  it("refuses a bundle built without the same origin", async () => {
    const pack = await load();
    const dir = mkdtempSync(join(tmpdir(), "answers-"));
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "index.html"), "<script src=assets/a.js></script>");
    writeFileSync(join(dir, "assets", "a.js"), 'const o="https://mailbox-origin-not-set.invalid";');
    expect(() => pack.checkBundleOrigin(dir, "https://m.example.com")).toThrow(/not built with MAILBOX_ORIGIN=https:\/\/m\.example\.com/);
    writeFileSync(join(dir, "assets", "a.js"), 'const o="https://m.example.com";');
    expect(() => pack.checkBundleOrigin(dir, "https://m.example.com")).not.toThrow();
  });
});

import { scanOrder } from "../src/store/vaultscan";
describe("scan order under the note cap", () => {
  it("puts notes before daily notes, and daily notes newest first", () => {
    const paths = ["Daily/2025-01-02.md", "People/Zed.md", "Daily/2026-03-01.md", "Meetings/2026-03-01 10-00 Call.md", "People/Ann.md"];
    expect(paths.map((path) => ({ path })).sort(scanOrder).map((f) => f.path)).toEqual([
      "People/Ann.md",
      "People/Zed.md",
      "Daily/2026-03-01.md",
      "Meetings/2026-03-01 10-00 Call.md",
      "Daily/2025-01-02.md",
    ]);
  });
});
