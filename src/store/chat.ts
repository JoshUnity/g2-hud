import { z } from "zod";
import { HttpError, retryAfterMs, type Fetch } from "../../server/open/http";
import { parseSse, type ChatMessage, type Parsed } from "../core/hackchat";
import { describeError } from "./errors";

/**
 * The chat models of the store build. The page calls the provider the user chose, with the user's key, and reads the
 * answer as it streams. Three providers speak the OpenAI chat API (OpenRouter, OpenAI, Groq); Anthropic has its own.
 * Nothing here puts a key in an error: a failed call is an `HttpError` that names only the host.
 */

export type ChatProvider = "anthropic" | "openrouter" | "openai" | "groq";
export const CHAT_PROVIDER_IDS = ["anthropic", "openrouter", "openai", "groq"] as const satisfies readonly ChatProvider[];

type Service = {
  name: string;
  url: string;
  /** A current chat model of the service (checked on 2026-11-26; see the report). */
  defaultModel: string;
};

export const CHAT_SERVICES: Record<ChatProvider, Service> = {
  anthropic: { name: "Anthropic", url: "https://api.anthropic.com/v1/messages", defaultModel: "claude-sonnet-5-5" },
  openrouter: { name: "OpenRouter", url: "https://openrouter.ai/api/v1/chat/completions", defaultModel: "anthropic/claude-sonnet-5.5" },
  openai: { name: "OpenAI", url: "https://api.openai.com/v1/chat/completions", defaultModel: "gpt-6-luna" },
  groq: { name: "Groq", url: "https://api.groq.com/openai/v1/chat/completions", defaultModel: "llama-3.3-70b-versatile" },
};

export const isChatProvider = (v: unknown): v is ChatProvider => typeof v === "string" && (CHAT_PROVIDER_IDS as readonly string[]).includes(v);
export const defaultModel = (provider: ChatProvider): string => CHAT_SERVICES[provider].defaultModel;

/** The answer is capped by the prompt (80 words); this only stops a runaway. Anthropic requires a cap. */
const ANSWER_TOKENS = 2048;
const ANTHROPIC_VERSION = "2023-06-01";

export type ChatTarget = { provider: ChatProvider; key: string; model: string };
type Options = { signal?: AbortSignal; /** A tiny call that only proves the key and the model. */ probe?: boolean; plainUsage?: boolean };

/** The request for one call. `probe` asks for 1 token and no stream. */
export function chatRequest(target: ChatTarget, messages: ChatMessage[], options: Options = {}): { url: string; init: RequestInit } {
  const { provider, key, model } = target;
  const probe = options.probe === true;
  const url = CHAT_SERVICES[provider].url;
  if (provider === "anthropic") {
    const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const body = {
      model,
      max_tokens: probe ? 1 : ANSWER_TOKENS,
      ...(system ? { system } : {}),
      messages: messages.filter((m) => m.role !== "system"),
      ...(probe ? {} : { stream: true }),
    };
    return {
      url,
      init: {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": key,
          "anthropic-version": ANTHROPIC_VERSION,
          // Anthropic refuses a call that comes from a browser page without this header.
          "anthropic-dangerous-direct-browser-access": "true",
        },
        body: JSON.stringify(body),
        signal: options.signal,
      },
    };
  }
  const limit = provider === "openai" ? { max_completion_tokens: probe ? 1 : ANSWER_TOKENS } : { max_tokens: probe ? 1 : ANSWER_TOKENS };
  const body = {
    model,
    messages,
    ...limit,
    ...(probe ? {} : { stream: true, ...(options.plainUsage ? {} : { stream_options: { include_usage: true } }) }),
  };
  return {
    url,
    init: { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify(body), signal: options.signal },
  };
}

/** An `HttpError` that also keeps the start of the answer body, to tell a bad model from another 400. Never shown. */
export class ChatHttpError extends HttpError {
  constructor(
    status: number,
    host: string,
    readonly detail: string,
    retryAfter?: number,
  ) {
    super(status, `HTTP ${status} from ${host}`, retryAfter);
    this.name = "ChatHttpError";
  }
}

