import { describe, expect, it } from "vitest";
import { doubleTapAction, doubleTapExits } from "../src/code/view";
import { isFreshView } from "../src/core/codekit";
import type { CodeView } from "../src/core/protocol";
import { compact } from "../src/store/codeagent";
import { describeCodeError, ServiceFailure } from "../src/store/codeerrors";
import { ClaudeError } from "../src/store/codeclaude";
import { checkPath, isWorkflowPath, treeOf, workBranch } from "../src/store/codetools";
import { HttpError } from "../server/open/http";
import { isReady, memoryStorage, missing, readSettings, saveSettings, SCHEMAS } from "../src/store/settings";
import { setupFor } from "../src/store/setup/apps";
import { testClaude, testCodeSpeech, testGitHub } from "../src/store/setup/codetests";
import { applySection, guideFor, removeSection, sectionValues, validate } from "../src/store/setup/model";
import { fakeFetch, ok, status } from "./storekit";

const setup = setupFor("code");
const [claude, speech, github] = setup.sections as [(typeof setup.sections)[number], (typeof setup.sections)[number], (typeof setup.sections)[number]];

describe("Code settings", () => {
  const full = { claudeKey: "sk-ant-x", speech: { provider: "groq" as const, key: "g" }, github: { token: "t", repo: "a/b", branch: "main" } };

  it("takes a model choice, and only the two models", () => {
    expect(SCHEMAS.code.safeParse({ ...full, model: "claude-sonnet-5-5" }).success).toBe(true);
    expect(SCHEMAS.code.safeParse({ ...full, model: "claude-opus-5-5" }).success).toBe(true);
    expect(SCHEMAS.code.safeParse({ ...full, model: "gpt-9" }).success).toBe(false);
    expect(SCHEMAS.code.safeParse(full).success).toBe(true);
  });

  it("is ready with a Claude key, a speech key, a token and a repository; the model is optional", () => {
    expect(isReady("code", full)).toBe(true);
    expect(missing("code", {})).toEqual(["Claude key", "speech key", "GitHub token", "GitHub repo"]);
  });

  it("keeps the model through a save and a read", async () => {
    const storage = memoryStorage();
    await saveSettings(storage, "code", { ...full, model: "claude-sonnet-5-5" });
    expect((await readSettings(storage, "code")).settings.model).toBe("claude-sonnet-5-5");
  });
});

describe("the Code set-up screen", () => {
  it("says plainly what this version does and does not do", () => {
    expect(setup.intro).toContain("Claude reads and edits your GitHub repository and opens a pull request. Each change waits for your tap. It cannot run commands or tests.");
    expect(setup.sections.map((s) => s.title)).toEqual(["Claude", "Speech-to-text", "GitHub repository"]);
    expect(setup.sections.every((s) => !s.optional && s.test)).toBe(true);
  });

  it("guides to the Anthropic Console and to fine-grained tokens", () => {
    expect(guideFor(claude, {}).href).toBe("https://console.anthropic.com/");
    expect(guideFor(claude, {}).text).toMatch(/claude\.ai subscription login cannot be used/);
    expect(claude.about).toMatch(/your own Claude Console account/);
    const g = guideFor(github, {});
    expect(g.href).toBe("https://github.com/settings/personal-access-tokens");
    expect(g.text).toMatch(/Contents: Read and write/);
    expect(g.text).toMatch(/Pull requests: Read and write/);
  });

  it("starts with Opus and main, and saves and removes each section", () => {
    expect(sectionValues(claude, {})).toEqual({ claudeKey: "", model: "claude-opus-5-5" });
    expect(sectionValues(github, {})).toEqual({ token: "", repo: "", branch: "main" });
    let s = applySection<"code">(claude, {}, { claudeKey: " sk-1 ", model: "claude-sonnet-5-5" });
    s = applySection<"code">(github, s, { token: "ghp_1", repo: "me/app", branch: "main" });
    s = applySection<"code">(speech, s, { provider: "openai", key: "o1" });
    expect(s).toEqual({ claudeKey: "sk-1", model: "claude-sonnet-5-5", github: { token: "ghp_1", repo: "me/app", branch: "main" }, speech: { provider: "openai", key: "o1" } });
    expect(SCHEMAS.code.safeParse(s).success).toBe(true);
    expect(removeSection<"code">(claude, s)).toEqual({ github: s.github, speech: s.speech });
  });

  it("checks the repository name", () => {
    expect(validate(github, { token: "t", repo: "owner/name", branch: "main" })).toEqual({});
    expect(validate(github, { token: "t", repo: "owner", branch: "main" })).toEqual({ repo: "Write it as owner/name." });
    expect(validate(github, { token: "", repo: "a/b", branch: "" })).toMatchObject({ token: "Paste your key.", branch: "Fill this in." });
  });
});

