import { z } from "zod";
import { HttpError, retryAfterMs, type Fetch } from "../../server/open/http";
import { NoneGate } from "../../server/gate";
import { SummarySchema, summarySystem, summaryUser } from "../../server/summaryspec";
import type { MeetingSummary, NoteLine } from "../../server/notes";
import { describeError } from "./errors";

/**
 * Claude for the store build: the Messages API called from the page with the user's own key, with `fetch` and
 * no SDK (the SDK is large, and a fake `fetch` is all a test needs). Same model, prompt, "NONE" gate and
 * streaming rules as the Mac server (`server/answer.ts`, `server/summarize.ts`).
 *
 * A browser may call the API only with the header `anthropic-dangerous-direct-browser-access`. The key goes to
 * api.anthropic.com and nowhere else. Error texts name the service, never the key.
 */

export const CLAUDE_URL = "https://api.anthropic.com/v1/messages";
export const CLAUDE_MODEL = "claude-opus-5-5";
/** The API's own defaults for the server's two requests: see the SDK calls in server/answer.ts and server/summarize.ts. */
const EFFORT = "low";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
/** An answer that has not started after this long counts as failed. */
export const ANSWER_TIMEOUT_MS = 60_000;
export const SUMMARY_TIMEOUT_MS = 120_000;

/** What went wrong at Claude, with the HTTP status (or the one an in-stream error stands for). */
export class ClaudeError extends HttpError {
  constructor(
    status: number,
    readonly kind: string,
    retry?: number,
  ) {
    super(status, `HTTP ${status} from api.anthropic.com (${kind})`, retry);
    this.name = "ClaudeError";
  }
}

const ErrorBody = z.object({ error: z.object({ type: z.string(), message: z.string().optional() }) });

/** The statuses that Anthropic's error types stand for, for an error that arrives inside a stream. */
const KIND_STATUS: Record<string, number> = {
  authentication_error: 401,
  billing_error: 402,
  permission_error: 403,
  rate_limit_error: 429,
  overloaded_error: 529,
};

function headers(key: string, beta = false): Record<string, string> {
  return {
    "x-api-key": key,
    "anthropic-version": "2023-06-01",
    // Without this header the API refuses a call that comes from a browser.
    "anthropic-dangerous-direct-browser-access": "true",
    "content-type": "application/json",
    ...(beta ? { "anthropic-beta": FALLBACK_BETA } : {}),
  };
}

async function post(fetchFn: Fetch, key: string, body: object, beta: boolean, signal: AbortSignal): Promise<Response> {
  const res = await fetchFn(CLAUDE_URL, { method: "POST", headers: headers(key, beta), body: JSON.stringify(body), signal });
  if (res.ok) return res;
  let kind = "error";
  let detail = "";
  try {
    const parsed = ErrorBody.parse(await res.json());
    kind = parsed.error.type;
    detail = parsed.error.message ?? "";
  } catch {
    // No readable body: the status says enough.
  }
  // An empty balance comes as a 400 "invalid_request_error".
  const billing = res.status === 402 || (res.status === 400 && /credit balance/i.test(detail));
  throw new ClaudeError(billing ? 402 : res.status, billing ? "billing_error" : kind, retryAfterMs(res.headers.get("retry-after")));
}

// ---- Streaming ------------------------------------------------------------------

const Event = z.object({ type: z.string() }).loose();
const TextDelta = z.object({ type: z.literal("content_block_delta"), delta: z.object({ type: z.string(), text: z.string().optional() }) });
const MessageDelta = z.object({ type: z.literal("message_delta"), delta: z.object({ stop_reason: z.string().nullable().optional() }) });
const StreamError = z.object({ type: z.literal("error"), error: z.object({ type: z.string() }) });

type StreamEvent = { kind: "text"; text: string } | { kind: "stop"; reason: string | null };

/** The text pieces and the stop reason of a Messages event stream (server-sent events). */
async function* events(res: Response): AsyncGenerator<StreamEvent> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const parse = (block: string): StreamEvent | null => {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) return null;
    const event = Event.parse(JSON.parse(data));
    const text = TextDelta.safeParse(event);
    if (text.success) return text.data.delta.type === "text_delta" && text.data.delta.text ? { kind: "text", text: text.data.delta.text } : null;
    const stop = MessageDelta.safeParse(event);
    if (stop.success) return { kind: "stop", reason: stop.data.delta.stop_reason ?? null };
    const failed = StreamError.safeParse(event);
    if (failed.success) throw new ClaudeError(KIND_STATUS[failed.data.error.type] ?? 500, failed.data.error.type);
    return null;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let cut: RegExpExecArray | null;
      while ((cut = /\r?\n\r?\n/.exec(buffer))) {
        const block = buffer.slice(0, cut.index);
        buffer = buffer.slice(cut.index + cut[0].length);
        const event = parse(block);
        if (event) yield event;
      }
      if (done) break;
    }
    const last = parse(buffer);
    if (last) yield last;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export type AnswerHandlers = {
  onNone: () => void;
  onStart: () => void;
  onDelta: (text: string) => void;
  onDone: () => void;
  onError: (message: string) => void;
};

