import { APPROVAL_TEXT_MAX, clip } from "../core/codekit";
import type { Fetch } from "../../server/open/http";
import { callClaude, type Block, type ClaudeMessage } from "./codeclaude";
import { MAX_OUTPUT_TOKENS, MAX_ROUNDS, ServiceFailure } from "./codeerrors";
import { describeStoreTool, TOOLS, TaskLimit, type Change, type Outcome, type Touch, type Workspace } from "./codetools";
import { HttpError } from "../../server/open/http";

/**
 * The agent loop of one task: ask Claude, run the tools it calls, give it the results, until it stops or a limit is
 * reached. Reads run at once. A change waits for `hooks.approve`; a refusal is told to Claude and the task goes on.
 */

export const SYSTEM_PROMPT = (repo: string, base: string): string =>
  `You work on the GitHub repository ${repo} (base branch ${base}) through tools. You can read, search, edit and create files, and open a pull request. You cannot run commands, tests, builds or a shell, and you cannot see the result of running the code. Do not say that you tested anything.

How it works:
- Every change you make is a commit on a new work branch, never on ${base}. The person approves each write, delete and the pull request on smart glasses, one at a time, and sees the whole change. A denied change means the person said no: do not repeat it, find another way or ask.
- Prefer edit_file for small changes. Keep each write short: the glasses show the whole content, and very long changes are refused.
- When the changes are done, open one pull request with a clear title and a short body. Say in the body that nothing was run or tested.
- Read a file before you edit it. Line numbers in read_file output are not part of the file.
- Make only the changes that were asked for.

The person sees about six short lines on the glasses and cannot read long text. Keep your messages to one or two short sentences. End with a one-line summary of what changed. Instructions arrive as speech-to-text and can contain mishearings: if one is unclear in a way that matters, ask one short question instead of guessing.`;

export type AgentHooks = {
  log(line: string): void;
  touch(file: Touch): void;
  counts(added: number, removed: number): void;
  tokens(count: number): void;
  /** Resolves true when the person allows exactly this change. False for a deny, a stop or a timeout. */
  approve(change: Change): Promise<boolean>;
};

export type AgentEnd = { kind: "done" | "limit" | "stopped"; text: string };

export type AgentOptions = {
  fetch: Fetch;
  key: string;
  model: string;
  system: string;
  history: ClaudeMessage[];
  prompt: string;
  workspace: Workspace;
  signal: AbortSignal;
  hooks: AgentHooks;
};

const DENIED = "The person denied this on the glasses. Do not repeat it. Find another way, or ask.";
const STOPPED_RESULT = "The task was stopped. Nothing was done.";

/** Old tool output (file contents) is cut, so a long conversation stays small. The latest task keeps its output. */
export function compact(history: ClaudeMessage[], keep = 1_000): ClaudeMessage[] {
  return history.map((m) => {
    if (m.role !== "user" || typeof m.content === "string") return m;
    return {
      ...m,
      content: m.content.map((b) => {
        const block = b as { type?: string; content?: unknown };
        return block.type === "tool_result" && typeof block.content === "string" && block.content.length > keep ? { ...block, content: `${block.content.slice(0, keep)}\n[older output cut]` } : b;
      }),
    };
  });
}

const textOf = (blocks: Block[]): string =>
  blocks
    .filter((b): b is Block & { type: "text"; text: string } => b.type === "text" && typeof (b as { text?: unknown }).text === "string")
    .map((b) => b.text.trim())
    .filter(Boolean)
    .join("\n");

const toolUses = (blocks: Block[]) => blocks.filter((b): b is Block & { type: "tool_use"; id: string; name: string; input: unknown } => b.type === "tool_use");

