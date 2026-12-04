import { describe, expect, it } from "vitest";
import { StreamMeter, answerStats } from "../src/core/hackchat";
import { atRestAndEmpty } from "../src/hackos/view";
import type { HackView } from "../src/core/protocol";
import { CHAT_SERVICES, parseAnthropicStream, parseChatStream } from "../src/store/chat";
import { SETUPS } from "../src/store/setup/apps";
import { applySection, effectiveValues, guideFor, hasSaved, sectionValues, validate, type Section } from "../src/store/setup/model";
import { testHackosChat, testHackosSpeech } from "../src/store/setup/tests";
import { SCHEMAS, isReady, missing } from "../src/store/settings";
import { fakeFetch, ok, status } from "./storekit";

const [chat, speech, about] = SETUPS.hackos!.sections as [Section, Section, Section];

describe("HackOS set-up sections", () => {
  it("has the chat model, speech and name sections, in that order", () => {
    expect(SETUPS.hackos!.sections.map((s) => s.title)).toEqual(["Chat model", "Speech-to-text", "About you"]);
    expect(chat.optional).toBeFalsy();
    expect(speech.optional).toBeFalsy();
    expect(about.optional).toBe(true);
    expect(chat.test).toBeTypeOf("function");
    expect(speech.test).toBeTypeOf("function");
  });

  it("starts on Anthropic with its default model, and the model follows the service", () => {
    expect(sectionValues(chat, {})).toEqual({ provider: "anthropic", key: "", model: "" });
    expect(effectiveValues(chat, sectionValues(chat, {}), {})).toEqual({ provider: "anthropic", key: "", model: "claude-sonnet-5-5" });
    const saved = sectionValues(chat, { chat: { provider: "anthropic", key: "k", model: "claude-sonnet-5-5" } });
    // A new service: the saved model of the old one is not carried over.
    expect(effectiveValues(chat, saved, { provider: "openrouter" }).model).toBe("anthropic/claude-sonnet-5.5");
    expect(effectiveValues(chat, saved, { provider: "openai" }).model).toBe("gpt-6-luna");
    expect(effectiveValues(chat, saved, { provider: "groq" }).model).toBe("llama-3.3-70b-versatile");
    // The same service keeps the saved model, and a typed model always wins.
    const custom = sectionValues(chat, { chat: { provider: "groq", key: "k", model: "openai/gpt-oss-120b" } });
    expect(effectiveValues(chat, custom, {}).model).toBe("openai/gpt-oss-120b");
    expect(effectiveValues(chat, custom, { provider: "openai" }).model).toBe("gpt-6-luna");
    expect(effectiveValues(chat, custom, { provider: "openai", model: "gpt-6.2-sol" }).model).toBe("gpt-6.2-sol");
  });

  it("saves the chosen values in the shape the settings schema accepts", () => {
    const values = effectiveValues(chat, sectionValues(chat, {}), { provider: "groq", key: " gsk-1 " });
    const saved = applySection<"hackos">(chat, {}, values);
    expect(saved).toEqual({ chat: { provider: "groq", key: "gsk-1", model: "llama-3.3-70b-versatile" } });
    const all = applySection<"hackos">(about, applySection<"hackos">(speech, saved, { provider: "groq", key: "gsk-1" }), { userName: "Sam" });
    expect(SCHEMAS.hackos.safeParse(all).success).toBe(true);
    expect(isReady("hackos", all)).toBe(true);
    expect(missing("hackos", saved)).toEqual(["speech key"]);
    expect(applySection<"hackos">(about, all, { userName: "" })).not.toHaveProperty("userName");
  });

  it("needs a key; the name is free", () => {
    expect(validate(chat, { provider: "openai", key: "", model: "gpt-6-luna" })).toEqual({ key: "Paste your key." });
    expect(validate(about, { userName: "" })).toEqual({});
    expect(hasSaved(about, { userName: "Sam" })).toBe(true);
  });

  it("the guide follows the service: where to get the key, and who pays", () => {
    const guides = (["anthropic", "openrouter", "openai", "groq"] as const).map((provider) => guideFor(chat, { provider }));
    expect(guides.map((g) => g.href)).toEqual([
      "https://console.anthropic.com/settings/keys",
      "https://openrouter.ai/keys",
      "https://platform.openai.com/api-keys",
      "https://console.groq.com/keys",
    ]);
    guides.forEach((g) => expect(g.text).toMatch(/account pays|pays for/i));
    expect(guideFor(speech, { provider: "openai" }).href).toBe("https://platform.openai.com/api-keys");
    expect(guideFor(about, {}).text).toBe("");
    expect(speech.fields.find((f) => f.id === "key")!.help).toMatch(/Groq key can serve both chat and speech/);
  });

  it("uses model ids that were checked against the services' own lists", () => {
    expect(Object.fromEntries(Object.entries(CHAT_SERVICES).map(([k, v]) => [k, v.defaultModel]))).toEqual({
      anthropic: "claude-sonnet-5-5",
      openrouter: "anthropic/claude-sonnet-5.5",
      openai: "gpt-6-luna",
      groq: "llama-3.3-70b-versatile",
    });
  });
});

