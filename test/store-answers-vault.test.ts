import { describe, expect, it } from "vitest";
import { HttpError } from "../server/open/http";
import { decodeBase64, encodeBase64 } from "../src/store/base64";
import { MAX_TREE_CALLS, describeVaultError, githubStore, headText, vaultStoreFor } from "../src/store/vaultstore";
import { repoFetch } from "./githubkit";

const store = (r: ReturnType<typeof repoFetch>, over: Partial<{ token: string; branch: string; repo: string }> = {}) =>
  githubStore({ token: over.token ?? r.token, repo: over.repo ?? r.repo, branch: over.branch ?? r.branch }, r.fetch);

const FILES = {
  "People/Sarah Chen.md": "# Sarah\n",
  "People/readme.txt": "not a note",
  "Projects/Alpha/plan.md": "plan",
  "Meetings/2026-11-20 10-00 Pricing.md": "meeting",
  "Inbox.md": "inbox",
  ".obsidian/notes.md": "hidden",
};

describe("base64", () => {
  it("round-trips any text", () => {
    const text = "Café ☕ 日本語 🚀 naïve";
    expect(new TextDecoder().decode(decodeBase64(encodeBase64(text)))).toBe(text);
    expect(new TextDecoder().decode(decodeBase64(encodeBase64("x".repeat(200_000))))).toHaveLength(200_000);
  });
  it("skips the newlines GitHub puts in", () => {
    const wrapped = encodeBase64("hello world, this is a longer line of text for wrapping").replace(/(.{20})/g, "$1\n");
    expect(new TextDecoder().decode(decodeBase64(wrapped))).toBe("hello world, this is a longer line of text for wrapping");
  });
  it("cuts text at a byte count without leaving half a character", () => {
    const bytes = new TextEncoder().encode("aé");
    expect(headText(bytes, 2)).toBe("a");
    expect(headText(bytes, 3)).toBe("aé");
  });
});

describe("the GitHub vault: list", () => {
  it("lists the markdown files under the folders, with their blob sha and size", async () => {
    const r = repoFetch({ files: FILES });
    const list = await store(r).list(["People", "Projects"]);
    expect(list.map((f) => f.path)).toEqual(["People/Sarah Chen.md", "Projects/Alpha/plan.md"]);
    expect(list[0]).toEqual({ path: "People/Sarah Chen.md", version: r.sha("# Sarah\n"), size: 8 });
  });

  it("takes the whole repository for the folder '' and ignores case in folder names", async () => {
    const r = repoFetch({ files: FILES });
    expect((await store(r).list([""])).map((f) => f.path)).toContain("Inbox.md");
    expect((await store(r).list(["people"])).map((f) => f.path)).toEqual(["People/Sarah Chen.md"]);
  });

  it("sends the token, the API version and the branch", async () => {
    const r = repoFetch({ files: FILES, branch: "notes" });
    await store(r).list([""]);
    const call = r.calls[0]!;
    expect(call.url).toBe("https://api.github.com/repos/me/notes/git/trees/notes?recursive=1");
    expect(call.headers.Authorization).toBe("Bearer ghp-good");
    expect(call.headers["X-GitHub-Api-Version"]).toBe("2022-11-28");
    expect(call.headers.Accept).toBe("application/vnd.github+json");
  });

  it("walks the wanted folders one level at a time when GitHub cuts the listing short", async () => {
    const r = repoFetch({ files: FILES, truncateRoot: true });
    const s = store(r);
    const list = await s.list(["People", "Projects"]);
    expect(list.map((f) => f.path).sort()).toEqual(["People/Sarah Chen.md", "Projects/Alpha/plan.md"]);
    expect(s.incomplete?.()).toBe(false);
  });

  it("walks the whole repository for '' when every listing is cut short", async () => {
    const r = repoFetch({ files: FILES, truncateAll: true });
    const s = store(r);
    const list = await s.list([""]);
    expect(list.map((f) => f.path).sort()).toEqual(["Inbox.md", "Meetings/2026-11-20 10-00 Pricing.md", "People/Sarah Chen.md", "Projects/Alpha/plan.md"]);
  });

  it("stops after a fixed number of calls and says the listing is incomplete", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < MAX_TREE_CALLS + 20; i++) files[`d${String(i).padStart(3, "0")}/n.md`] = "x";
    const r = repoFetch({ files, truncateAll: true });
    const s = store(r);
    const list = await s.list([""]);
    expect(list.length).toBeLessThan(MAX_TREE_CALLS + 20);
    expect(list.length).toBeGreaterThan(0);
    expect(s.incomplete?.()).toBe(true);
    expect(r.calls.length).toBeLessThanOrEqual(MAX_TREE_CALLS + 2);
  });
});