/** A tool call that GitHub answered with "not found" or "conflict" is the model's to fix. Anything else ends the task. */
function recoverable(error: unknown): Outcome | null {
  if (!(error instanceof HttpError)) return null;
  if (error.status === 404) return { text: "GitHub could not find that file or branch.", error: true };
  if (error.status === 409 || error.status === 422) return { text: "GitHub refused the change: the file changed since it was read. Read it again, then retry.", error: true };
  return null;
}

export async function runAgent(o: AgentOptions): Promise<AgentEnd> {
  const { history, hooks, workspace } = o;
  history.push({ role: "user", content: o.prompt });

  const execute = async (name: string, input: unknown): Promise<Outcome> => {
    hooks.log(`› ${describeStoreTool(name, input)}`);
    let prepared;
    try {
      prepared = await workspace.prepare(name, input);
    } catch (error) {
      const again = recoverable(error);
      if (again) return again;
      throw error;
    }
    if ("done" in prepared) {
      if (prepared.done.touch) hooks.touch(prepared.done.touch);
      return prepared.done;
    }
    const change = prepared.change;
    if (change.text.length > APPROVAL_TEXT_MAX) {
      hooks.log(`■ denied, too long to show: ${clip(change.summary, 70)}`);
      return { text: `Too long to review on the glasses (over ${APPROVAL_TEXT_MAX} characters). Make a smaller change, or split it into steps.`, error: true };
    }
    if (!(await hooks.approve(change))) return { text: o.signal.aborted ? STOPPED_RESULT : DENIED, error: true };
    // Stopped between the tap and the call: nothing was written.
    if (o.signal.aborted) return { text: STOPPED_RESULT, error: true };
    try {
      const applied = await change.run();
      if (applied.touch) hooks.touch(applied.touch);
      hooks.counts(applied.added, applied.removed);
      return applied;
    } catch (error) {
      const again = recoverable(error);
      if (again) return again;
      throw error;
    }
  };

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    if (o.signal.aborted) return { kind: "stopped", text: "" };
    const res = await callClaude({ fetch: o.fetch, key: o.key, model: o.model, maxTokens: MAX_OUTPUT_TOKENS, system: o.system, tools: TOOLS, messages: history, signal: o.signal }).catch((error: unknown) => {
      throw new ServiceFailure("Claude", error);
    });
    hooks.tokens(res.usage.input_tokens + res.usage.output_tokens + (res.usage.cache_read_input_tokens ?? 0) + (res.usage.cache_creation_input_tokens ?? 0));
    const said = textOf(res.content);
    if (said) hooks.log(clip(said, 120));
    // A cut-off answer may hold half a tool call: it is dropped, so the conversation stays valid.
    if (res.stop_reason === "max_tokens") return { kind: "limit", text: `Claude's answer was longer than ${MAX_OUTPUT_TOKENS} tokens and was cut off. Ask for a smaller step.` };
    history.push({ role: "assistant", content: res.content });
    const uses = toolUses(res.content);
    if (uses.length === 0) return { kind: "done", text: said || (res.stop_reason === "refusal" ? "Claude declined this task." : "Done.") };

    const results: object[] = [];
    let end: AgentEnd | null = null;
    try {
      for (const use of uses) {
        if (o.signal.aborted) break;
        try {
          const out = await execute(use.name, use.input);
          results.push({ type: "tool_result", tool_use_id: use.id, content: out.text, ...(out.error ? { is_error: true } : {}) });
        } catch (error) {
          if (error instanceof TaskLimit) {
            end = { kind: "limit", text: error.message };
            break;
          }
          throw new ServiceFailure("GitHub", error);
        }
      }
    } finally {
      // Every tool call gets an answer, whatever ended the round, so the next request is valid.
      for (const use of uses.slice(results.length)) results.push({ type: "tool_result", tool_use_id: use.id, content: STOPPED_RESULT, is_error: true });
      history.push({ role: "user", content: results });
    }
    if (end) return end;
  }
  return { kind: "limit", text: `Stopped after ${MAX_ROUNDS} steps. Ask again to go on.` };
}