describe("the Test buttons", () => {
  it("chat: one tiny call (1 token, no stream), then 'Key works.'", async () => {
    const fetchFn = fakeFetch(() => ok({ choices: [{ message: { content: "H" } }] }));
    expect(await testHackosChat({ provider: "openrouter", key: "OR-KEY", model: "" }, fetchFn)).toEqual({ ok: true, message: "Key works." });
    const [call] = fetchFn.calls;
    expect(call!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(JSON.parse(call!.body!)).toMatchObject({ model: "anthropic/claude-sonnet-5.5", max_tokens: 1 });
    expect(JSON.parse(call!.body!).stream).toBeUndefined();
  });

  it("chat on Anthropic and OpenAI uses their own request shape", async () => {
    const a = fakeFetch(() => ok({ content: [] }));
    await testHackosChat({ provider: "anthropic", key: "AN-KEY", model: "claude-sonnet-5-5" }, a);
    expect(a.calls[0]!.headers["anthropic-dangerous-direct-browser-access"]).toBe("true");
    expect(JSON.parse(a.calls[0]!.body!)).toMatchObject({ max_tokens: 1, messages: [{ role: "user" }] });
    const o = fakeFetch(() => ok({}));
    await testHackosChat({ provider: "openai", key: "OA-KEY", model: "gpt-6-luna" }, o);
    expect(JSON.parse(o.calls[0]!.body!).max_completion_tokens).toBe(1);
  });

  it.each([
    [401, "Chat key was refused. Check it on your phone."],
    [402, "Chat credits are used up."],
    [429, "Chat is rate limited. Wait a moment, then ask again."],
    [404, 'Model "nope-1" was not found. Check the name on your phone.'],
  ])("chat: HTTP %i is a plain sentence without the key", async (code, message) => {
    const result = await testHackosChat({ provider: "groq", key: "SECRET-KEY", model: "nope-1" }, fakeFetch(() => status(code)));
    expect(result).toEqual({ ok: false, message });
    expect(result.message).not.toContain("SECRET-KEY");
  });

  it("chat: an unknown model that comes as 400, a lost connection, and a missing key", async () => {
    expect((await testHackosChat({ provider: "openrouter", key: "k", model: "x/y" }, fakeFetch(() => new Response('{"error":{"message":"x/y is not a valid model ID"}}', { status: 400 })))).message).toBe(
      'Model "x/y" was not found. Check the name on your phone.',
    );
    const down = (async () => Promise.reject(new TypeError("Failed to fetch"))) as unknown as typeof fetch;
    expect((await testHackosChat({ provider: "openai", key: "k", model: "m" }, down)).message).toBe("No connection to chat.");
    expect(await testHackosChat({ provider: "openai", key: "  ", model: "m" }, fakeFetch(() => ok({})))).toEqual({ ok: false, message: "Paste your key first." });
  });

  it("speech: a clip of silence to the service of the user's choice", async () => {
    const fetchFn = fakeFetch(() => ok({ text: "" }));
    expect(await testHackosSpeech({ provider: "groq", key: "G-KEY" }, fetchFn)).toEqual({ ok: true, message: "Key works." });
    expect(fetchFn.calls[0]!.url).toBe("https://api.groq.com/openai/v1/audio/transcriptions");
    const bad = await testHackosSpeech({ provider: "openai", key: "O-KEY" }, fakeFetch(() => status(401)));
    expect(bad).toEqual({ ok: false, message: "Speech key was refused. Check it on your phone." });
    expect(await testHackosSpeech({ provider: "groq", key: "" }, fetchFn)).toEqual({ ok: false, message: "Paste your key first." });
  });
});

describe("stream parsing", () => {
  it("Anthropic: text deltas, the final token count, the stop, an error event; the unfinished tail stays", () => {
    const text = (t: string) => `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: t } })}\n\n`;
    const parsed = parseAnthropicStream(
      `event: ping\ndata: {"type":"ping"}\n\n${text("Hi")}event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "hm" } })}\n\n` +
        `data: ${JSON.stringify({ type: "message_delta", usage: { output_tokens: 12 } })}\n\ndata: {"type":"message_stop"}\n\ndata: {"type":"con`,
    );
    expect(parsed).toMatchObject({ deltas: ["Hi"], completionTokens: [12], done: true, failed: false, rest: 'data: {"type":"con' });
    expect(parseAnthropicStream('data: {"type":"error","error":{"message":"x"}}\n').failed).toBe(true);
  });

  it("OpenAI-style: the shared parser, plus an error event", () => {
    expect(parseChatStream("openai", 'data: {"choices":[{"delta":{"content":"a"}}]}\n\ndata: [DONE]\n\n')).toMatchObject({ deltas: ["a"], done: true, failed: false });
    expect(parseChatStream("groq", 'data: {"error":{"message":"x"}}\n\n').failed).toBe(true);
    // An ordinary chunk that mentions "error" in its text is not an error event.
    expect(parseChatStream("groq", 'data: {"choices":[{"delta":{"content":"an \\"error\\""}}]}\n\n').failed).toBe(false);
  });
});

describe("the stream meter (shared with the Mac server)", () => {
  it("samples tokens per second from the service's own counts, and times first token to last", () => {
    const m = new StreamMeter(0);
    m.add({ deltas: ["a"], completionTokens: [1] }, 100);
    m.add({ deltas: ["b"], completionTokens: [11] }, 600); // under a second since the last sample: none yet
    m.add({ deltas: ["c"], completionTokens: [41] }, 1100);
    expect(m.rate).toEqual([40]);
    expect(m.tokens).toBe(41);
    expect(m.generatedMs).toBe(1000);
    expect(answerStats(m.generatedMs, m.tokens)).toBe("1.0 s  ·  41 tokens");
    expect(new StreamMeter(0).generatedMs).toBe(0);
    expect(answerStats(2100, null)).toBe("2.1 s");
  });
});

describe("a double tap at rest", () => {
  const base: HackView = { state: "idle", model: "m", prompt: "", answer: "", stats: "", error: "", startedAt: null, history: [] };
  it("opens the exit dialog only when nothing is on show and nothing runs", () => {
    expect(atRestAndEmpty(base)).toBe(true);
    expect(atRestAndEmpty({ ...base, state: "off", error: "Set up" })).toBe(true);
    expect(atRestAndEmpty(null)).toBe(true);
    expect(atRestAndEmpty({ ...base, history: [{ prompt: "a", answer: "b" }] })).toBe(false);
    expect(atRestAndEmpty({ ...base, prompt: "a" })).toBe(false);
    expect(atRestAndEmpty({ ...base, answer: "a" })).toBe(false);
    for (const state of ["recording", "transcribing", "waking", "thinking", "answering", "done", "error"] as const) expect(atRestAndEmpty({ ...base, state })).toBe(false);
  });
});
