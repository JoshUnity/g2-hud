import { speakerCode, type Speaker } from "../src/core/protocol";
import type { Engine } from "../src/store/backend";
import type { Call } from "./openkit";
import { fakeFetch, ok, status } from "./openkit";
import { fakeRepo, type RepoOptions } from "./githubkit";

export const SETTINGS = {
  claudeKey: "sk-ant-good",
  speech: { provider: "groq" as const, key: "gsk-good" },
  userName: "Josh",
  context: "I run a small design studio in Utrecht.",
};

export const GITHUB = { kind: "github" as const, token: "ghp-good", repo: "me/notes", branch: "main", meetingsFolder: "Meetings", recallFolders: ["People", "Meetings", "Projects"] };

const SPEECH_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
const CLAUDE_URL = "https://api.anthropic.com/v1/messages";

/** 100 ms of 16 kHz audio: a loud tone or silence. */
export function frame(loud: boolean, ms = 100): Uint8Array {
  const samples = (16 * ms);
  const pcm = new Uint8Array(samples * 2);
  const view = new DataView(pcm.buffer);
  if (loud) for (let i = 0; i < samples; i++) view.setInt16(i * 2, Math.round(8000 * Math.sin(i / 5)), true);
  return pcm;
}

/** One utterance as the page sends it: speaker byte, then PCM. Half a second of speech, then silence that ends it. */
export function speak(engine: Engine, speaker: Speaker = "other"): void {
  const send = (loud: boolean): void => {
    const pcm = frame(loud);
    const out = new Uint8Array(pcm.length + 1);
    out[0] = speakerCode(speaker);
    out.set(pcm, 1);
    engine.onBinary?.(out);
  };
  for (let i = 0; i < 6; i++) send(true);
  for (let i = 0; i < 8; i++) send(false);
}

const encoder = new TextEncoder();
const event = (type: string, data: object): string => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

/** A Messages event stream of these text pieces. */
export function sse(parts: string[], stop = "end_turn"): Response {
  const body =
    event("message_start", { message: { id: "m", usage: {} } }) +
    event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) +
    parts.map((text) => event("content_block_delta", { index: 0, delta: { type: "text_delta", text } })).join("") +
    event("content_block_stop", { index: 0 }) +
    event("message_delta", { delta: { stop_reason: stop }, usage: {} }) +
    event("message_stop", {});
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

export const claudeError = (code: number, type: string, message = "x"): Response => new Response(JSON.stringify({ type: "error", error: { type, message } }), { status: code });

/** A summary reply, as Claude's structured output sends it. */
export const summaryReply = (title = "Pricing call with Sarah"): Response =>
  ok({
    stop_reason: "end_turn",
    content: [
      {
        type: "text",
        text: JSON.stringify({ title, summary: "Josh and Sarah talked about pricing.", decisions: ["Keep the yearly price"], action_items: [{ owner: "Me", task: "Send the sheet" }], people: ["Sarah Chen"], topics: ["pricing"] }),
      },
    ],
  });

export type Body = { model?: string; system?: { text: string }[] | string; messages?: { content: string }[]; output_config?: { format?: unknown }; stream?: boolean };
export const bodyOf = (call: Call): Body => JSON.parse(call.body ?? "{}") as Body;
export const isSummary = (call: Call): boolean => Boolean(bodyOf(call).output_config?.format);
export const userText = (call: Call): string => bodyOf(call).messages?.[0]?.content ?? "";
export const systemText = (call: Call): string => {
  const system = bodyOf(call).system;
  return typeof system === "string" ? system : (system?.[0]?.text ?? "");
};

export type Services = {
  /** What each call to the speech service returns, in order; the last one repeats. A Response is sent as it is. */
  speech?: (string | Response)[];
  /** The reply to a question call. Default: the answer is "NONE". */
  claude?: (call: Call, n: number) => Response | Promise<Response>;
  summary?: () => Response;
  repo?: RepoOptions | false;
};

/** The three services of Answers in one fake fetch, with the calls recorded. */
export function services(over: Services = {}) {
  let speechCalls = 0;
  let claudeCalls = 0;
  const repo = over.repo === false || over.repo === undefined ? null : fakeRepo(over.repo);
  const fetchFn = fakeFetch((url, call) => {
    if (url === SPEECH_URL) {
      const list = over.speech ?? [""];
      const next = list[Math.min(speechCalls++, list.length - 1)]!;
      return typeof next === "string" ? ok({ text: next }) : next;
    }
    if (url === CLAUDE_URL) {
      if (isSummary(call)) return over.summary?.() ?? summaryReply();
      return over.claude?.(call, claudeCalls++) ?? sse(["NONE"]);
    }
    if (url.startsWith("https://api.github.com/") && repo) return repo.route(url, call);
    return status(404);
  });
  return {
    fetch: fetchFn,
    repo,
    calls: fetchFn.calls,
    questions: () => fetchFn.calls.filter((c) => c.url === CLAUDE_URL && !isSummary(c)),
    summaries: () => fetchFn.calls.filter((c) => c.url === CLAUDE_URL && isSummary(c)),
    speechCalls: () => fetchFn.calls.filter((c) => c.url === SPEECH_URL),
    github: () => fetchFn.calls.filter((c) => c.url.startsWith("https://api.github.com/")),
  };
}

/** A clock that only moves when told to. Starts at 25 Nov 2026, 14:05 local time. */
export function clock(): { now: () => number; advance(ms: number): void } {
  let t = new Date(2026, 10, 25, 14, 5, 0).getTime();
  return { now: () => t, advance: (ms) => void (t += ms) };
}

export const types = (messages: { type: string }[]): string[] => messages.map((m) => m.type);
