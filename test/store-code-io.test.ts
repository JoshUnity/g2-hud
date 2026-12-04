import { afterEach, describe, expect, it, vi } from "vitest";
import { CAP_NOTE, DISCARD_NOTE, MAX_RECORDING_MS } from "../src/core/codekit";
import { CLAUDE_KEY, codeRig, say, SPEECH_KEY, TOKEN, use, world, type WorldOptions } from "./codeworld";

const FILES = { "src/a.ts": "export const a = 1;\n" };
afterEach(() => vi.useRealTimers());

/** 16-bit mono audio at 16 kHz with the speaker byte first, `seconds` long. */
const frame = (seconds: number, speaker = 1): Uint8Array => {
  const f = new Uint8Array(1 + Math.round(seconds * 32_000));
  f[0] = speaker;
  f.fill(7, 1);
  return f;
};
const speechCalls = (w: ReturnType<typeof world>) => w.calls.filter((c) => c.url.endsWith("/audio/transcriptions"));

describe("push-to-talk", () => {
  it("records, transcribes and runs the instruction", async () => {
    const w = world({ files: FILES, transcript: "Fix the constant", claude: [say("Fixed.")] });
    const r = codeRig(w);
    r.send({ type: "code_ptt", tab: 1, on: true });
    expect(r.view().state).toBe("recording");
    r.engine.onBinary!(frame(1));
    r.engine.onBinary!(frame(1, 2));
    r.send({ type: "code_ptt", tab: 1, on: false });
    expect(r.view().state).toBe("transcribing");
    await r.waitState("done");
    expect(r.states()).toEqual(["idle", "recording", "transcribing", "working", "done"]);
    expect(r.view()).toMatchObject({ prompt: "Fix the constant", result: "Fixed." });
    expect(speechCalls(w)).toHaveLength(1);
    const form = speechCalls(w)[0]!;
    expect(form.headers.Authorization).toBe(`Bearer ${SPEECH_KEY}`);
    expect(w.claudeBodies[0]!.messages[0]).toEqual({ role: "user", content: "Fix the constant" });
  });

  it("a discard on release throws the audio away and runs nothing", async () => {
    const w = world({ files: FILES, transcript: "x", claude: [] });
    const r = codeRig(w);
    r.send({ type: "code_ptt", tab: 1, on: true });
    r.engine.onBinary!(frame(1));
    r.send({ type: "code_ptt", tab: 1, on: false, discard: true });
    expect(r.view()).toMatchObject({ state: "idle", error: DISCARD_NOTE });
    // A later release has nothing to send.
    r.send({ type: "code_ptt", tab: 1, on: false });
    await new Promise((done) => setTimeout(done, 20));
    expect(speechCalls(w)).toHaveLength(0);
    expect(r.view().state).toBe("idle");
  });

  it("drops a recording whose release never comes, after 90 seconds", async () => {
    vi.useFakeTimers();
    const w = world({ files: FILES, claude: [] });
    const r = codeRig(w);
    r.send({ type: "code_ptt", tab: 1, on: true });
    r.engine.onBinary!(frame(1));
    await vi.advanceTimersByTimeAsync(MAX_RECORDING_MS - 1);
    expect(r.view().state).toBe("recording");
    await vi.advanceTimersByTimeAsync(1);
    expect(r.view()).toMatchObject({ state: "idle", error: CAP_NOTE });
    r.send({ type: "code_ptt", tab: 1, on: false });
    await vi.advanceTimersByTimeAsync(50);
    expect(speechCalls(w)).toHaveLength(0);
  });

  it("says it did not catch silence, an empty transcript, or a very short sound, and sends nothing for the short one", async () => {
    const empty = world({ files: FILES, transcript: "", claude: [] });
    const r = codeRig(empty);
    r.send({ type: "code_ptt", tab: 1, on: true });
    r.engine.onBinary!(frame(1));
    r.send({ type: "code_ptt", tab: 1, on: false });
    await vi.waitFor(() => expect(r.view().error).toBe("Didn't catch that. Hold and speak again."));
    expect(r.view().state).toBe("idle");

    const short = world({ files: FILES, transcript: "hi", claude: [] });
    const s = codeRig(short);
    s.send({ type: "code_ptt", tab: 1, on: true });
    s.engine.onBinary!(frame(0.1));
    s.send({ type: "code_ptt", tab: 1, on: false });
    await vi.waitFor(() => expect(s.view().error).toBe("Didn't catch that. Hold and speak again."));
    expect(speechCalls(short)).toHaveLength(0);
  });

  it("ignores audio that arrives when no hold is open, and a press for an unknown tab", async () => {
    const w = world({ files: FILES, claude: [] });
    const r = codeRig(w);
    r.engine.onBinary!(frame(1));
    r.send({ type: "code_ptt", tab: 9, on: true });
    expect(r.view().state).toBe("idle");
  });

  it("a press while a recording is open starts over without what it heard", async () => {
    const w = world({ files: FILES, transcript: "second", claude: [say("ok")] });
    const r = codeRig(w);
    r.send({ type: "code_ptt", tab: 1, on: true });
    r.engine.onBinary!(frame(2));
    r.send({ type: "code_ptt", tab: 1, on: true });
    r.engine.onBinary!(frame(0.5));
    r.send({ type: "code_ptt", tab: 1, on: false });
    await r.waitState("done");
    expect(speechCalls(w)).toHaveLength(1);
  });

  it("a stop while the speech is transcribed cancels it", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => (release = done));
    const w = world({ files: FILES, claude: [] });
    const r = codeRig({ ...w, fetch: (async (input: any, init: any) => (String(input).endsWith("/transcriptions") ? (await gate, new Response(JSON.stringify({ text: "late" }))) : w.fetch(input, init))) as typeof fetch } as typeof w);
    r.send({ type: "code_ptt", tab: 1, on: true });
    r.engine.onBinary!(frame(1));
    r.send({ type: "code_ptt", tab: 1, on: false });
    expect(r.view().state).toBe("transcribing");
    r.send({ type: "code_stop", tab: 1 });
    expect(r.view()).toMatchObject({ state: "idle", error: "Cancelled." });
    release();
    await new Promise((done) => setTimeout(done, 30));
    expect(r.view().state).toBe("idle");
    expect(w.claudeBodies).toHaveLength(0);
  });

  it("shows a refused speech key in plain words", async () => {
    const w = world({ files: FILES, claude: [], speech: () => new Response("no", { status: 401 }) });
    const r = codeRig(w);
    r.send({ type: "code_ptt", tab: 1, on: true });
    r.engine.onBinary!(frame(1));
    r.send({ type: "code_ptt", tab: 1, on: false });
    await vi.waitFor(() => expect(r.view().error).toBe("Speech key was refused. Check it on your phone."));
    expect(JSON.stringify(r.raw)).not.toContain(SPEECH_KEY);
  });

  it("a typed prompt works with no speech at all", async () => {
    const w = world({ files: FILES, claude: [say("ok")] });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "typed" });
    await r.waitState("done");
    expect(speechCalls(w)).toHaveLength(0);
  });
});