describe("the Test buttons", () => {
  const claudeOk = () => ok({ content: [{ type: "text", text: "Hi" }], stop_reason: "max_tokens", usage: { input_tokens: 8, output_tokens: 1 } });

  it("Claude: one tiny call with one token out, with the chosen model", async () => {
    const f = fakeFetch(() => claudeOk());
    const r = await testClaude({ claudeKey: "sk-x", model: "claude-sonnet-5-5" }, f);
    expect(r).toEqual({ ok: true, message: "Key works. Sonnet 5.5 answered." });
    const body = JSON.parse(f.calls[0]!.body!);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(f.calls[0]!.headers["anthropic-dangerous-direct-browser-access"]).toBe("true");
    expect(body).toMatchObject({ model: "claude-sonnet-5-5", max_tokens: 1 });
  });

  it("Claude: a refused key, no credit, and an empty field", async () => {
    expect(await testClaude({ claudeKey: "sk-x" }, fakeFetch(() => status(401)))).toEqual({ ok: false, message: "Claude key was refused. Check it on your phone." });
    const credit = fakeFetch(() => new Response(JSON.stringify({ error: { message: "Your credit balance is too low" } }), { status: 400 }));
    expect((await testClaude({ claudeKey: "sk-x" }, credit)).message).toMatch(/credits are used up/);
    expect(await testClaude({ claudeKey: " " }, fakeFetch(() => status(500)))).toEqual({ ok: false, message: "Paste your key first." });
  });

  it("Speech: works with a key and says when it is refused", async () => {
    expect(await testCodeSpeech({ provider: "groq", key: "g" }, fakeFetch(() => ok({ text: "" })))).toEqual({ ok: true, message: "Key works." });
    expect((await testCodeSpeech({ provider: "groq", key: "g" }, fakeFetch(() => status(401)))).message).toBe("Speech key was refused. Check it on your phone.");
  });

  describe("GitHub", () => {
    const route = (over: { repo?: () => Response; ref?: () => Response } = {}) =>
      fakeFetch((url) => {
        if (url.includes("/git/ref/")) return over.ref?.() ?? ok({ object: { sha: "abc" } });
        return over.repo?.() ?? ok({ full_name: "me/app", permissions: { push: true } });
      });
    const values = { token: "ghp_x", repo: "me/app", branch: "main" };

    it("reads the repository and the branch, and finds that the token can write", async () => {
      const f = route();
      expect(await testGitHub(values, f)).toEqual({ ok: true, message: "The repository and branch were found, and the token can write." });
      expect(f.calls.map((c) => c.method)).toEqual(["GET", "GET"]);
      expect(f.calls[0]!.headers.Authorization).toBe("Bearer ghp_x");
      expect(f.calls[0]!.url).toBe("https://api.github.com/repos/me/app");
    });

    it.each([
      ["a repository that is missing", { repo: () => status(404) }, "GitHub cannot find me/app, or the token has no access to it. Make the token reach this one repository."],
      ["a refused token", { repo: () => status(401) }, "GitHub refused the token. Check it on your phone."],
      ["a branch that is missing", { ref: () => status(404) }, "The repository was found, but not the branch main."],
      ["a token that cannot write", { repo: () => ok({ full_name: "me/app", permissions: { push: false } }) }, "The repository and branch were found, but the token cannot write. Give it Contents: Read and write, and Pull requests: Read and write."],
      ["no permissions field", { repo: () => ok({ full_name: "me/app" }) }, "The repository and branch were found, but the token cannot write. Give it Contents: Read and write, and Pull requests: Read and write."],
    ])("says plainly: %s", async (_n, over, message) => {
      expect(await testGitHub(values, route(over))).toEqual({ ok: false, message });
    });

    it("checks the fields first, with no call", async () => {
      const f = route();
      expect((await testGitHub({ ...values, token: "" }, f)).message).toBe("Paste your token first.");
      expect((await testGitHub({ ...values, repo: "me" }, f)).message).toBe("Write the repository as owner/name.");
      expect(f.calls).toHaveLength(0);
    });
  });
});

