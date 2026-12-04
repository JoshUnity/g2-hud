import { afterEach, describe, expect, it, vi } from "vitest";
import { CAP_NOTE, DISCARD_NOTE, MAX_RECORDING_MS, MAX_TURNS } from "../src/core/hackchat";
import { HackViewSchema, type HackView } from "../src/core/protocol";
import { hackosEngine, hasSpeech, NO_SPEECH_NOTE, SLOW_NOTE } from "../src/store/hackos";
import type { Engine } from "../src/store/backend";
import type { SettingsOf } from "../src/store/settings";
import { rig, status } from "./storekit";

type Settings = SettingsOf<"hackos">;
type Call = { url: string; headers: Record<string, string>; body: string | undefined; form: FormData | undefined; signal: AbortSignal | undefined };

const speech = { provider: "groq" as const, key: "GROQ-KEY" };
const openrouter: Settings = { chat: { provider: "openrouter", key: "OR-SECRET-KEY", model: "anthropic/claude-sonnet-5.5" }, speech, userName: "Sam" };
const anthropic: Settings = { chat: { provider: "anthropic", key: "AN-SECRET-KEY", model: "claude-sonnet-5-5" }, speech };

const enc = new TextEncoder();
const sse = (...events: unknown[]): string => events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join("");
const delta = (content: string) => ({ choices: [{ delta: { content } }] });
/** An OpenAI-style answer: the words, a final usage chunk, [DONE]. */
const openAiAnswer = (words: string[], tokens = 7): string => sse(...words.map(delta), { choices: [], usage: { completion_tokens: tokens } }, "[DONE]");
const anthropicAnswer = (words: string[], tokens = 9): string =>
  [
    `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 20, output_tokens: 1 } } })}\n\n`,
    ...words.map((text) => `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })}\n\n`),
    `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: tokens } })}\n\n`,
    `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
  ].join("");

const body = (text: string, code = 200): Response => new Response(text, { status: code });

/** A stream that stays open until the test ends it. It errors when the request is aborted, as a real fetch does. */
function live(signal?: AbortSignal) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  signal?.addEventListener("abort", () => {
    try {
      controller.error(new DOMException("aborted", "AbortError"));
    } catch {
      // Already closed.
    }
  });
  return { response: new Response(stream, { status: 200 }), push: (text: string) => controller.enqueue(enc.encode(text)), end: () => {
      try {
        controller.close();
      } catch {
        // Aborted already.
      }
    },
  };
}

/** A fetch with a route for the chat call and one for the speech call. Every call is recorded. */
function network(routes: { chat?: (call: Call, n: number) => Response | Promise<Response>; speech?: (call: Call) => Response | Promise<Response> }) {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const call: Call = {
      url,
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)),
      body: typeof init?.body === "string" ? init.body : undefined,
      form: init?.body instanceof FormData ? init.body : undefined,
      signal: init?.signal ?? undefined,
    };
    calls.push(call);
    if (url.includes("/audio/transcriptions")) return routes.speech ? routes.speech(call) : body(JSON.stringify({ text: "" }));
    const n = calls.filter((c) => !c.url.includes("/audio/")).length;
    return routes.chat ? routes.chat(call, n) : status(404);
  }) as typeof fetch & { calls: Call[] };
  fn.calls = calls;
  return fn;
}

const chatCalls = (fn: { calls: Call[] }): Call[] => fn.calls.filter((c) => !c.url.includes("/audio/"));
const json = (call: Call): any => JSON.parse(call.body ?? "null");

/** One second of a loud tone as the glasses send it: a speaker byte, then 16 kHz s16le PCM. */
function frame(ms = 1000, amplitude = 6000): Uint8Array {
  const samples = (16 * ms) | 0;
  const out = new Uint8Array(1 + samples * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples; i++) view.setInt16(1 + i * 2, i % 2 === 0 ? amplitude : -amplitude, true);
  return out;
}

const engines: Engine[] = [];
function start(settings: Settings, fetchFn: typeof fetch, now?: () => number) {
  const r = rig(settings, fetchFn, now);
  const engine = hackosEngine(r.ctx);
  engines.push(engine);
  const views = () => r.of("hack").map((m) => m.data);
  const view = (): HackView => views().at(-1)!;
  const send = (m: Parameters<Engine["onMessage"]>[0]) => engine.onMessage(m);
  return { ...r, engine, views, view, send, ask: (text: string) => send({ type: "hack_prompt", text }) };
}

afterEach(() => {
  engines.splice(0).forEach((e) => e.stop());
  vi.useRealTimers();
});

describe("HackOS engine: a typed prompt", () => {
  it("goes thinking, then answering, then done with the stats line (OpenAI-style stream)", async () => {
    const fetchFn = network({ chat: () => body(openAiAnswer(["Hel", "lo ", "Sam."], 3)) });
    const t = start(openrouter, fetchFn);
    expect(t.view()).toMatchObject({ state: "idle", model: "anthropic/claude-sonnet-5.5", prompt: "", answer: "", history: [] });
    t.ask("Say hello");
    expect(t.view()).toMatchObject({ state: "thinking", prompt: "Say hello", answer: "", error: "" });
    expect(t.view().startedAt).not.toBeNull();
    await vi.waitFor(() => expect(t.view().state).toBe("done"));
    const done = t.view();
    expect(done.answer).toBe("Hello Sam.");
    expect(done.stats).toMatch(/^\d\.\d s {2}·\s{2}3 tokens$/);
    expect(done.startedAt).toBeNull();
    expect(done.history).toEqual([{ prompt: "Say hello", answer: "Hello Sam." }]);
    // The states were seen in order, and every view passes the protocol schema.
    const states = t.views().map((v) => v.state);
    expect(states.indexOf("thinking")).toBeLessThan(states.indexOf("answering"));
    expect(states.indexOf("answering")).toBeLessThan(states.indexOf("done"));
    expect(states).not.toContain("waking");
    t.views().forEach((v) => expect(HackViewSchema.safeParse(v).success).toBe(true));
  });

  it("sends the request the provider expects: URL, key header, model, stream, system prompt with the user's name", async () => {
    const fetchFn = network({ chat: () => body(openAiAnswer(["ok"])) });
    const t = start(openrouter, fetchFn);
    t.ask("What time is it?");
    await vi.waitFor(() => expect(t.view().state).toBe("done"));
    const [call] = chatCalls(fetchFn);
    expect(call!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(call!.headers.authorization).toBe("Bearer OR-SECRET-KEY");
    const sent = json(call!);
    expect(sent).toMatchObject({ model: "anthropic/claude-sonnet-5.5", stream: true, stream_options: { include_usage: true } });
    expect(sent.messages[0].role).toBe("system");
    expect(sent.messages[0].content).toContain("Sam's personal assistant");
    expect(sent.messages.at(-1)).toEqual({ role: "user", content: "What time is it?" });
  });

  it.each([
    ["openai", "https://api.openai.com/v1/chat/completions", "max_completion_tokens"],
    ["groq", "https://api.groq.com/openai/v1/chat/completions", "max_tokens"],
  ] as const)("%s uses its own endpoint and token limit name", async (provider, url, limit) => {
    const fetchFn = network({ chat: () => body(openAiAnswer(["ok"])) });
    const t = start({ chat: { provider, key: "K", model: "m" }, speech }, fetchFn);
    t.ask("hi");
    await vi.waitFor(() => expect(t.view().state).toBe("done"));
    expect(chatCalls(fetchFn)[0]!.url).toBe(url);
    expect(Object.keys(json(chatCalls(fetchFn)[0]!))).toContain(limit);
  });

  it("an empty model name falls back to the provider's default, and the view names it", async () => {
    const fetchFn = network({ chat: () => body(openAiAnswer(["ok"])) });
    const t = start({ chat: { provider: "groq", key: "K", model: "" }, speech }, fetchFn);
    expect(t.view().model).toBe("llama-3.3-70b-versatile");
    t.ask("hi");
    await vi.waitFor(() => expect(t.view().state).toBe("done"));
    expect(json(chatCalls(fetchFn)[0]!).model).toBe("llama-3.3-70b-versatile");
  });

  it("Anthropic: its own headers (browser access), a top-level system prompt, and the output token count", async () => {
    const fetchFn = network({ chat: () => body(anthropicAnswer(["Hi ", "there."], 2)) });
    const t = start(anthropic, fetchFn);
    t.ask("Hello");
    await vi.waitFor(() => expect(t.view().state).toBe("done"));
    const [call] = chatCalls(fetchFn);
    expect(call!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(call!.headers).toMatchObject({ "x-api-key": "AN-SECRET-KEY", "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" });
    expect(call!.headers.authorization).toBeUndefined();
    const sent = json(call!);
    expect(sent).toMatchObject({ model: "claude-sonnet-5-5", stream: true });
    expect(sent.max_tokens).toBeGreaterThan(1);
    expect(sent.system).toContain("HackOS");
    expect(sent.messages).toEqual([{ role: "user", content: "Hello" }]);
    expect(t.view()).toMatchObject({ state: "done", answer: "Hi there.", history: [{ prompt: "Hello", answer: "Hi there." }] });
    expect(t.view().stats).toMatch(/ {2}·\s{2}2 tokens$/);
    // The provider reports the count only at the end: no speed samples.
    expect(t.views().every((v) => (v.rate ?? []).length === 0)).toBe(true);
  });

  it("shows speed samples when the service reports token counts during the answer", async () => {
    let at = 1_000_000;
    const now = () => at;
    const chunk = (text: string, tokens: number) => sse({ choices: [{ delta: { content: text } }], usage: { completion_tokens: tokens } });
    const stream = live();
    const fetchFn = network({ chat: () => stream.response });
    const t = start(openrouter, fetchFn, now);
    t.ask("go");
    await vi.waitFor(() => expect(chatCalls(fetchFn)).toHaveLength(1));
    stream.push(chunk("a", 1));
    await vi.waitFor(() => expect(t.view().state).toBe("answering"));
    at += 1000;
    stream.push(chunk("b", 21));
    await vi.waitFor(() => expect(t.view().answer).toBe("ab"), { timeout: 2000 });
    expect(t.view().rate).toEqual([20]);
    stream.push("data: [DONE]\n\n");
    stream.end();
    await vi.waitFor(() => expect(t.view().state).toBe("done"));
  });

  it("keeps the last turns as context and no more than the limit", async () => {
    const fetchFn = network({ chat: () => body(openAiAnswer(["ok"])) });
    const t = start(openrouter, fetchFn);
    for (let i = 1; i <= MAX_TURNS + 2; i++) {
      t.ask(`q${i}`);
      await vi.waitFor(() => expect(t.view().history.at(-1)?.prompt).toBe(`q${i}`));
    }
    expect(t.view().history).toHaveLength(MAX_TURNS);
    expect(t.view().history[0]!.prompt).toBe("q3");
    const last = json(chatCalls(fetchFn).at(-1)!);
    // system + 12 turns (24) + the new message
    expect(last.messages).toHaveLength(1 + MAX_TURNS * 2 + 1);
    expect(last.messages[1]).toEqual({ role: "user", content: "q2" });
  });
});

describe("HackOS engine: stop, new chat, a second prompt", () => {
  it("stop in the middle of an answer keeps the text and says 'stopped'; nothing is added to the history", async () => {
    let stream!: ReturnType<typeof live>;
    const fetchFn = network({ chat: (call) => (stream = live(call.signal)).response });
    const t = start(openrouter, fetchFn);
    t.ask("Tell me a story");
    await vi.waitFor(() => expect(chatCalls(fetchFn)).toHaveLength(1));
    stream.push(sse(delta("Once ")));
    await vi.waitFor(() => expect(t.view().state).toBe("answering"));
    t.send({ type: "hack_stop" });
    expect(t.view()).toMatchObject({ state: "done", answer: "Once ", stats: "stopped", startedAt: null, history: [] });
    expect(chatCalls(fetchFn)[0]!.signal?.aborted).toBe(true);
    // The aborted stream ends later: nothing changes and no error appears.
    await new Promise((r) => setTimeout(r, 30));
    expect(t.view()).toMatchObject({ state: "done", error: "" });
  });

  it("stop before any text goes back to rest and keeps the prompt on show", async () => {
    const fetchFn = network({ chat: (call) => new Promise<Response>((_, reject) => call.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))) });
    const t = start(openrouter, fetchFn);
    t.ask("hello?");
    await vi.waitFor(() => expect(chatCalls(fetchFn)).toHaveLength(1));
    t.send({ type: "hack_stop" });
    expect(t.view()).toMatchObject({ state: "idle", prompt: "hello?", answer: "", stats: "" });
    await new Promise((r) => setTimeout(r, 20));
    expect(t.view().state).toBe("idle");
  });

  it("new chat empties the conversation, and also cancels a running answer", async () => {
    const fetchFn = network({ chat: (call, n) => (n === 1 ? body(openAiAnswer(["one"])) : live(call.signal).response) });
    const t = start(openrouter, fetchFn);
    t.ask("first");
    await vi.waitFor(() => expect(t.view().state).toBe("done"));
    t.send({ type: "hack_new" });
    expect(t.view()).toMatchObject({ state: "idle", prompt: "", answer: "", stats: "", error: "", history: [] });
    t.ask("second");
    await vi.waitFor(() => expect(chatCalls(fetchFn)).toHaveLength(2));
    expect(json(chatCalls(fetchFn)[1]!).messages).toHaveLength(2);
    t.send({ type: "hack_new" });
    expect(t.view()).toMatchObject({ state: "idle", prompt: "", history: [] });
    expect(chatCalls(fetchFn)[1]!.signal?.aborted).toBe(true);
  });

  it("a second prompt replaces the first: the first is aborted, only the second is kept", async () => {
    let first!: ReturnType<typeof live>;
    const fetchFn = network({ chat: (call, n) => (n === 1 ? (first = live(call.signal)).response : body(openAiAnswer(["second answer"]))) });
    const t = start(openrouter, fetchFn);
    t.ask("first question");
    await vi.waitFor(() => expect(chatCalls(fetchFn)).toHaveLength(1));
    first.push(sse(delta("partial")));
    await vi.waitFor(() => expect(t.view().state).toBe("answering"));
    t.ask("second question");
    expect(t.view()).toMatchObject({ state: "thinking", prompt: "second question", answer: "" });
    await vi.waitFor(() => expect(t.view().state).toBe("done"));
    expect(chatCalls(fetchFn)[0]!.signal?.aborted).toBe(true);
    expect(t.view()).toMatchObject({ prompt: "second question", answer: "second answer", history: [{ prompt: "second question", answer: "second answer" }] });
    // The first request's context did not include the first prompt's partial turn.
    expect(json(chatCalls(fetchFn)[1]!).messages).toHaveLength(2);
    // No state of the first run leaks in after the replacement.
    first.end();
    await new Promise((r) => setTimeout(r, 30));
    expect(t.view().answer).toBe("second answer");
  });

  it("stop is ignored when nothing runs", () => {
    const t = start(openrouter, network({}));
    const before = t.views().length;
    t.send({ type: "hack_stop" });
    expect(t.views()).toHaveLength(before);
  });

  it("the engine's stop() aborts the call and sends nothing more", async () => {
    const stream = live();
    const fetchFn = network({ chat: () => stream.response });
    const t = start(openrouter, fetchFn);
    t.ask("hi");
    await vi.waitFor(() => expect(chatCalls(fetchFn)).toHaveLength(1));
    const before = t.views().length;
    t.engine.stop();
    expect(chatCalls(fetchFn)[0]!.signal?.aborted).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(t.views()).toHaveLength(before);
  });
});

describe("HackOS engine: push to talk", () => {
  it("hold, speak, release: recording, transcribing, then the spoken text goes to the model", async () => {
    const fetchFn = network({ speech: () => body(JSON.stringify({ text: " [BLANK_AUDIO] What is the time? " })), chat: () => body(openAiAnswer(["Noon."])) });
    const t = start(openrouter, fetchFn);
    t.send({ type: "hack_ptt", on: true });
    expect(t.view().state).toBe("recording");
    t.engine.onBinary!(frame(600));
    t.engine.onBinary!(frame(600));
    t.send({ type: "hack_ptt", on: false });
    expect(t.view().state).toBe("transcribing");
    await vi.waitFor(() => expect(t.view().state).toBe("done"));
    const audio = fetchFn.calls.find((c) => c.url.includes("/audio/transcriptions"))!;
    expect(audio.url).toBe("https://api.groq.com/openai/v1/audio/transcriptions");
    expect(audio.headers.Authorization).toBe("Bearer GROQ-KEY");
    // Both frames, without the speaker bytes: 1.2 s of 16 kHz s16le plus the 44-byte WAV header.
    const wav = new Uint8Array(await (audio.form!.get("file") as Blob).arrayBuffer());
    expect(wav.length).toBe(44 + 2 * 9600 * 2);
    expect(t.view()).toMatchObject({ prompt: "What is the time?", answer: "Noon." });
    expect(t.views().map((v) => v.state)).toEqual(expect.arrayContaining(["idle", "recording", "transcribing", "thinking", "answering", "done"]));
  });

  it("discard on release throws the audio away: nothing is transcribed or sent", async () => {
    const fetchFn = network({});
    const t = start(openrouter, fetchFn);
    t.send({ type: "hack_ptt", on: true });
    t.engine.onBinary!(frame());
    t.send({ type: "hack_ptt", on: false, discard: true });
    expect(t.view()).toMatchObject({ state: "idle", error: DISCARD_NOTE });
    // A release that comes late does nothing.
    t.send({ type: "hack_ptt", on: false });
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchFn.calls).toHaveLength(0);
    expect(t.view().state).toBe("idle");
  });

  it("a hold that never ends stops after 90 seconds, with its note, and sends nothing", async () => {
    vi.useFakeTimers();
    const fetchFn = network({});
    const t = start(openrouter, fetchFn);
    t.send({ type: "hack_ptt", on: true });
    t.engine.onBinary!(frame());
    await vi.advanceTimersByTimeAsync(MAX_RECORDING_MS - 1);
    expect(t.view().state).toBe("recording");
    await vi.advanceTimersByTimeAsync(1);
    expect(t.view()).toMatchObject({ state: "idle", error: CAP_NOTE });
    expect(CAP_NOTE).toContain("90 seconds");
    t.send({ type: "hack_ptt", on: false });
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchFn.calls).toHaveLength(0);
  });

  it("a press while a hold is open starts over without what it heard", async () => {
    const fetchFn = network({ speech: () => body(JSON.stringify({ text: "second" })), chat: () => body(openAiAnswer(["ok"])) });
    const t = start(openrouter, fetchFn);
    t.send({ type: "hack_ptt", on: true });
    t.engine.onBinary!(frame(2000));
    t.send({ type: "hack_ptt", on: true });
    expect(t.view().state).toBe("recording");
    t.engine.onBinary!(frame(500));
    t.send({ type: "hack_ptt", on: false });
    await vi.waitFor(() => expect(t.view().state).toBe("done"));
    const audio = fetchFn.calls.find((c) => c.url.includes("/audio/"))!;
    const wav = new Uint8Array(await (audio.form!.get("file") as Blob).arrayBuffer());
    expect(wav.length).toBe(44 + 8000 * 2);
  });

  it("silence, a tap, or nothing heard says so and calls no service", async () => {
    const fetchFn = network({});
    const t = start(openrouter, fetchFn);
    for (const heard of [new Uint8Array(0), frame(200), frame(1000, 50)]) {
      t.send({ type: "hack_ptt", on: true });
      if (heard.length) t.engine.onBinary!(heard);
      t.send({ type: "hack_ptt", on: false });
      await vi.waitFor(() => expect(t.view()).toMatchObject({ state: "idle", error: NO_SPEECH_NOTE }));
    }
    expect(fetchFn.calls).toHaveLength(0);
    expect(hasSpeech(frame(1000).subarray(1))).toBe(true);
  });

  it("the service hears nothing: 'Didn't catch that'", async () => {
    const fetchFn = network({ speech: () => body(JSON.stringify({ text: "[BLANK_AUDIO]" })) });
    const t = start(openrouter, fetchFn);
    t.send({ type: "hack_ptt", on: true });
    t.engine.onBinary!(frame());
    t.send({ type: "hack_ptt", on: false });
    await vi.waitFor(() => expect(t.view()).toMatchObject({ state: "idle", error: NO_SPEECH_NOTE }));
    expect(chatCalls(fetchFn)).toHaveLength(0);
  });

  it("a speech key that is refused gives a note about speech, not the chat", async () => {
    const fetchFn = network({ speech: () => status(401) });
    const t = start(openrouter, fetchFn);
    t.send({ type: "hack_ptt", on: true });
    t.engine.onBinary!(frame());
    t.send({ type: "hack_ptt", on: false });
    await vi.waitFor(() => expect(t.view().state).toBe("idle"));
    expect(t.view().error).toBe("Speech key was refused. Check it on your phone.");
    expect(JSON.stringify(t.views())).not.toContain("GROQ-KEY");
  });

  it("a press is refused while an answer runs and while the last hold is transcribed", async () => {
    let finish!: (r: Response) => void;
    const fetchFn = network({ speech: () => new Promise<Response>((r) => (finish = r)), chat: () => body(openAiAnswer(["ok"])) });
    const t = start(openrouter, fetchFn);
    t.send({ type: "hack_ptt", on: true });
    t.engine.onBinary!(frame());
    t.send({ type: "hack_ptt", on: false });
    expect(t.view().state).toBe("transcribing");
    t.send({ type: "hack_ptt", on: true });
    expect(t.view().state).toBe("transcribing");
    finish(body(JSON.stringify({ text: "hello there" })));
    await vi.waitFor(() => expect(t.view().state).toBe("done"));
    // While an answer is on its way, a press is refused as well.
    const stream = live();
    const busy = start(openrouter, network({ chat: () => stream.response }));
    busy.ask("slow");
    busy.send({ type: "hack_ptt", on: true });
    expect(busy.view().state).toBe("thinking");
  });

  it("stop while the speech is transcribed drops it: the text never reaches the model", async () => {
    let finish!: (r: Response) => void;
    const fetchFn = network({ speech: () => new Promise<Response>((r) => (finish = r)), chat: () => body(openAiAnswer(["ok"])) });
    const t = start(openrouter, fetchFn);
    t.send({ type: "hack_ptt", on: true });
    t.engine.onBinary!(frame());
    t.send({ type: "hack_ptt", on: false });
    t.send({ type: "hack_stop" });
    expect(t.view()).toMatchObject({ state: "idle", error: "Cancelled." });
    finish(body(JSON.stringify({ text: "do not send this" })));
    await new Promise((r) => setTimeout(r, 30));
    expect(chatCalls(fetchFn)).toHaveLength(0);
    expect(t.view().state).toBe("idle");
  });

  it("audio that arrives with no hold open is ignored", () => {
    const t = start(openrouter, network({}));
    t.engine.onBinary!(frame());
    t.send({ type: "hack_ptt", on: false });
    expect(t.view().state).toBe("idle");
  });
});

describe("HackOS engine: errors", () => {
  const cases: [string, () => Response | Promise<Response>, string][] = [
    ["a wrong key", () => status(401), "Chat key was refused. Check it on your phone."],
    ["a key without rights", () => status(403), "Chat key was refused. Check it on your phone."],
    ["no credit", () => status(402), "Chat credits are used up."],
    ["a rate limit", () => status(429, { "retry-after": "20" }), "Chat is rate limited. Wait a moment, then ask again."],
    ["an unknown model (404)", () => status(404), 'Model "anthropic/claude-sonnet-5.5" was not found. Check the name on your phone.'],
    ["an unknown model (400)", () => new Response('{"error":{"message":"not a valid model ID"}}', { status: 400 }), 'Model "anthropic/claude-sonnet-5.5" was not found. Check the name on your phone.'],
    ["another bad request", () => new Response('{"error":{"message":"messages too long"}}', { status: 400 }), "Chat had an error (HTTP 400)."],
    ["a server error", () => status(503), "Chat had an error (HTTP 503)."],
    ["a lost connection", () => Promise.reject(new TypeError("Failed to fetch")), "No connection to chat."],
  ];
  it.each(cases)("%s ends in the error state with plain text and no key", async (_name, answer, text) => {
    const t = start(openrouter, network({ chat: answer }));
    t.ask("hi");
    await vi.waitFor(() => expect(t.view().state).toBe("error"));
    expect(t.view()).toMatchObject({ error: text, startedAt: null, answer: "", history: [] });
    expect(JSON.stringify(t.views())).not.toContain("OR-SECRET-KEY");
  });

  it("Anthropic errors read the same way", async () => {
    const t = start(anthropic, network({ chat: () => new Response('{"type":"error","error":{"type":"not_found_error","message":"model: x"}}', { status: 404 }) }));
    t.ask("hi");
    await vi.waitFor(() => expect(t.view().state).toBe("error"));
    expect(t.view().error).toBe('Model "claude-sonnet-5-5" was not found. Check the name on your phone.');
    expect(JSON.stringify(t.views())).not.toContain("AN-SECRET-KEY");
  });

  it("after an error the next prompt works", async () => {
    const t = start(openrouter, network({ chat: (_c, n) => (n === 1 ? status(429) : body(openAiAnswer(["fine"]))) }));
    t.ask("one");
    await vi.waitFor(() => expect(t.view().state).toBe("error"));
    t.ask("two");
    await vi.waitFor(() => expect(t.view().state).toBe("done"));
    expect(t.view()).toMatchObject({ error: "", answer: "fine" });
  });

  it("an error inside the stream, or an answer with no text, is an error too", async () => {
    const inStream = start(openrouter, network({ chat: () => body(sse({ error: { message: "upstream failed", code: 502 } })) }));
    inStream.ask("hi");
    await vi.waitFor(() => expect(inStream.view().state).toBe("error"));
    expect(inStream.view().error).toBe("Chat stopped with an error. Ask again.");
    const empty = start(openrouter, network({ chat: () => body("data: [DONE]\n\n") }));
    empty.ask("hi");
    await vi.waitFor(() => expect(empty.view().state).toBe("error"));
    expect(empty.view().error).toBe("The model returned no text. Ask again.");
    const anth = start(anthropic, network({ chat: () => body(`event: error\ndata: ${JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } })}\n\n`) }));
    anth.ask("hi");
    await vi.waitFor(() => expect(anth.view().state).toBe("error"));
    expect(anth.view().error).toBe("Chat stopped with an error. Ask again.");
  });

  it("a service that does not know stream_options gets the plain request", async () => {
    const fetchFn = network({ chat: (call) => (json(call).stream_options ? new Response('{"error":{"message":"Unknown parameter: stream_options"}}', { status: 400 }) : body(openAiAnswer(["ok"]))) });
    const t = start(openrouter, fetchFn);
    t.ask("hi");
    await vi.waitFor(() => expect(t.view().state).toBe("done"));
    expect(chatCalls(fetchFn)).toHaveLength(2);
    expect(json(chatCalls(fetchFn)[1]!).stream_options).toBeUndefined();
  });

  it("no reply for a minute is an error, and the call is cancelled", async () => {
    vi.useFakeTimers();
    const fetchFn = network({ chat: (call) => new Promise<Response>((_, reject) => call.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))) });
    const t = start(openrouter, fetchFn);
    t.ask("hi");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.view()).toMatchObject({ state: "error", error: SLOW_NOTE });
    expect(chatCalls(fetchFn)[0]!.signal?.aborted).toBe(true);
  });

  it("an answer that stalls part way is an error that keeps nothing in the history", async () => {
    vi.useFakeTimers();
    const stream = live();
    const fetchFn = network({ chat: () => stream.response });
    const t = start(openrouter, fetchFn);
    t.ask("hi");
    await vi.advanceTimersByTimeAsync(10);
    stream.push(sse(delta("half")));
    await vi.advanceTimersByTimeAsync(10);
    expect(t.view().state).toBe("answering");
    await vi.advanceTimersByTimeAsync(46_000);
    expect(t.view()).toMatchObject({ state: "error", error: "The model stopped answering part way. Ask again.", history: [] });
  });

  it("with no chat key the engine is off and says what to do", () => {
    const t = start({ speech }, network({}));
    expect(t.view()).toMatchObject({ state: "off", error: "Open HackOS on your phone to finish set-up." });
    t.ask("hi");
    t.send({ type: "hack_ptt", on: true });
    expect(t.view().state).toBe("off");
  });
});