describe("errors in plain words", () => {
  const body = (message: string) => new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } }), { status: 400 });
  async function failing(opts: WorldOptions) {
    const w = world({ files: FILES, ...opts });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.waitState("error");
    return r;
  }

  it.each([
    ["a wrong Claude key", new Response("{}", { status: 401 }), "Claude key was refused. Check it on your phone."],
    ["no credit", body("Your credit balance is too low to access the Anthropic API."), "Claude credits are used up. Add credit in the Anthropic Console."],
    ["a rate limit", new Response("{}", { status: 429 }), "Claude is busy (rate limit). Try again in a minute."],
    ["an overloaded service", new Response("{}", { status: 529 }), "Claude is overloaded. Try again soon."],
    ["an unknown model", new Response("{}", { status: 404 }), "Claude does not know this model. Pick another on your phone."],
    ["a bad request", body("max_tokens is too large"), "Claude refused the request (HTTP 400)."],
  ])("Claude: %s", async (_name, response, text) => {
    const r = await failing({ claude: [response] });
    expect(r.view()).toMatchObject({ state: "error", error: text, approval: null });
  });

  it("Claude: an answer this app cannot read", async () => {
    const r = await failing({ claude: [new Response(JSON.stringify({ nonsense: true }), { status: 200 })] });
    expect(r.view().error).toBe("Claude sent an answer this app cannot read.");
  });

  it("Claude: no connection", async () => {
    const w = world({ files: FILES });
    const r = codeRig({ ...w, fetch: (async (input: any, init: any) => {
      if (String(input).includes("anthropic")) throw new TypeError("Failed to fetch");
      return w.fetch(input, init);
    }) as typeof fetch } as typeof w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.waitState("error");
    expect(r.view().error).toBe("No connection to Claude.");
  });

  it.each([
    ["a refused token", () => new Response("{}", { status: 401 }), "GitHub refused the token. Check it on your phone."],
    ["a token with no access", () => new Response("{}", { status: 403 }), "GitHub token has no access to this repository, or lacks a permission. Check it on your phone."],
    ["a rate limit", () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } }), "GitHub rate limit reached. Try again later."],
    ["a missing repository", () => new Response("{}", { status: 404 }), "GitHub cannot find the repository or the branch, or the token cannot see it."],
    ["a server error", () => new Response("{}", { status: 502 }), "GitHub had an error (HTTP 502)."],
  ])("GitHub when the task starts: %s", async (_name, response, text) => {
    const r = await failing({ claude: [], github: (_m, path) => (path.startsWith("/git/ref/") ? response() : undefined) });
    expect(r.view().error).toBe(text);
  });

  it("GitHub: a refused write ends the task with a plain error and says where the work is", async () => {
    const edit = (old: string, to: string) => use("edit_file", { path: "src/a.ts", old_string: old, new_string: to });
    let puts = 0;
    const w = world({
      files: { "src/a.ts": "a = 1\nb = 2\n" },
      claude: [edit("a = 1", "a = 2"), edit("b = 2", "b = 3")],
      github: (m, path) => (m === "PUT" && path.startsWith("/contents/") && ++puts === 2 ? new Response("{}", { status: 403 }) : undefined),
    });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.allow();
    await r.allow();
    await r.waitState("error");
    expect(r.view().error).toBe("GitHub token has no access to this repository, or lacks a permission. Check it on your phone. Changes are on branch hud/x-abc123. No pull request was opened.");
  });

  it.each([409, 422])("GitHub: a %s on a write goes back to Claude, and the task goes on", async (code) => {
    let puts = 0;
    const w = world({
      files: FILES,
      claude: [use("edit_file", { path: "src/a.ts", old_string: "a = 1", new_string: "a = 2" }), say("Will retry later.")],
      github: (m, path) => (m === "PUT" && path.startsWith("/contents/") && ++puts === 1 ? new Response("{}", { status: code }) : undefined),
    });
    const r = codeRig(w);
    r.send({ type: "code_prompt", tab: 1, text: "x" });
    await r.allow();
    await r.waitState("done");
    const result = w.claudeBodies.at(-1)!.messages.at(-1)!.content[0];
    expect(result.is_error).toBe(true);
    expect(result.content).toMatch(/changed since it was read/);
    expect(r.view().result).toBe("Will retry later.");
  });

  it("never shows a key or a token in an error", async () => {
    const r = await failing({ claude: [new Response("{}", { status: 401 })] });
    const all = JSON.stringify(r.raw);
    for (const secret of [CLAUDE_KEY, TOKEN, SPEECH_KEY]) expect(all).not.toContain(secret);
  });
});