describe("paths and branches", () => {
  it("accepts repository paths and nothing that leaves the repository", () => {
    expect(checkPath(" src/a.ts ")).toEqual({ path: "src/a.ts" });
    expect(checkPath("日本/ü.txt")).toEqual({ path: "日本/ü.txt" });
    for (const bad of ["", "/a", "../a", "a/..", "a//b", "./a", ".git/x", "a/.Git/b", "a\\b", "c:/x", "a\u0007b", "x".repeat(201)]) expect(checkPath(bad), bad).toHaveProperty("why");
  });

  it("knows the workflow paths, in any case", () => {
    expect(isWorkflowPath(".github/workflows/ci.yml")).toBe(true);
    expect(isWorkflowPath(".GitHub/Workflows/x.yml")).toBe(true);
    expect(isWorkflowPath(".github/actions/setup/action.yml")).toBe(true);
    expect(isWorkflowPath(".github/CODEOWNERS")).toBe(false);
    expect(isWorkflowPath("docs/.github/workflows/x")).toBe(false);
  });

  it("names the work branch from the task and a short id", () => {
    expect(workBranch("Fix the login bug, please!", "a1b2c3")).toBe("hud/fix-the-login-bug-please-a1b2c3");
    expect(workBranch("日本語", "a1b2c3")).toBe("hud/task-a1b2c3");
    expect(workBranch("x".repeat(80), "id")).toMatch(/^hud\/x{30}-id$/);
  });

  it("counts the top-level folders for the file map", () => {
    const e = (path: string) => ({ path, mode: "100644", type: "blob", sha: "s" });
    expect(treeOf([e("src/a"), e("src/b/c"), e("docs/x"), e("README.md"), e(".github/w.yml"), e("node_modules/z/y")])).toEqual([
      { name: "docs", files: 1 },
      { name: "src", files: 2 },
    ]);
    const many = Array.from({ length: 20 }, (_, i) => e(`d${String(i).padStart(2, "0")}/f`));
    expect(treeOf(many)).toHaveLength(12);
  });

  it("cuts old tool output from the history, and keeps the latest short outputs", () => {
    const history = [
      { role: "user" as const, content: "ask" },
      { role: "user" as const, content: [{ type: "tool_result", tool_use_id: "1", content: "x".repeat(5000) }, { type: "tool_result", tool_use_id: "2", content: "short" }] },
    ];
    const out = compact(history);
    expect((out[1]!.content as any[])[0].content).toBe(`${"x".repeat(1000)}\n[older output cut]`);
    expect((out[1]!.content as any[])[1].content).toBe("short");
    expect(history[1]!.content as any[]).toHaveLength(2);
    expect((history[1]!.content as any[])[0].content).toHaveLength(5000);
  });
});

describe("error words", () => {
  it("fits the lens, names the service and never holds a key", () => {
    expect(describeCodeError(new ClaudeError(401, "other"), "Claude")).toBe("Claude key was refused. Check it on your phone.");
    expect(describeCodeError(new HttpError(402, "x"), "Claude")).toBe("Claude credits are used up.");
    expect(describeCodeError(new ServiceFailure("GitHub", new TypeError("x")), "Claude")).toBe("No connection to GitHub.");
    expect(describeCodeError(new DOMException("t", "TimeoutError"), "GitHub")).toBe("GitHub did not answer in time.");
    for (const code of [401, 403, 404, 409, 422, 429, 500]) expect(describeCodeError(new HttpError(code, "HTTP from api.github.com"), "GitHub").length).toBeLessThan(120);
  });
});

describe("the double tap", () => {
  const fresh: CodeView = { state: "idle", project: "app", prompt: "", log: [], approval: null, result: "", stats: "", error: "", startedAt: null };
  const t0 = 1_000_000;

  it("a fresh tab at rest opens the exit dialog instead of a new session", () => {
    const action = doubleTapAction(null, 1, fresh, 0, t0);
    expect(action).toEqual({ type: "code_new", tab: 1 });
    expect(isFreshView(fresh)).toBe(true);
    expect(doubleTapExits(fresh, action)).toBe(true);
  });

  it("with no tab on show yet (first run), it opens the exit dialog", () => {
    expect(doubleTapExits(null, doubleTapAction(null, 1, null, 0, t0))).toBe(true);
  });

  it("keeps deny, stop and new session when there is an approval, a run, or a session with content", () => {
    const approval = { id: 4, summary: "s", text: "t" };
    const cases: [CodeView, string | null][] = [
      [{ ...fresh, state: "approval", approval }, "code_decide"],
      [{ ...fresh, state: "working", prompt: "x" }, "code_stop"],
      [{ ...fresh, state: "transcribing" }, "code_stop"],
      [{ ...fresh, state: "done", prompt: "x", result: "r" }, "code_new"],
      [{ ...fresh, state: "idle", prompt: "x" }, "code_new"],
      [{ ...fresh, state: "idle", log: ["› Read a"] }, "code_new"],
      [{ ...fresh, state: "idle", result: "r" }, "code_new"],
      [{ ...fresh, state: "error", error: "bad" }, "code_new"],
      [{ ...fresh, state: "recording" }, null],
    ];
    for (const [view, type] of cases) {
      const target = view.approval ? { tab: 1, id: view.approval.id } : null;
      const action = doubleTapAction(target, 1, view, 0, t0);
      expect(action?.type ?? null, view.state).toBe(type);
      expect(doubleTapExits(view, action), view.state).toBe(false);
    }
  });
});
