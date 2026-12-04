import { z } from "zod";
import { HttpError, retryAfterMs, type Fetch } from "../../server/open/http";
import { withTimeout } from "./github";

/**
 * One call to the Claude Messages API from the page, with the user's key. A page is not the key owner's own server,
 * so the API wants the header `anthropic-dangerous-direct-browser-access`: the key stays on this phone.
 */

export const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const VERSION = "2023-06-01";
const TIMEOUT_MS = 180_000;

export const CLAUDE_MODELS = [
  { value: "claude-opus-5-5", label: "Opus 5.5 (best for code)" },
  { value: "claude-sonnet-5-5", label: "Sonnet 5.5 (faster and cheaper)" },
] as const;
export type ClaudeModel = (typeof CLAUDE_MODELS)[number]["value"];
export const DEFAULT_MODEL: ClaudeModel = "claude-opus-5-5";

/** A block of an answer. Text and tool calls are known; any other block is kept as it came and sent back as it came. */
const BlockSchema = z.union([
  z.object({ type: z.literal("text"), text: z.string() }).passthrough(),
  z.object({ type: z.literal("tool_use"), id: z.string(), name: z.string(), input: z.unknown() }).passthrough(),
  z.object({ type: z.string() }).passthrough(),
]);
export type Block = z.infer<typeof BlockSchema>;

const ResponseSchema = z.object({
  content: z.array(BlockSchema),
  stop_reason: z.string().nullable(),
  usage: z.object({ input_tokens: z.number(), output_tokens: z.number(), cache_read_input_tokens: z.number().nullish(), cache_creation_input_tokens: z.number().nullish() }),
});
export type ClaudeResponse = z.infer<typeof ResponseSchema>;

export type ToolDefinition = { name: string; description: string; input_schema: object; cache_control?: { type: "ephemeral" } };
export type ClaudeMessage = { role: "user" | "assistant"; content: string | object[] };

/** A refusal by the API. `kind` tells used-up credits from a bad request. The text never holds the key. */
export class ClaudeError extends HttpError {
  constructor(
    status: number,
    readonly kind: "credits" | "overloaded" | "other",
    retryAfter?: number,
  ) {
    super(status, `HTTP ${status} from api.anthropic.com`, retryAfter);
    this.name = "ClaudeError";
  }
}

export type ClaudeRequest = {
  fetch: Fetch;
  key: string;
  model: string;
  maxTokens: number;
  system?: string;
  tools?: ToolDefinition[];
  messages: ClaudeMessage[];
  signal?: AbortSignal;
};

const ErrorBodySchema = z.object({ error: z.object({ message: z.string() }) });

export async function callClaude(r: ClaudeRequest): Promise<ClaudeResponse> {
  const body = {
    model: r.model,
    max_tokens: r.maxTokens,
    // Cached: the system text and the tool list are the same for every call of a task.
    ...(r.system ? { system: [{ type: "text", text: r.system, cache_control: { type: "ephemeral" } }] } : {}),
    ...(r.tools?.length ? { tools: r.tools.map((t, i, all) => (i === all.length - 1 ? { ...t, cache_control: { type: "ephemeral" } } : t)) } : {}),
    messages: r.messages,
  };
  const res = await r.fetch(ANTHROPIC_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": r.key, "anthropic-version": VERSION, "anthropic-dangerous-direct-browser-access": "true" },
    body: JSON.stringify(body),
    signal: withTimeout(r.signal, TIMEOUT_MS),
  });
  if (!res.ok) {
    let detail = "";
    try {
      detail = ErrorBodySchema.parse(await res.json()).error.message;
    } catch {
      // No readable body: the status alone tells what happened.
    }
    const kind = /credit balance|billing/i.test(detail) ? "credits" : res.status === 529 ? "overloaded" : "other";
    throw new ClaudeError(res.status, kind, retryAfterMs(res.headers.get("retry-after")));
  }
  return ResponseSchema.parse(await res.json());
}
