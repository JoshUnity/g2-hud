import type { Vault as ObsidianVault } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deriveKeys, fetchHttp, mailbox } from "../src/core/mailbox";
import { startDevServer, type DevServer } from "../mailbox/dev";
import { memoryRelay } from "../mailbox/src/relay";
import { Syncer, loadData, requestHttp, type RequestUrl } from "../obsidian-plugin/src/sync";
import { Vault } from "./obsidian-fake";

vi.mock("obsidian", () => import("./obsidian-fake"));

/** Obsidian's requestUrl over a `(Request) => Response` handler or real fetch: ArrayBuffer body, contentType, no throw. */
const requestOver =
  (send: (req: Request) => Promise<Response>): RequestUrl =>
  async ({ url, method, headers, body, contentType }) => {
    const res = await send(new Request(url, { method, headers: { ...headers, ...(contentType ? { "Content-Type": contentType } : {}) }, ...(body ? { body } : {}) }));
    return { status: res.status, arrayBuffer: await res.arrayBuffer() };
  };

async function setUp(origin: string, send: (req: Request) => Promise<Response>) {
  const vault = new Vault("Work");
  await vault.put("People/Ann Lee.md", "---\naliases: [Annie]\n---\n# Ann Lee\nRuns the budget at Acme.\n");
  await vault.put("People/Private.md", "---\nrecall: false\n---\nNever share this.\n");
  await vault.put("Private/Diary.md", "Not shared.\n");
  const data = loadData({ folders: ["People"], relayUrl: origin });
  const notices: string[] = [];
  const syncer = new Syncer({
    vault: vault as unknown as ObsidianVault,
    data,
    save: async () => undefined,
    http: requestHttp(requestOver(send)),
    defaultRelay: "",
    now: () => Date.now(),
    notice: (m) => void notices.push(m),
    changed: () => undefined,
    log: { warn: () => undefined },
  });
  return { vault, data, syncer, notices };
}

/** What Answers on the phone does with the same code: read the index, send a meeting note. */
async function phoneRoundTrip(origin: string, http: Parameters<typeof mailbox>[2], ctx: Awaited<ReturnType<typeof setUp>>) {
  const { vault, data, syncer, notices } = ctx;
  await syncer.upload();
  expect(data.status.uploadError).toBeNull();
  const phone = mailbox(origin, await deriveKeys(data.code), http);
  const index = (await phone.getIndex())!;
  expect(index.notes.map((n) => n.path)).toEqual(["People/Ann Lee.md", "People/Private.md"]);
  expect(index.notes[0]!.head).toContain("Runs the budget");
  expect(index.notes[1]!.head).not.toContain("Never share");
  expect(index.folders).toEqual(["Meetings", "People"]);

  await vault.put("Meetings/2026-12-04 10-30 Budget.md", "already here");
  await phone.postNote({ v: 1, at: Date.now(), path: "Meetings/2026-12-04 10-30 Budget.md", text: "# Budget\nAnn agreed.\n" });
  await phone.postNote({ v: 1, at: Date.now(), path: "Private/Sneaky.md", text: "x" });
  await syncer.inbox();
  expect(data.status.inboxError).toBeNull();
  expect(vault.text("Meetings/2026-12-04 10-30 Budget.md")).toBe("already here");
  expect(vault.text("Meetings/2026-12-04 10-30 Budget 2.md")).toBe("# Budget\nAnn agreed.\n");
  expect(vault.text("Private/Sneaky.md")).toBeUndefined();
  expect(notices).toEqual(["Answers saved a meeting: Budget"]);
  expect(await phone.listInbox()).toEqual([]);

  // Another code cannot use the room.
  const stranger = mailbox(origin, { ...(await deriveKeys(data.code)), auth: "x".repeat(43) }, http);
  await expect(stranger.getIndex()).rejects.toThrow("another vault");
}

describe("plugin end to end", () => {
  let server: DevServer | null = null;
  afterEach(async () => {
    await server?.close();
    server = null;
  });

  it("works against the relay's in-process handler", async () => {
    const relay = memoryRelay();
    const origin = "http://localhost:8790";
    const ctx = await setUp(origin, (req) => relay.handle(req));
    const http = fetchHttp(((input: RequestInfo | URL, init?: RequestInit) => relay.handle(new Request(input, init))) as typeof fetch);
    await phoneRoundTrip(origin, http, ctx);
  });

  it("works over real HTTP against the relay's dev server", async () => {
    server = await startDevServer({ port: 0, log: false });
    const ctx = await setUp(server.origin, (req) => fetch(req));
    await phoneRoundTrip(server.origin, fetchHttp(), ctx);
  });
});