describe("the GitHub vault: read", () => {
  it("reads a file and decodes non-ASCII text", async () => {
    const text = "---\ntags: [person]\n---\n# Zoë Müller\nCafé ☕ 日本語";
    const r = repoFetch({ files: { "People/Zoë Müller.md": text } });
    expect(await store(r).read("People/Zoë Müller.md", 65_536)).toBe(text);
    expect(r.calls[0]!.url).toBe("https://api.github.com/repos/me/notes/contents/People/Zo%C3%AB%20M%C3%BCller.md?ref=main");
  });

  it("returns only the first bytes, without half a character at the end", async () => {
    const r = repoFetch({ files: { "a.md": "aé☕".repeat(10) } });
    const head = await store(r).read("a.md", 4);
    expect(head).toBe("aé");
    expect(head).not.toContain("�");
  });

  it("asks for the raw bytes when the file is too big for the contents call", async () => {
    const text = "x".repeat(5000) + "end";
    const r = repoFetch({ files: { "big.md": text }, bigOver: 1000 });
    expect(await store(r).read("big.md", 100)).toBe("x".repeat(100));
    expect(r.calls.at(-1)!.headers.Accept).toBe("application/vnd.github.raw+json");
  });

  it("says 404 for a missing file", async () => {
    const r = repoFetch({ files: {} });
    await expect(store(r).read("nope.md", 10)).rejects.toMatchObject({ status: 404 });
  });
});

describe("the GitHub vault: write", () => {
  it("creates a file with UTF-8 content, on the configured branch, with no sha", async () => {
    const r = repoFetch({ files: {}, branch: "notes" });
    await store(r).write("Meetings/a b.md", "Café ☕ 日本語");
    expect(r.puts).toHaveLength(1);
    expect(r.files.get("Meetings/a b.md")).toBe("Café ☕ 日本語");
    expect(r.puts[0]!.sha).toBeUndefined();
    const put = r.calls.find((c) => c.method === "PUT")!;
    expect(JSON.parse(put.body!)).toMatchObject({ branch: "notes", message: "Add a b.md" });
    expect(put.url).toBe("https://api.github.com/repos/me/notes/contents/Meetings/a%20b.md");
  });

  it("replaces a file with its current sha", async () => {
    const r = repoFetch({ files: { "a.md": "old" } });
    await store(r).write("a.md", "new ☕");
    expect(r.files.get("a.md")).toBe("new ☕");
    expect(r.puts[0]!.sha).toBe(r.sha("old"));
    expect(r.puts[0]!.message).toBe("Update a.md");
  });

  it("looks again once after a 409, then gives up", async () => {
    const once = repoFetch({ files: {}, conflicts: 1 });
    await store(once).write("a.md", "x");
    expect(once.files.get("a.md")).toBe("x");
    const twice = repoFetch({ files: {}, conflicts: 2 });
    await expect(store(twice).write("a.md", "x")).rejects.toMatchObject({ status: 409 });
  });

  it("is refused for a read-only token", async () => {
    const r = repoFetch({ files: {}, readOnly: true });
    await expect(store(r).write("a.md", "x")).rejects.toMatchObject({ status: 403 });
  });
});

describe("the GitHub vault: errors", () => {
  it("maps the statuses to plain words that never hold the token", async () => {
    const bad = repoFetch({ files: FILES });
    const wrong = await store(bad, { token: "ghp-secret-wrong" }).list([""]).catch((e: unknown) => e);
    expect(wrong).toBeInstanceOf(HttpError);
    expect((wrong as HttpError).status).toBe(401);
    expect(describeVaultError(wrong)).toBe("GitHub token was refused. Check it on your phone.");
    expect(String(wrong)).not.toContain("ghp-secret-wrong");

    const missing = await store(bad, { repo: "me/other" }).list([""]).catch((e: unknown) => e);
    expect(describeVaultError(missing)).toBe("GitHub did not find that repository or branch. Check them on your phone.");
    expect(describeVaultError(new HttpError(403, "x"))).toContain("Contents: Read and write");
    expect(describeVaultError(new HttpError(409, "x"))).toBe("GitHub notes changed while saving. Try again.");
    expect(describeVaultError(new HttpError(429, "x"))).toBe("GitHub rate limit reached. Try again later.");
    expect(describeVaultError(new TypeError("fetch failed"))).toBe("No connection to GitHub.");
  });

  it("counts a 403 with no quota left as a rate limit", async () => {
    const fetchFn = (async () => new Response("no", { status: 403, headers: { "x-ratelimit-remaining": "0" } })) as unknown as typeof fetch;
    const error = await githubStore({ token: "t", repo: "a/b", branch: "main" }, fetchFn).list([""]).catch((e: unknown) => e);
    expect((error as HttpError).status).toBe(429);
  });

  it("has no store for the choice None", () => {
    expect(vaultStoreFor({ kind: "none" }, fetch)).toBeNull();
    expect(vaultStoreFor(undefined, fetch)).toBeNull();
  });
});
