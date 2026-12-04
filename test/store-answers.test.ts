import { describe, expect, it, vi } from "vitest";
import { createAnswersEngine } from "../src/store/answers";
import type { Engine } from "../src/store/backend";
import { memoryNoteCache } from "../src/store/vaultscan";
import { GITHUB, SETTINGS, bodyOf, claudeError, clock, speak, sse, systemText, types, userText, services, type Services } from "./answerskit";
import { rig } from "./storekit";

const make = (settings: object, over: Services = {}, extra: { now?: () => number } = {}) => {
  const svc = services(over);
  const r = rig(settings as never, svc.fetch, extra.now);
  const engine: Engine = createAnswersEngine({ cache: memoryNoteCache, audioGapMs: 5 })(r.ctx);
  return { ...svc, ...r, engine };
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("a spoken question", () => {
  it("goes audio, utterance, thinking, then the answer in pieces, in this order", async () => {
    const t = make(SETTINGS, { speech: ["What does it cost per seat?"], claude: () => sse(["- It is ", "forty dollars ", "per seat."]) });
    speak(t.engine, "other");
    await vi.waitFor(() => expect(types(t.messages)).toContain("answer_done"));
    expect(types(t.messages)).toEqual(["status", "utterance", "thinking", "answer_start", "answer_delta", "answer_delta", "answer_delta", "answer_done"]);
    expect(t.messages[0]).toEqual({ type: "status", text: "Listening…" });
    expect(t.messages[1]).toEqual({ type: "utterance", text: "What does it cost per seat?", speaker: "other" });
    expect(t.of("answer_start")[0]).toEqual({ type: "answer_start", id: 1, question: "What does it cost per seat?" });
    expect(t.of("answer_delta").map((m) => m.text).join("")).toBe("- It is forty dollars per seat.");
    t.engine.stop();
  });

  it("calls Claude from the page with the key, the browser header, the user's name and context", async () => {
    const t = make(SETTINGS, { speech: ["What does it cost per seat?"], claude: () => sse(["- Forty."]) });
    speak(t.engine);
    await vi.waitFor(() => expect(t.of("answer_done")).toHaveLength(1));
    const call = t.questions()[0]!;
    expect(call.headers["x-api-key"]).toBe("sk-ant-good");
    expect(call.headers["anthropic-dangerous-direct-browser-access"]).toBe("true");
    expect(call.headers["anthropic-version"]).toBe("2023-06-01");
    expect(bodyOf(call).model).toBe("claude-opus-5-5");
    expect(bodyOf(call).stream).toBe(true);
    expect(systemText(call)).toContain("worn by Josh");
    expect(systemText(call)).toContain("I run a small design studio in Utrecht.");
    expect(systemText(call)).not.toContain("<vault_notes>");
    expect(userText(call)).toContain("<transcript>\nThem: What does it cost per seat?\n</transcript>");
    // The speech call carries the speech key, the audio and no Claude key.
    const speech = t.speechCalls()[0]!;
    expect(speech.headers.Authorization).toBe("Bearer gsk-good");
    expect(JSON.stringify(t.calls.filter((c) => c !== speech).map((c) => c.headers))).not.toContain("gsk-good");
    t.engine.stop();
  });

  it("says 'the wearer' and has no background text when the user left them empty", async () => {
    const t = make({ claudeKey: "k", speech: SETTINGS.speech }, { speech: ["What does it cost per seat?"], claude: () => sse(["- x"]) });
    speak(t.engine);
    await vi.waitFor(() => expect(t.of("answer_done")).toHaveLength(1));
    expect(systemText(t.questions()[0]!)).toContain("worn by the wearer");
    expect(systemText(t.questions()[0]!)).toContain("(no background notes provided)");
    t.engine.stop();
  });

  it("sends answer_none when the line is not a question", async () => {
    const t = make(SETTINGS, { speech: ["Okay, that makes sense to me."], claude: () => sse(["NONE"]) });
    speak(t.engine);
    await vi.waitFor(() => expect(t.of("answer_none")).toHaveLength(1));
    expect(types(t.messages)).toEqual(["status", "utterance", "thinking", "answer_none"]);
    t.engine.stop();
  });

  it("holds back the first letters, so 'None of them' is an answer and 'NONE' is not", async () => {
    const t = make(SETTINGS, { speech: ["Which of those would you pick?"], claude: () => sse(["NO", "NE of them, really."]) });
    speak(t.engine);
    await vi.waitFor(() => expect(t.of("answer_none")).toHaveLength(1));
    expect(t.of("answer_start")).toHaveLength(0);
    t.engine.stop();
  });

  it("does not ask Claude about a short spoken line or the wearer's own words", async () => {
    const t = make(SETTINGS, { speech: ["Thanks, bye", "What would you do about it?"] });
    speak(t.engine, "other");
    await vi.waitFor(() => expect(t.of("utterance")).toHaveLength(1));
    speak(t.engine, "self");
    await vi.waitFor(() => expect(t.of("utterance")).toHaveLength(2));
    await settle();
    expect(t.of("thinking")).toHaveLength(0);
    expect(t.questions()).toHaveLength(0);
    t.engine.stop();
  });

  it("ignores binary frames that are too short", () => {
    const t = make(SETTINGS);
    t.engine.onBinary?.(new Uint8Array([1, 0]));
    expect(t.messages.map((m) => m.type)).toEqual(["status"]);
    t.engine.stop();
  });
});

describe("a typed question", () => {
  it("is answered however short, as 'Them', and 'reset' forgets the conversation", async () => {
    const t = make(SETTINGS, { claude: () => sse(["- Yes."]) });
    t.engine.onMessage({ type: "ask", text: "Why?" });
    await vi.waitFor(() => expect(t.of("answer_done")).toHaveLength(1));
    expect(t.of("utterance")[0]).toEqual({ type: "utterance", text: "Why?", speaker: "other" });
    t.engine.onMessage({ type: "ask", text: "And how?" });
    await vi.waitFor(() => expect(t.of("answer_done")).toHaveLength(2));
    expect(userText(t.questions()[1]!)).toContain("Them: Why?\nThem: And how?");
    t.engine.onMessage({ type: "reset" });
    t.engine.onMessage({ type: "ask", text: "Fresh start?" });
    await vi.waitFor(() => expect(t.of("answer_done")).toHaveLength(3));
    expect(userText(t.questions()[2]!)).toContain("<transcript>\nThem: Fresh start?\n</transcript>");
    t.engine.stop();
  });

  it("lets a newer question replace an older answer that is still streaming", async () => {
    let first!: ReadableStreamDefaultController<Uint8Array>;
    let firstCancelled = false;
    const enc = new TextEncoder();
    const piece = (text: string) => enc.encode(`event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })}\n\n`);
    const t = make(SETTINGS, {
      claude: (_call, n) =>
        n === 0
          ? new Response(new ReadableStream<Uint8Array>({ start: (c) => void (first = c), cancel: () => void (firstCancelled = true) }), { headers: { "content-type": "text/event-stream" } })
          : sse(["- New answer."]),
    });
    t.engine.onMessage({ type: "ask", text: "What does the old one cost?" });
    await vi.waitFor(() => expect(first).toBeDefined());
    first.enqueue(piece("- Old "));
    await vi.waitFor(() => expect(t.of("answer_start")).toHaveLength(1));

    t.engine.onMessage({ type: "ask", text: "What does the new one cost?" });
    await vi.waitFor(() => expect(t.of("answer_done")).toHaveLength(1));
    expect(t.of("answer_start").map((m) => m.id)).toEqual([1, 2]);
    // The old stream goes on talking: nothing of it reaches the page any more.
    first.enqueue(piece("still talking"));
    await settle();
    expect(t.of("answer_delta").map((m) => `${m.id}:${m.text}`)).toEqual(["1:- Old ", "2:- New answer."]);
    expect(t.of("answer_done").map((m) => m.id)).toEqual([2]);
    expect(firstCancelled).toBe(true);
    t.engine.stop();
  });

  it("stays in 'thinking' while an older line waits, and says answer_none only when all have decided", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => void (release = resolve));
    const t = make(SETTINGS, { claude: async (_c, n) => (n === 0 ? (await gate, sse(["NONE"])) : sse(["NONE"])) });
    t.engine.onMessage({ type: "ask", text: "First one here?" });
    t.engine.onMessage({ type: "ask", text: "Second one here?" });
    await settle();
    expect(t.of("answer_none")).toHaveLength(0);
    release();
    await vi.waitFor(() => expect(t.of("answer_none")).toHaveLength(1));
    // The line that decided last carries the message, as on the server.
    expect(t.of("answer_none")[0]!.id).toBe(1);
    t.engine.stop();
  });

  it("reports a refusal and still finishes the answer", async () => {
    const t = make(SETTINGS, { claude: () => sse(["- Partial."], "refusal") });
    t.engine.onMessage({ type: "ask", text: "Something odd?" });
    await vi.waitFor(() => expect(t.of("answer_done")).toHaveLength(1));
    expect(t.of("error")[0]).toEqual({ type: "error", message: "Claude declined to answer this one." });
    t.engine.stop();
  });
});

