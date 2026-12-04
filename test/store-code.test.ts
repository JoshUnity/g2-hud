import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_FILES_PER_TASK, MAX_OUTPUT_TOKENS, MAX_ROUNDS, MAX_READ_BYTES } from "../src/store/codeerrors";
import { MAX_TABS, MIN_SHOWN_MS, APPROVAL_TEXT_MAX } from "../src/core/codekit";
import { cut, CLAUDE_KEY, codeRig, REPO, say, SPEECH_KEY, TOKEN, use, world, type WorldOptions } from "./codeworld";

const FILES = { "src/a.ts": "export const a = 1;\nexport const b = 2;\n", "README.md": "# Widgets\n", "src/deep/x.ts": "x\n" };
const BRANCH = "hud/fix-the-a-constant-abc123";

afterEach(() => vi.useRealTimers());

/** The tool results Claude was sent in its latest request. */
const lastResults = (w: ReturnType<typeof world>): { content: string; is_error?: boolean }[] => w.claudeBodies.at(-1)!.messages.at(-1)!.content;

describe("a task: read, edit, open a pull request", () => {
  const script = () => [
    use("read_file", { path: "src/a.ts" }, "Reading."),
    use("edit_file", { path: "src/a.ts", old_string: "a = 1", new_string: "a = 10", message: "Make a ten" }),
    use("open_pull_request", { title: "Make a ten", body: "Changes a. Nothing was run." }),
    say("Done. a is ten."),
  ];

  it("shows the right states, makes the work branch once, commits only there, and gives the pull request link", async () => {
    const w = world({ files: FILES, claude: script() });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "Fix the a constant" });
    await r.waitState("approval");
    const first = r.view().approval!;
    expect(first.tool).toBe("EDIT");
    expect(first.cwd).toBe(`${REPO}@${BRANCH}`);
    expect(first.network).toBe(true);
    expect(first.summary).toBe("Edit src/a.ts");
    expect(first.text).toContain("Commit: Make a ten");
    expect(first.text).toContain("- a = 1");
    expect(first.text).toContain("+ a = 10");
    // Nothing was written before the tap.
    expect(w.commits).toEqual([]);
    expect(w.created).toEqual([]);
    await r.allow();
    await r.waitState("approval");
    expect(r.view().approval!.tool).toBe("PULL REQUEST");
    expect(r.view().approval!.text).toContain(`from ${BRANCH}`);
    expect(r.view().approval!.text).toContain("into main");
    await r.allow();
    await r.waitState("done");

    expect(r.states()).toEqual(["idle", "working", "approval", "working", "approval", "working", "done"]);
    // One work branch, made from the base branch's commit; every commit is on it.
    expect(w.created).toHaveLength(1);
    expect(w.created[0]!.ref).toBe(`refs/heads/${BRANCH}`);
    expect(w.created[0]!.sha).toBe(w.branches.get("main"));
    expect(w.commits).toEqual([{ branch: BRANCH, op: "put", path: "src/a.ts", message: "Make a ten", text: "export const a = 10;\nexport const b = 2;\n" }]);
    expect(w.read("main", "src/a.ts")).toBe(FILES["src/a.ts"]);
    expect(w.pulls).toEqual([{ title: "Make a ten", body: "Changes a. Nothing was run.", head: BRANCH, base: "main" }]);

    const v = r.view();
    expect(v.result).toBe(`Done. a is ten.\nhttps://github.com/${REPO}/pull/1`);
    expect(v.project).toBe("widgets");
    expect(v.prompt).toBe("Fix the a constant");
    expect(v.files).toEqual([{ path: "src/a.ts", state: "edit" }]);
    expect(v.added).toBe(1);
    expect(v.removed).toBe(1);
    expect(v.tree).toEqual([{ name: "src", files: 2 }]);
    expect(v.log).toContain("› Read src/a.ts");
    expect(v.log).toContain("› Edit src/a.ts");
    expect(v.log).toContain("● allowed: Edit src/a.ts");
    expect(v.stats).toMatch(/^1 file, 1 \+, 1 −  ·  \d+s  ·  \d+(\.\d)?k? tokens$/);
    expect(v.startedAt).not.toBeNull();
    expect(v.error).toBe("");
    expect(r.errors).toEqual([]);
  });

  it("calls Claude with the browser header, the chosen model and a cached prompt", async () => {
    const w = world({ files: FILES, claude: [say("Hi")] });
    const r = codeRig(w, { ...codeSettings(), model: "claude-sonnet-5-5" });
    r.send({ type: "code_prompt", tab: 1, text: "hello" });
    await r.waitState("done");
    const h = w.claudeHeaders[0]!;
    expect(h["anthropic-dangerous-direct-browser-access"]).toBe("true");
    expect(h["x-api-key"]).toBe(CLAUDE_KEY);
    expect(h["anthropic-version"]).toBeTruthy();
    const body = w.claudeBodies[0]!;
    expect(body.model).toBe("claude-sonnet-5-5");
    expect(body.max_tokens).toBe(MAX_OUTPUT_TOKENS);
    expect(body.system[0]!.cache_control).toEqual({ type: "ephemeral" });
    expect(body.tools.at(-1)!.cache_control).toEqual({ type: "ephemeral" });
    expect(body.tools.map((t) => t.name)).toEqual(["list_files", "read_file", "search_code", "write_file", "edit_file", "delete_file", "open_pull_request"]);
  });

  it("uses Opus by default", async () => {
    const w = world({ files: FILES, claude: [say("Hi")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "hello" });
    await r.waitState("done");
    expect(w.claudeBodies[0]!.model).toBe("claude-opus-5-5");
  });

  it("never puts a key or token in a message, a log line or an approval", async () => {
    const w = world({ files: FILES, claude: script() });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "Fix the a constant" });
    await r.allow();
    await r.allow();
    await r.waitState("done");
    const all = JSON.stringify(r.raw);
    for (const secret of [CLAUDE_KEY, TOKEN, SPEECH_KEY]) expect(all).not.toContain(secret);
  });

  it("keeps the conversation between instructions and starts again on a new session", async () => {
    const w = world({ files: FILES, claude: [say("One"), say("Two"), say("Three")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "first" });
    await vi.waitFor(() => expect(r.view().result).toBe("One"));
    r.send({ type: "code_prompt", tab: 1, text: "second" });
    await vi.waitFor(() => expect(r.view().result).toBe("Two"));
    expect(w.claudeBodies[1]!.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    r.send({ type: "code_new", tab: 1 });
    expect(r.view()).toMatchObject({ state: "idle", prompt: "", result: "", log: [] });
    r.send({ type: "code_prompt", tab: 1, text: "third" });
    await vi.waitFor(() => expect(r.view().result).toBe("Three"));
    expect(w.claudeBodies[2]!.messages).toHaveLength(1);
  });
});