/** Sends the call; returns the answer on 2xx and throws `ChatHttpError` on any other status. */
export async function callChat(fetchFn: Fetch, target: ChatTarget, messages: ChatMessage[], options: Options = {}): Promise<Response> {
  const { url, init } = chatRequest(target, messages, options);
  const res = await fetchFn(url, init);
  if (res.ok) return res;
  const detail = (await res.text().catch(() => "")).slice(0, 300);
  // A service that does not know `stream_options` gets the plain request (the server build does the same).
  if (!options.plainUsage && !options.probe && res.status >= 400 && res.status < 500 && /stream_options/i.test(detail)) {
    return callChat(fetchFn, target, messages, { ...options, plainUsage: true });
  }
  throw new ChatHttpError(res.status, new URL(url).host, detail, retryAfterMs(res.headers.get("retry-after")));
}

// ---- Reading the stream ---------------------------------------------------------------

const AnthropicEvent = z.object({
  type: z.string(),
  delta: z.object({ type: z.string().optional(), text: z.string().optional() }).optional(),
  usage: z.object({ output_tokens: z.number().int().min(0).optional() }).optional(),
  error: z.object({ message: z.string().optional() }).optional(),
});

export type ChatChunk = Parsed & {
  /** The service stopped the answer with an error inside the stream. */
  failed: boolean;
};

/** Reads the complete lines of an Anthropic event stream; `rest` is the unfinished tail. Same shape as `parseSse`. */
export function parseAnthropicStream(buffer: string): ChatChunk {
  const lines = buffer.split("\n");
  const rest = lines.pop() ?? "";
  const deltas: string[] = [];
  const completionTokens: number[] = [];
  let done = false;
  let failed = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line.startsWith("data:")) continue;
    let json: unknown;
    try {
      json = JSON.parse(line.slice(5).trim());
    } catch {
      continue;
    }
    const event = AnthropicEvent.safeParse(json);
    if (!event.success) continue;
    const e = event.data;
    if (e.type === "content_block_delta" && e.delta?.type === "text_delta" && e.delta.text) deltas.push(e.delta.text);
    else if (e.type === "message_delta" && e.usage?.output_tokens !== undefined) completionTokens.push(e.usage.output_tokens);
    else if (e.type === "message_stop") done = true;
    else if (e.type === "error") failed = true;
  }
  return { deltas, completionTokens, done, rest, failed };
}

const ErrorEvent = z.object({ error: z.object({}).passthrough() });

/** An OpenAI-style stream, plus a check for an `{"error": ...}` event (OpenRouter sends one when a model fails mid-answer). */
export function parseOpenAiStream(buffer: string): ChatChunk {
  const parsed = parseSse(buffer);
  let failed = false;
  for (const raw of buffer.split("\n").slice(0, -1)) {
    const line = raw.trim();
    if (!line.startsWith("data:") || !line.includes('"error"')) continue;
    try {
      if (ErrorEvent.safeParse(JSON.parse(line.slice(5).trim())).success) failed = true;
    } catch {
      // Not JSON: parseSse skipped it too.
    }
  }
  return { ...parsed, failed };
}

export const parseChatStream = (provider: ChatProvider, buffer: string): ChatChunk => (provider === "anthropic" ? parseAnthropicStream(buffer) : parseOpenAiStream(buffer));

// ---- Plain words for a failure ---------------------------------------------------------------

/** Short enough for the lens. `model` is named when the service does not know it. */
export function chatErrorText(error: unknown, model: string): string {
  if (error instanceof HttpError) {
    const detail = error instanceof ChatHttpError ? error.detail : "";
    const name = model.length > 36 ? `${model.slice(0, 35)}…` : model;
    if (error.status === 429) return "Chat is rate limited. Wait a moment, then ask again.";
    if (error.status === 404 || (error.status === 400 && /model/i.test(detail))) return `Model "${name}" was not found. Check the name on your phone.`;
  }
  return describeError(error, "Chat");
}

/** One tiny call (1 token, no stream). Resolves when the key and the model work; throws like `callChat`. */
export async function probeChat(fetchFn: Fetch, target: ChatTarget): Promise<void> {
  const res = await callChat(fetchFn, target, [{ role: "user", content: "Hi" }], { probe: true, signal: AbortSignal.timeout(20_000) });
  await res.body?.cancel().catch(() => undefined);
}
