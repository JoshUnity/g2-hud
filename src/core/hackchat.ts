import { z } from "zod";

/**
 * The pure part of HackOS's chat: the prompt, the turn limit, the stream parser, the speed samples and the stats line.
 * The Mac server (server/hackos.ts) and the store engine (src/store/hackos.ts) both import it, so the two builds
 * answer the same way. Nothing here touches the network, the clock, `process` or `Buffer`.
 */

/** A hold that lasts this long is thrown away: its release was lost. Above the page's own limit (MAX_HOLD_MS). */
export const MAX_RECORDING_MS = 90_000;
export const DISCARD_NOTE = "Recording stopped. Nothing was sent. Hold and speak again.";
export const CAP_NOTE = `Recording stopped after ${MAX_RECORDING_MS / 1000} seconds. Nothing was sent. Hold and speak again.`;
/** Turns kept as context for the next message. */
export const MAX_TURNS = 12;
/** Streaming text reaches the screens at most this often. */
export const PUSH_MS = 120;

export type Turn = { prompt: string; answer: string };
export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

const RULES = (name: string): string => `Rules:
- Answer in plain text, at most 80 words, unless ${name} asks for more detail or for code. The glasses show six short lines at a time.
- Lead with the direct answer. No preamble, no headings, no markdown other than "- " for short lists.
- Spoken messages arrive as speech-to-text. Read past small transcription mistakes; if a message makes no sense, ask one short question.
- If you do not know something, say so in one line. Never invent facts.`;

/** The Mac server's prompt: an open-weight model on a GPU the user rents. */
export function systemPrompt(now: Date, userName: string): string {
  return `You are HackOS, ${userName}'s personal assistant. You are an open-weight model on a GPU server that ${userName} rents and controls, not on the Mac or the glasses. ${userName} talks to you by voice through smart glasses and types to you in a terminal on a Mac.

${RULES(userName)}

Current time: ${now.toString()}`;
}

/** The store build's prompt: a hosted model the user chose, reached from the phone. The rules are the same. */
export function storeSystemPrompt(now: Date, userName: string): string {
  return `You are HackOS, ${userName}'s personal assistant. You are a hosted model that ${userName} chose and pays for. ${userName} talks to you by voice through smart glasses.

${RULES(userName)}

Current time: ${now.toString()}`;
}

/** The request messages: system prompt, the kept turns, then the new message. */
export function chatMessages(system: string, history: Turn[], prompt: string): ChatMessage[] {
  return [
    { role: "system", content: system },
    ...history.slice(-MAX_TURNS).flatMap((t): ChatMessage[] => [
      { role: "user", content: t.prompt },
      { role: "assistant", content: t.answer },
    ]),
    { role: "user", content: prompt },
  ];
}

const ChunkSchema = z.object({
  choices: z.array(z.object({ delta: z.object({ content: z.string().nullish() }).optional() })),
  /** The backend's own token count so far. vLLM sends it in every chunk with `continuous_usage_stats`; Ollama only at the end. */
  usage: z.object({ completion_tokens: z.number().int().min(0) }).nullish(),
});

export type Parsed = { deltas: string[]; completionTokens: number[]; done: boolean; rest: string };

/** Reads the complete lines of an OpenAI-style event stream; `rest` is the unfinished tail. */
export function parseSse(buffer: string): Parsed {
  const lines = buffer.split("\n");
  const rest = lines.pop() ?? "";
  const deltas: string[] = [];
  /** `usage.completion_tokens` of each chunk that reports it, in order. */
  const completionTokens: number[] = [];
  let done = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (data === "[DONE]") {
      done = true;
      continue;
    }
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      continue; // a keep-alive or a line this client does not know
    }
    const parsed = ChunkSchema.safeParse(json);
    const text = parsed.success ? parsed.data.choices[0]?.delta?.content : null;
    if (text) deltas.push(text);
    const used = parsed.success ? parsed.data.usage?.completion_tokens : undefined;
    if (used !== undefined) completionTokens.push(used);
  }
  return { deltas, completionTokens, done, rest };
}

/**
 * The stats line under a finished answer: the generation time (first token to last, not the wait for the GPU)
 * and the backend's own count of generated tokens, e.g. "2.1 s  ·  96 tokens". A backend that reports no count
 * gives the time only; words are never shown as tokens.
 */
export function answerStats(ms: number, tokens: number | null): string {
  const time = `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
  return tokens === null ? time : `${time}  ·  ${tokens} ${tokens === 1 ? "token" : "tokens"}`;
}

/** The speed samples, at most this many (the lens draws 22 bars). Each is tokens per second from the backend's own counts. */
export const RATE_SAMPLES = 22;
const RATE_WINDOW_MS = 1000;

/**
 * Follows one answer stream: the speed samples for the lens, from the token counts the backend reports during the
 * stream (never from chunks): the growth of `completion_tokens` between two reports at least RATE_WINDOW_MS apart.
 * A backend that reports a count only at the end gives no sample, so the lens shows no speed.
 * The generation time runs from the first token to the last, and the count is the last one reported.
 */
export class StreamMeter {
  /** Tokens per second, oldest first. */
  readonly rate: number[] = [];
  private lastTokens: number | null = null;
  private lastAt: number;
  private firstTokenAt: number | null = null;
  private lastTokenAt = 0;
  private reportedTokens: number | null = null;

  constructor(now: number) {
    this.lastAt = now;
  }

  /** One parsed chunk, read at `now` (ms). */
  add(chunk: Pick<Parsed, "deltas" | "completionTokens">, now: number): void {
    const reported = chunk.completionTokens.at(-1);
    if (reported !== undefined) this.reportedTokens = reported;
    if (chunk.deltas.length > 0) {
      this.firstTokenAt ??= now;
      this.lastTokenAt = now;
    }
    if (reported === undefined) return;
    if (this.lastTokens === null) {
      this.lastTokens = reported;
      this.lastAt = now;
    } else if (now - this.lastAt >= RATE_WINDOW_MS) {
      if (reported > this.lastTokens) {
        this.rate.push(((reported - this.lastTokens) * 1000) / (now - this.lastAt));
        if (this.rate.length > RATE_SAMPLES) this.rate.shift();
      }
      this.lastTokens = reported;
      this.lastAt = now;
    }
  }

  get tokens(): number | null {
    return this.reportedTokens;
  }

  get generatedMs(): number {
    return this.firstTokenAt === null ? 0 : this.lastTokenAt - this.firstTokenAt;
  }
}