describe("errors in plain words", () => {
  const ask = async (claude: Services["claude"]) => {
    const t = make(SETTINGS, { claude });
    t.engine.onMessage({ type: "ask", text: "Question here?" });
    await vi.waitFor(() => expect(t.of("error")).toHaveLength(1));
    t.engine.stop();
    return t;
  };

  it("a wrong Claude key", async () => {
    const t = await ask(() => claudeError(401, "authentication_error", "invalid x-api-key"));
    expect(t.of("error")[0]!.message).toBe("Claude key was refused. Check it on your phone.");
  });

  it("no credit, which Anthropic sends as a 400", async () => {
    const t = await ask(() => claudeError(400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API."));
    expect(t.of("error")[0]!.message).toBe("Claude credits are used up.");
  });

  it("a rate limit, and a busy service", async () => {
    expect((await ask(() => claudeError(429, "rate_limit_error"))).of("error")[0]!.message).toBe("Claude rate limit reached. Try again soon.");
    expect((await ask(() => claudeError(529, "overloaded_error"))).of("error")[0]!.message).toBe("Claude is busy. Try again soon.");
  });

  it("no network", async () => {
    const t = await ask(() => {
      throw new TypeError("Failed to fetch");
    });
    expect(t.of("error")[0]!.message).toBe("No connection to Claude.");
  });

  it("an error in the middle of a stream", async () => {
    const t = await ask(
      () => new Response('event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n', { headers: { "content-type": "text/event-stream" } }),
    );
    expect(t.of("error")[0]!.message).toBe("Claude is busy. Try again soon.");
  });

  it("never holds a key", async () => {
    const t = await ask(() => claudeError(401, "authentication_error", "invalid key sk-ant-good"));
    expect(JSON.stringify(t.messages)).not.toContain("sk-ant-good");
  });

  it("a wrong speech key is told once, and a working key clears it", async () => {
    const t = make(SETTINGS, { speech: [new Response("no", { status: 401 }), new Response("no", { status: 401 }), "Thanks a lot"] });
    speak(t.engine);
    await vi.waitFor(() => expect(t.of("error")).toHaveLength(1));
    expect(t.of("error")[0]!.message).toBe("Speech key was refused. Check it on your phone.");
    speak(t.engine);
    await vi.waitFor(() => expect(t.speechCalls()).toHaveLength(2));
    await settle();
    expect(t.of("error")).toHaveLength(1);
    speak(t.engine);
    await vi.waitFor(() => expect(t.of("utterance")).toHaveLength(1));
    expect(t.of("status").map((m) => m.text)).toEqual(["Listening…", "Listening…"]);
    expect(JSON.stringify(t.messages)).not.toContain("gsk-good");
    t.engine.stop();
  });

  it("starts safely with no keys and says where to go", () => {
    const t = make({});
    expect(t.messages).toEqual([{ type: "error", message: "Open Answers on your phone to finish set-up." }]);
    t.engine.stop();
  });
});

describe("with no notes vault", () => {
  it("sends no graph and makes no GitHub call, and 'save meeting' says how to connect one", async () => {
    const t = make({ ...SETTINGS, vault: { kind: "none" } }, { speech: ["What does it cost per seat?"], claude: () => sse(["- x"]) });
    speak(t.engine);
    await vi.waitFor(() => expect(t.of("answer_done")).toHaveLength(1));
    t.engine.onMessage({ type: "end_meeting" });
    await vi.waitFor(() => expect(t.of("status")).toHaveLength(2));
    expect(t.of("status")[1]).toEqual({ type: "status", text: "Connect a notes vault on your phone to save meetings." });
    expect(t.of("vault_graph")).toHaveLength(0);
    expect(t.of("recall")).toHaveLength(0);
    expect(t.github()).toHaveLength(0);
    expect(t.summaries()).toHaveLength(0);
    t.engine.stop();
  });
});

describe("the clock", () => {
  it("uses the engine's clock for the time sent with a question", async () => {
    const c = clock();
    const t = make(SETTINGS, { claude: () => sse(["- x"]) }, { now: c.now });
    t.engine.onMessage({ type: "ask", text: "What day is it?" });
    await vi.waitFor(() => expect(t.of("answer_done")).toHaveLength(1));
    expect(userText(t.questions()[0]!)).toMatch(/^Current time: Wednesday, 25 November 2026 at 14:05/);
    t.engine.stop();
  });
});

describe("the settings of the vault", () => {
  it("tells the wearer that recall needs a name", async () => {
    const t = make({ ...SETTINGS, userName: undefined, vault: GITHUB }, { repo: { files: {} } });
    expect(t.of("status").map((m) => m.text)).toContain("Add your name on your phone to use notes recall.");
    t.engine.stop();
  });
});