function codeSettings() {
  return { claudeKey: CLAUDE_KEY, speech: { provider: "groq" as const, key: SPEECH_KEY }, github: { token: TOKEN, repo: REPO, branch: "main" } };
}

describe("approvals", () => {
  const edit = () => use("edit_file", { path: "src/a.ts", old_string: "a = 1", new_string: "a = 10" });

  it("a deny tells Claude the person refused, and the task goes on", async () => {
    const w = world({ files: FILES, claude: [edit(), say("Understood, I stopped.")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "Fix the a constant" });
    await r.deny();
    await r.waitState("done");
    expect(r.view().result).toBe("Understood, I stopped.");
    expect(w.commits).toEqual([]);
    expect(w.created).toEqual([]);
    const result = lastResults(w)[0]!;
    expect(result.is_error).toBe(true);
    expect(result.content).toMatch(/denied/i);
    expect(r.view().log).toContain("■ denied: Edit src/a.ts");
  });

  it("ignores an allow that arrives less than 0.7 s after the request went on show", async () => {
    const w = world({ files: FILES, claude: [edit(), say("ok")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "Fix the a constant" });
    await r.waitState("approval");
    const id = r.view().approval!.id;
    r.advance(MIN_SHOWN_MS - 1);
    r.send({ type: "code_decide", tab: 1, id, allow: true });
    expect(r.view().state).toBe("approval");
    expect(w.commits).toEqual([]);
    r.advance(1);
    r.send({ type: "code_decide", tab: 1, id, allow: true });
    await r.waitState("done");
    expect(w.commits).toHaveLength(1);
  });

  it("a deny is never delayed", async () => {
    const w = world({ files: FILES, claude: [edit(), say("ok")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.waitState("approval");
    r.send({ type: "code_decide", tab: 1, id: r.view().approval!.id, allow: false });
    await r.waitState("done");
    expect(w.commits).toEqual([]);
  });

  it("a stop during an approval cancels the call and the run", async () => {
    const w = world({ files: FILES, claude: [edit(), say("must not be asked")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.waitState("approval");
    const id = r.view().approval!.id;
    r.send({ type: "code_stop", tab: 1 });
    await r.waitState("done");
    expect(r.view()).toMatchObject({ approval: null, result: "Stopped." });
    // An allow for the cancelled request does nothing, now or later.
    r.advance(2000);
    r.send({ type: "code_decide", tab: 1, id, allow: true });
    await new Promise((done) => setTimeout(done, 20));
    expect(w.commits).toEqual([]);
    expect(w.left()).toBe(1);
    expect(r.view().state).toBe("done");
  });

  it("a request with a stale or wrong id does nothing, and an id is never reused", async () => {
    const second = use("edit_file", { path: "src/a.ts", old_string: "b = 2", new_string: "b = 20" });
    const w = world({ files: FILES, claude: [edit(), second, say("done")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.waitState("approval");
    const one = r.view().approval!.id;
    r.advance(2000);
    r.send({ type: "code_decide", tab: 1, id: one + 1, allow: true });
    r.send({ type: "code_decide", tab: 2, id: one, allow: true });
    expect(r.view().state).toBe("approval");
    expect(w.commits).toEqual([]);
    r.send({ type: "code_decide", tab: 1, id: one, allow: true });
    await vi.waitFor(() => expect(r.view().approval?.id).toBeGreaterThan(one));
    const two = r.view().approval!.id;
    expect(r.view().approval!.text).toContain("+ b = 20");
    // The first id is answered: replaying it cannot allow the second call.
    r.advance(2000);
    r.send({ type: "code_decide", tab: 1, id: one, allow: true });
    expect(r.view().state).toBe("approval");
    expect(w.commits).toHaveLength(1);
    r.send({ type: "code_decide", tab: 1, id: two, allow: true });
    await r.waitState("done");
    expect(w.commits.map((c) => c.text)).toEqual(["export const a = 10;\nexport const b = 2;\n", "export const a = 10;\nexport const b = 20;\n"]);
  });

  it("what runs is what was shown: the commit holds the text of the approval", async () => {
    const w = world({ files: FILES, claude: [edit(), say("ok")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.waitState("approval");
    const shown = r.view().approval!.text;
    await r.allow();
    await r.waitState("done");
    expect(shown).toContain("+ a = 10");
    expect(w.commits[0]!.text).toContain("a = 10");
  });

  it("an approval that nobody answers is denied after two minutes", async () => {
    vi.useFakeTimers();
    const w = world({ files: FILES, claude: [edit(), say("ok")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await vi.waitFor(() => expect(r.view().state).toBe("approval"));
    await vi.advanceTimersByTimeAsync(120_001);
    await vi.waitFor(() => expect(r.view().state).toBe("done"));
    expect(w.commits).toEqual([]);
  });

  it("refuses a change that is too long to review", async () => {
    const w = world({ files: FILES, claude: [use("write_file", { path: "big.txt", content: "x".repeat(APPROVAL_TEXT_MAX) }), say("ok")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.waitState("done");
    expect(r.states()).not.toContain("approval");
    expect(lastResults(w)[0]!.content).toMatch(/too long to review/i);
    expect(w.commits).toEqual([]);
  });

  it("says plainly when a change touches GitHub Actions", async () => {
    const w = world({ files: FILES, claude: [use("write_file", { path: ".github/workflows/ci.yml", content: "on: push\n" }), say("ok")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "add ci" });
    await r.waitState("approval");
    const text = r.view().approval!.text;
    expect(text.split("\n")[0]).toMatch(/^WARNING: this changes GitHub Actions/);
    expect(text).toContain("Write (new file) .github/workflows/ci.yml");
    expect(text).toContain("on: push");
    r.send({ type: "code_stop", tab: 1 });
    await r.waitState("done");
  });

  it("shows text the glasses cannot draw as escapes, and a new file in full", async () => {
    const w = world({ files: FILES, claude: [use("write_file", { path: "n.txt", content: "café ✓\n" }), say("ok")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.waitState("approval");
    expect(r.view().approval!.text).toContain("caf\\u{e9} \\u{2713}");
    await r.allow();
    await r.waitState("done");
    expect(w.read(BRANCH_FOR("x"), "n.txt")).toBe("café ✓\n");
  });
});

const BRANCH_FOR = (prompt: string): string => `hud/${prompt}-abc123`;

describe("the tools", () => {
  async function run(claude: WorldOptions["claude"], files: WorldOptions["files"] = FILES, prompt = "x") {
    const w = world({ files, claude });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: prompt });
    await r.waitState("done");
    return { w, r };
  }

  it("edit_file with no match fails cleanly, with no approval and no commit", async () => {
    const { w, r } = await run([use("edit_file", { path: "src/a.ts", old_string: "zzz", new_string: "y" }), say("ok")]);
    expect(r.states()).not.toContain("approval");
    expect(lastResults(w)[0]).toMatchObject({ is_error: true });
    expect(lastResults(w)[0]!.content).toMatch(/not found/);
    expect(w.commits).toEqual([]);
  });

  it("edit_file with two matches fails cleanly", async () => {
    const { w, r } = await run([use("edit_file", { path: "src/a.ts", old_string: "export const", new_string: "const" }), say("ok")]);
    expect(r.states()).not.toContain("approval");
    expect(lastResults(w)[0]!.content).toMatch(/found 2 times/);
    expect(w.commits).toEqual([]);
  });

  it("edit_file refuses an empty old_string and a change to nothing", async () => {
    const { w } = await run([use("edit_file", { path: "src/a.ts", old_string: "", new_string: "y" }), use("edit_file", { path: "src/a.ts", old_string: "a", new_string: "a" }), say("ok")]);
    expect(w.claudeBodies[1]!.messages.at(-1)!.content[0].content).toMatch(/empty/);
    expect(lastResults(w)[0]!.content).toMatch(/same/);
  });

  it("round-trips non-ASCII text, a file that has CRLF, and a file that starts with a BOM", async () => {
    const files = { "t.txt": "héllo ✓ 日本 🎉\nsecond\n", "w.txt": "one\r\ntwo\r\n", "b.txt": "\uFEFFhello\n" };
    const w = world({
      files,
      claude: [
        use("read_file", { path: "t.txt" }),
        use("edit_file", { path: "t.txt", old_string: "✓ 日本", new_string: "✔ 日本語" }),
        use("edit_file", { path: "w.txt", old_string: "one\ntwo", new_string: "uno\ntwo" }),
        use("edit_file", { path: "b.txt", old_string: "hello", new_string: "bye" }),
        say("ok"),
      ],
    });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.allow();
    await r.allow();
    await r.allow();
    await r.waitState("done");
    // The read result shows the text as it is.
    expect(w.claudeBodies[1]!.messages.at(-1)!.content[0].content).toContain("héllo ✓ 日本 🎉");
    expect(w.read(BRANCH_FOR("x"), "t.txt")).toBe("héllo ✔ 日本語 🎉\nsecond\n");
    expect(w.read(BRANCH_FOR("x"), "w.txt")).toBe("uno\r\ntwo\r\n");
    expect(w.read(BRANCH_FOR("x"), "b.txt")).toBe("\uFEFFbye\n");
  });

  it("refuses a binary file and a file over the size limit, and says so", async () => {
    const png = new Uint8Array([137, 80, 78, 71, 0, 1, 2, 3, 255, 254]);
    const { w } = await run(
      [use("read_file", { path: "logo.png" }), use("read_file", { path: "big.txt" }), use("edit_file", { path: "logo.png", old_string: "a", new_string: "b" }), say("ok")],
      { "logo.png": png, "big.txt": "x".repeat(MAX_READ_BYTES + 1) },
    );
    const texts = w.claudeBodies.map((b) => b.messages.at(-1)!.content[0]?.content as string);
    expect(texts[1]).toMatch(/binary/);
    expect(texts[2]).toMatch(/too large/);
    expect(lastResults(w)[0]!.content).toMatch(/binary/);
    expect(w.commits).toEqual([]);
  });

  it("a file that is not UTF-8 is refused", async () => {
    const { w } = await run([use("read_file", { path: "latin.txt" }), say("ok")], { "latin.txt": new Uint8Array([0x63, 0x61, 0x66, 0xe9]) });
    expect(w.claudeBodies[1]!.messages.at(-1)!.content[0].content).toMatch(/not UTF-8/);
  });

  it("reads a range of lines with numbers", async () => {
    const lines = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
    const { w } = await run([use("read_file", { path: "f.txt", start_line: 3, end_line: 4 }), say("ok")], { "f.txt": lines });
    expect(w.claudeBodies[1]!.messages.at(-1)!.content[0].content).toBe("Lines 3-4 of 10.\n3\tline 3\n4\tline 4");
  });

  it("lists a folder and the files under it", async () => {
    const { w } = await run([use("list_files", {}), use("list_files", { path: "src", recursive: true }), say("ok")]);
    expect(w.claudeBodies[1]!.messages.at(-1)!.content[0].content).toBe("src/ (2 files)\nREADME.md");
    expect(lastResults(w)[0]!.content).toBe("src/a.ts\nsrc/deep/x.ts");
  });

  it("tells Claude when the file list is incomplete", async () => {
    const w = world({ files: FILES, truncated: true, claude: [use("list_files", {}), say("ok")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.waitState("done");
    expect(w.claudeBodies[1]!.messages.at(-1)!.content[0].content).toMatch(/very large/);
  });

  it("searches file names and lines on the branch it works on, not only the default branch", async () => {
    const w = world({
      files: { "src/widget.ts": "const Widget = 1;\n// a TODO here\n", "src/other.ts": "nothing\n" },
      claude: [use("write_file", { path: "src/new.ts", content: "// TODO later\n" }), use("search_code", { query: "todo" }), use("search_code", { query: "widget" }), say("ok")],
    });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.allow();
    await r.waitState("done");
    // The new file is found: the search reads the work branch.
    expect(w.claudeBodies[2]!.messages.at(-1)!.content[0].content).toContain("src/new.ts:1: // TODO later");
    expect(w.claudeBodies[2]!.messages.at(-1)!.content[0].content).toContain("src/widget.ts:2: // a TODO here");
    const names = lastResults(w)[0]!.content;
    expect(names).toContain("File names that match:\nsrc/widget.ts");
    expect(names).toContain("src/widget.ts:1: const Widget = 1;");
  });

  it("rejects an invalid tool input and an unknown tool", async () => {
    const { w } = await run([use("read_file", { nope: 1 }), use("run_shell", { command: "ls" }), say("ok")]);
    expect(w.claudeBodies[1]!.messages.at(-1)!.content[0].content).toMatch(/Invalid input/);
    expect(lastResults(w)[0]!.content).toMatch(/Unknown tool/);
  });

  it("deletes a file after an approval, on the work branch", async () => {
    const w = world({ files: FILES, claude: [use("delete_file", { path: "README.md" }), say("ok")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.waitState("approval");
    expect(r.view().approval).toMatchObject({ tool: "DELETE", summary: "Delete README.md" });
    await r.allow();
    await r.waitState("done");
    expect(w.commits).toEqual([{ branch: BRANCH_FOR("x"), op: "delete", path: "README.md", message: "Delete README.md", text: "" }]);
    expect(w.read("main", "README.md")).toBe("# Widgets\n");
    expect(r.view().stats).toMatch(/^1 file/);
  });

  it("a pull request with no changes is refused", async () => {
    const { w, r } = await run([use("open_pull_request", { title: "t", body: "b" }), say("ok")]);
    expect(r.states()).not.toContain("approval");
    expect(lastResults(w)[0]!.content).toMatch(/no changes/i);
    expect(w.pulls).toEqual([]);
  });

  it("says where the work is when a task ends with commits and no pull request", async () => {
    const w = world({ files: FILES, claude: [use("edit_file", { path: "src/a.ts", old_string: "a = 1", new_string: "a = 3" }), say("Changed it.")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.allow();
    await r.waitState("done");
    expect(r.view().result).toBe(`Changed it. Changes are on branch ${BRANCH_FOR("x")}. No pull request was opened.`);
  });
});

describe("nothing can reach the base branch or leave the repository", () => {
  it.each(["../secrets.txt", "/etc/passwd", "a/../../b", "src//a.ts", ".git/config", "src/.GIT/hooks/x", "C:\\x", "a\\b", "", "src/./a.ts", "a\u0000b"])("refuses the path %j", async (path) => {
    const w = world({ files: FILES, claude: [use("write_file", { path, content: "x" }), use("edit_file", { path, old_string: "a", new_string: "b" }), use("delete_file", { path }), use("read_file", { path }), say("ok")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.waitState("done");
    expect(r.states()).not.toContain("approval");
    expect(w.commits).toEqual([]);
    expect(w.created).toEqual([]);
  });

  it("every commit of a task is on a hud/ branch, never on the base branch", async () => {
    const w = world({
      files: FILES,
      claude: [use("write_file", { path: "a.txt", content: "1" }), use("write_file", { path: "b.txt", content: "2" }), use("delete_file", { path: "README.md" }), say("ok")],
    });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "Add things!" });
    await r.allow();
    await r.allow();
    await r.allow();
    await r.waitState("done");
    expect(w.commits).toHaveLength(3);
    expect(new Set(w.commits.map((c) => c.branch))).toEqual(new Set(["hud/add-things-abc123"]));
    expect(w.created).toHaveLength(1);
    expect(w.read("main", "a.txt")).toBeNull();
  });

  it("will not build a workspace whose work branch is the base branch", async () => {
    const { Workspace } = await import("../src/store/codetools");
    const { GitHubApi } = await import("../src/store/github");
    const api = new GitHubApi({ fetch: world().fetch, token: TOKEN, repo: REPO });
    expect(() => new Workspace({ read: api, write: api, repo: REPO, base: "hud/x-1", branch: "hud/x-1" })).toThrow();
    expect(() => new Workspace({ read: api, write: api, repo: REPO, base: "main", branch: "main" })).toThrow();
  });

  it("a task that wrote a base branch named like a work branch still cannot commit to it", async () => {
    const w = world({ files: FILES, claude: [use("write_file", { path: "a.txt", content: "1" }), say("ok")] });
    const r = codeRig(w, { ...codeSettings(), github: { token: TOKEN, repo: REPO, branch: "main" } });
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.allow();
    await r.waitState("done");
    expect(w.commits.every((c) => c.branch !== "main")).toBe(true);
  });
});

describe("limits end the task with a plain note", () => {
  it(`stops after ${MAX_ROUNDS} steps`, async () => {
    const w = world({ files: FILES, forever: () => use("read_file", { path: "README.md" }) });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.waitState("done");
    expect(w.claudeBodies).toHaveLength(MAX_ROUNDS);
    expect(r.view().result).toBe(`Stopped after ${MAX_ROUNDS} steps. Ask again to go on.`);
    // The conversation is still valid: every tool call has its answer.
    const last = w.claudeBodies.at(-1)!.messages;
    expect(last.length).toBe(1 + 2 * (MAX_ROUNDS - 1));
  });

  it(`stops at ${MAX_FILES_PER_TASK} different files`, async () => {
    const files = Object.fromEntries(Array.from({ length: MAX_FILES_PER_TASK + 2 }, (_, i) => [`f${i}.txt`, `file ${i}\n`]));
    const w = world({ files, claude: Array.from({ length: MAX_FILES_PER_TASK + 2 }, (_, i) => use("read_file", { path: `f${i}.txt` })) });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.waitState("done");
    expect(r.view().result).toBe(`Stopped: this task reached the limit of ${MAX_FILES_PER_TASK} files. Ask for a smaller task.`);
    expect(r.view().state).toBe("done");
    expect(r.view().files).toHaveLength(24);
    expect(w.claudeBodies).toHaveLength(MAX_FILES_PER_TASK + 1);
  });

  it("reading one file again does not count twice", async () => {
    const w = world({ files: FILES, claude: [...Array.from({ length: MAX_FILES_PER_TASK + 3 }, () => use("read_file", { path: "README.md" })), say("fine")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.waitState("done");
    expect(r.view().result).toBe("fine");
  });

  it("ends the task when Claude's answer is cut off", async () => {
    const w = world({ files: FILES, claude: [cut()] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.waitState("done");
    expect(r.view().result).toBe(`Claude's answer was longer than ${MAX_OUTPUT_TOKENS} tokens and was cut off. Ask for a smaller step.`);
  });

  it("the next task works after a limit", async () => {
    const w = world({ files: FILES, claude: [cut(), say("fine")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.waitState("done");
    r.send({ type: "code_prompt", tab: 1, text: "y" });
    await vi.waitFor(() => expect(r.view().result).toBe("fine"));
  });
});

describe("tabs", () => {
  it("opens a tab on the same repository, with its own state, and closes it", async () => {
    const w = world({ files: FILES, claude: [say("Tab two answer")] });
    const r = codeRig(w);
    expect(r.hub().tabs.map((t) => t.id)).toEqual([1]);
    r.send({ type: "code_tab_open", tab: 1 });
    expect(r.hub().tabs.map((t) => t.id)).toEqual([1, 2]);
    expect(r.view(2).project).toBe("widgets");
    r.send({ type: "code_prompt", tab: 2, text: "hello" });
    await vi.waitFor(() => expect(r.view(2).result).toBe("Tab two answer"));
    expect(r.view(1)).toMatchObject({ state: "idle", prompt: "", result: "" });
    r.send({ type: "code_new", tab: 2 });
    expect(r.view(2).result).toBe("");
    r.send({ type: "code_tab_close", tab: 2 });
    expect(r.hub().tabs.map((t) => t.id)).toEqual([1]);
    // The last tab stays.
    r.send({ type: "code_tab_close", tab: 1 });
    expect(r.hub().tabs.map((t) => t.id)).toEqual([1]);
  });

  it(`opens at most ${MAX_TABS} tabs`, () => {
    const r = codeRig(world({ files: FILES }));
    for (let i = 0; i < MAX_TABS + 3; i++) r.send({ type: "code_tab_open", tab: 1 });
    expect(r.hub().tabs).toHaveLength(MAX_TABS);
  });

  it("two tabs work at once, each with its own approval, and a decision goes to its own tab", async () => {
    const edit = (old: string, to: string) => use("edit_file", { path: "src/a.ts", old_string: old, new_string: to });
    const w = world({ files: FILES, claude: [edit("a = 1", "a = 10"), edit("b = 2", "b = 20"), say("one done"), say("two done")] });
    const r = codeRig(w);
    r.send({ type: "code_tab_open", tab: 1 });
    r.send({ type: "code_prompt", tab: 1, text: "alpha" });
    await r.waitState("approval", 1);
    r.send({ type: "code_prompt", tab: 2, text: "beta" });
    await r.waitState("approval", 2);
    const a = r.view(1).approval!;
    const b = r.view(2).approval!;
    expect(a.id).not.toBe(b.id);
    r.advance(1000);
    // Tab 1's id on tab 2 does nothing.
    r.send({ type: "code_decide", tab: 2, id: a.id, allow: true });
    expect(r.view(2).state).toBe("approval");
    r.send({ type: "code_decide", tab: 2, id: b.id, allow: false });
    r.send({ type: "code_decide", tab: 1, id: a.id, allow: true });
    await r.waitState("done", 1);
    await r.waitState("done", 2);
    expect(w.commits.map((c) => c.branch)).toEqual(["hud/alpha-abc123"]);
  });

  it("closing a tab stops its run", async () => {
    const w = world({ files: FILES, claude: [use("edit_file", { path: "src/a.ts", old_string: "a = 1", new_string: "a = 2" })] });
    const r = codeRig(w);
    r.send({ type: "code_tab_open", tab: 1 });
    r.send({ type: "code_prompt", tab: 2, text: "x" });
    await r.waitState("approval", 2);
    r.send({ type: "code_tab_close", tab: 2 });
    await new Promise((done) => setTimeout(done, 20));
    expect(w.commits).toEqual([]);
    expect(r.hub().tabs.map((t) => t.id)).toEqual([1]);
  });

  it("a prompt for a tab that is working only adds a log line", async () => {
    const w = world({ files: FILES, claude: [use("edit_file", { path: "src/a.ts", old_string: "a = 1", new_string: "a = 2" }), say("ok")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.waitState("approval");
    r.send({ type: "code_prompt", tab: 1, text: "again" });
    await vi.waitFor(() => expect(r.view().log).toContain("Still working; double tap to stop first."));
    expect(r.view().prompt).toBe("x");
    r.send({ type: "code_stop", tab: 1 });
    await r.waitState("done");
  });

  it("shows the folders of the repository before the first task", async () => {
    const r = codeRig(world({ files: FILES }));
    await vi.waitFor(() => expect(r.view().tree).toEqual([{ name: "src", files: 2 }]));
  });

  it("shows a hub error when the repository cannot be read", async () => {
    const r = codeRig(world({ files: FILES, github: (_m, path) => (path.startsWith("/git/ref/") ? new Response("{}", { status: 404 }) : undefined) }));
    await vi.waitFor(() => expect(r.hub().error).toBe("GitHub cannot find the repository or the branch, or the token cannot see it."));
  });
});