/** The words for a failed Claude call, short enough for the lens. */
export function claudeMessage(error: unknown): string {
  if (error instanceof HttpError) {
    if (error.status === 429) return "Claude rate limit reached. Try again soon.";
    if (error.status === 529 || error.status === 503) return "Claude is busy. Try again soon.";
    return describeError(error, "Claude");
  }
  if (error instanceof DOMException || error instanceof SyntaxError || error instanceof z.ZodError) return describeError(error, "Claude");
  return "No connection to Claude.";
}

/**
 * Streams an answer for the latest line, or nothing when it is not a question: what `streamAnswer` does on the
 * server, with the same handlers. Returns the function that cancels the request (a newer question replaces it).
 */
export function streamAnswer(
  fetchFn: Fetch,
  key: string,
  system: string,
  userContent: string,
  handlers: AnswerHandlers,
): () => void {
  const controller = new AbortController();
  let cancelled = false;
  const timeout = setTimeout(() => controller.abort(new DOMException("timeout", "TimeoutError")), ANSWER_TIMEOUT_MS);
  const gate = new NoneGate();
  let started = false;

  void (async () => {
    try {
      const res = await post(
        fetchFn,
        key,
        {
          model: CLAUDE_MODEL,
          max_tokens: 4096,
          stream: true,
          output_config: { effort: EFFORT },
          // On a refusal, the API retries the request on a fallback model it picks.
          fallbacks: "default",
          system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
          messages: [{ role: "user", content: userContent }],
        },
        true,
        controller.signal,
      );
      // Headers are here: the request is alive. The rest of the stream may take as long as the answer needs.
      clearTimeout(timeout);
      let reason: string | null = null;
      for await (const event of events(res)) {
        if (event.kind === "stop") {
          reason = event.reason;
          continue;
        }
        // A newer question replaced this one: stop reading.
        if (cancelled) return;
        const result = gate.feed(event.text);
        if (result.decision === "none") return handlers.onNone();
        if (result.decision === "answer") {
          if (!started) {
            started = true;
            handlers.onStart();
          }
          handlers.onDelta(result.text);
        }
      }
      if (!started) return handlers.onNone();
      if (reason === "refusal") handlers.onError("Claude declined to answer this one.");
      handlers.onDone();
    } catch (error) {
      if (cancelled) return;
      handlers.onError(claudeMessage(error));
    } finally {
      clearTimeout(timeout);
    }
  })();

  return () => {
    cancelled = true;
    controller.abort();
  };
}

/** The JSON schema of the summary, without the `$schema` marker the API does not take. */
function summarySchema(): object {
  const { $schema: _marker, ...schema } = z.toJSONSchema(SummarySchema);
  return schema;
}

/**
 * The meeting summary: the same request as `summarize` on the server, with a JSON schema for the answer.
 * Returns null on a refusal. Throws on a failed call (the recorder then saves the transcript alone).
 */
export async function summarize(fetchFn: Fetch, key: string, userName: string, lines: NoteLine[]): Promise<MeetingSummary | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("timeout", "TimeoutError")), SUMMARY_TIMEOUT_MS);
  try {
    const res = await post(
      fetchFn,
      key,
      {
        model: CLAUDE_MODEL,
        max_tokens: 16000,
        fallbacks: "default",
        system: summarySystem(userName),
        messages: [{ role: "user", content: summaryUser(lines) }],
        output_config: { format: { type: "json_schema", schema: summarySchema() } },
      },
      true,
      controller.signal,
    );
    const message = z
      .object({ stop_reason: z.string().nullable().optional(), content: z.array(z.object({ type: z.string(), text: z.string().optional() })) })
      .parse(await res.json());
    if (message.stop_reason === "refusal") return null;
    const text = message.content.find((part) => part.type === "text")?.text;
    return text ? SummarySchema.parse(JSON.parse(text)) : null;
  } finally {
    clearTimeout(timer);
  }
}

/** One tiny call that proves the key: a single output token. Throws like the others. */
export async function testClaude(fetchFn: Fetch, key: string): Promise<void> {
  const res = await post(fetchFn, key, { model: CLAUDE_MODEL, max_tokens: 1, messages: [{ role: "user", content: "Hi" }] }, false, AbortSignal.timeout(20_000));
  await res.body?.cancel().catch(() => undefined);
}