describe("the Code engine in a page with no Node", () => {
  it("loads, and its pieces run, with no process and no Buffer", async () => {
    vi.resetModules();
    vi.stubGlobal("process", undefined);
    vi.stubGlobal("Buffer", undefined);
    try {
      // Everything is loaded with both gone, as in a WebView. (The fake network of the other tests needs Node's own
      // Buffer, so whole tasks run with it.)
      const { createCodeEngine } = await import("../src/store/code");
      const tools = await import("../src/store/codetools");
      const { toBase64, fromBase64 } = await import("../src/store/github");
      const { compact } = await import("../src/store/codeagent");
      const { describeCodeError } = await import("../src/store/codeerrors");
      const { SETTINGS } = await import("./codeworld");
      expect(new TextDecoder().decode(fromBase64(toBase64("Café ☕ 日本 🎉")))).toBe("Café ☕ 日本 🎉");
      expect(fromBase64(toBase64("x".repeat(100_000)))).toHaveLength(100_000);
      expect(tools.decodeText(new Uint8Array([104, 105]))).toEqual({ text: "hi" });
      expect(tools.workBranch("Fix it", tools.randomId())).toMatch(/^hud\/fix-it-[0-9a-f]{6}$/);
      expect(tools.checkPath("src/a.ts")).toEqual({ path: "src/a.ts" });
      expect(compact([])).toEqual([]);
      expect(describeCodeError(new TypeError("x"), "GitHub")).toBe("No connection to GitHub.");
      const messages: string[] = [];
      const engine = createCodeEngine()({ settings: SETTINGS, fetch: (async () => Promise.reject(new TypeError("offline"))) as typeof fetch, now: () => 1, emit: (m) => void messages.push(m.type) });
      expect(messages).toEqual(["code"]);
      engine.stop();
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
