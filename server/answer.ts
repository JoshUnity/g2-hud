import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { NO_CONTEXT, buildSystemPrompt, userContent, vaultRuleFor, type TranscriptLine } from "./prompt";
import { NoneGate } from "./gate";
import { log } from "./log";

const MODEL = process.env.CLAUDE_MODEL ?? "claude-opus-5-5";
type Effort = "low" | "medium" | "high" | "xhigh" | "max";
const EFFORT = (process.env.CLAUDE_EFFORT ?? "low") as Effort;
const USER_NAME = process.env.HUD_USER_NAME ?? "the wearer";

const CONTEXT = loadContext();

function loadContext(): string {
  const path = process.env.CONTEXT_FILE ?? "./context.md";
  try {
    return readFileSync(path, "utf8");
  } catch {
    log.warn("no context file; answers will not know your background", { path });
    return NO_CONTEXT;
  }
}

let pastMeetings = "";

/** Digests of recent saved meetings, so answers can refer to earlier conversations. */
export function setPastMeetings(text: string): void {
  pastMeetings = text;
}

/** True when a meeting note (file name without .md) is among the past meeting notes in the system prompt. */
export function pastMeetingsInclude(title: string): boolean {
  return pastMeetings.includes(`### ${title}\n`);
}

let vaultRecall = false;

/** Vault recall is on: the system prompt gets the rule for the <vault_notes> block. Set once at start-up. */
export function setVaultRecall(on: boolean): void {
  vaultRecall = on;
}

/** The system rule for the <vault_notes> block. Empty when recall is off, so the prompt stays byte-identical. */
export function vaultRule(on: boolean): string {
  return vaultRuleFor(on, USER_NAME);
}

// Changes only when a meeting is saved, so it stays cached between questions.
const buildSystem = () => buildSystemPrompt({ userName: USER_NAME, context: CONTEXT, pastMeetings, vaultRecall });

const client = new Anthropic();

export { userContent, type TranscriptLine };

export type AnswerHandlers = {
  onNone: () => void;
  onStart: () => void;
  onDelta: (text: string) => void;
  onDone: () => void;
  onError: (message: string) => void;
};

/**
 * Streams an answer for the latest line, or nothing when it is not a question.
 * Returns a function that cancels the request (a newer question replaces it).
 */
export function streamAnswer(transcript: TranscriptLine[], handlers: AnswerHandlers, vaultNotes = ""): () => void {
  const startedAt = Date.now();
  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 4096,
    output_config: { effort: EFFORT },
    // On a refusal, the API retries the request on a fallback model it picks.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: [{ type: "text", text: buildSystem(), cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: userContent(transcript, vaultNotes) }],
  });

  const gate = new NoneGate();
  let started = false;
  let decided = false;
  const logDecision = (decision: "none" | "answer") => {
    if (decided) return;
    decided = true;
    log.debug("answer decided", { ms: Date.now() - startedAt, decision, vaultChars: vaultNotes.length });
  };

  void (async () => {
    try {
      for await (const event of stream) {
        if (event.type === "message_start") {
          const u = event.message.usage;
          log.debug("answer usage", {
            input: u.input_tokens,
            cacheRead: u.cache_read_input_tokens,
            cacheWrite: u.cache_creation_input_tokens,
            vaultChars: vaultNotes.length,
          });
        }
        if (event.type !== "content_block_delta" || event.delta.type !== "text_delta") continue;
        const result = gate.feed(event.delta.text);
        if (result.decision !== "pending") logDecision(result.decision);
        if (result.decision === "none") {
          handlers.onNone();
          return;
        }
        if (result.decision === "answer") {
          if (!started) {
            started = true;
            handlers.onStart();
          }
          handlers.onDelta(result.text);
        }
      }
      if (!started) {
        logDecision("none");
        handlers.onNone();
        return;
      }
      const message = await stream.finalMessage();
      if (message.stop_reason === "refusal") handlers.onError("Claude declined to answer this one.");
      handlers.onDone();
    } catch (error) {
      if (error instanceof Anthropic.APIUserAbortError) return;
      if (error instanceof Anthropic.AuthenticationError) {
        handlers.onError("Claude rejected the API key. Set ANTHROPIC_API_KEY in .env.");
      } else if (error instanceof Anthropic.RateLimitError) {
        handlers.onError("Claude rate limit reached; try again shortly.");
      } else if (error instanceof Anthropic.APIError) {
        handlers.onError(`Claude error ${error.status ?? ""}: ${error.message}`);
      } else {
        handlers.onError(`Claude: ${error instanceof Error ? error.message : String(error)}`);
      }
      log.error("answer failed", { error: String(error) });
    }
  })();

  return () => stream.abort();
}
