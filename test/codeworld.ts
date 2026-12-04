import { CodeHubSchema, type ClientMessage, type CodeHub, type CodeView } from "../src/core/protocol";
import type { EngineContext } from "../src/store/backend";
import { createCodeEngine } from "../src/store/code";
import type { SettingsOf } from "../src/store/settings";
import { fakeFetch } from "./openkit";

/**
 * A stand-in for Claude and GitHub: a scripted Claude, and a small GitHub with branches, commits and pull requests,
 * so a whole task runs through the real engine with no network.
 */

export const REPO = "acme/widgets";
export const TOKEN = "ghp_SECRET_TOKEN_1234";
export const CLAUDE_KEY = "sk-ant-SECRET-KEY-5678";
export const SPEECH_KEY = "gsk_SECRET_SPEECH_9999";

const usage = { input_tokens: 100, output_tokens: 20 };
let toolCount = 0;

export type ClaudeAnswer = { content: object[]; stop_reason: string; usage: typeof usage };
export const say = (text: string): ClaudeAnswer => ({ content: [{ type: "text", text }], stop_reason: "end_turn", usage });
export const use = (name: string, input: object, text = ""): ClaudeAnswer => ({
  content: [...(text ? [{ type: "text", text }] : []), { type: "tool_use", id: `toolu_${++toolCount}`, name, input }],
  stop_reason: "tool_use",
  usage,
});
export const cut = (): ClaudeAnswer => ({ content: [{ type: "text", text: "I will" }], stop_reason: "max_tokens", usage });

type Blob = { bytes: Uint8Array; sha: string };
type Snapshot = Map<string, Blob>;
export type Commit = { branch: string; op: "put" | "delete"; path: string; message: string; text: string };

export type ClaudeRequest = { model: string; max_tokens: number; system: { text: string; cache_control?: object }[]; tools: { name: string; cache_control?: object }[]; messages: { role: string; content: any }[] };

export type WorldOptions = {
  files?: Record<string, string | Uint8Array>;
  /** The answers of Claude, in order; a function sees the request. */
  claude?: (ClaudeAnswer | Response | ((body: ClaudeRequest) => ClaudeAnswer | Response))[];
  /** Answers a GitHub call instead of the stand-in, when it returns a Response. */
  github?: (method: string, path: string) => Response | undefined;
  /** Used when the script is used up. */
  forever?: () => ClaudeAnswer;
  transcript?: string;
  speech?: () => Response;
  truncated?: boolean;
};

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const miss = (): Response => json({ message: "Not Found" }, 404);
const hex = (n: number): string => n.toString(16).padStart(8, "0");

export function world(o: WorldOptions = {}) {
  const enc = new TextEncoder();
  let counter = 0;
  const sha = (): string => `${hex(++counter)}${"0".repeat(32)}`;
  const snapshots = new Map<string, Snapshot>();
  const branches = new Map<string, string>();
  const commits: Commit[] = [];
  const pulls: { title: string; body: string; head: string; base: string }[] = [];
  const created: { ref: string; sha: string }[] = [];
  const claudeBodies: ClaudeRequest[] = [];
  const claudeHeaders: Record<string, string>[] = [];
  const script = [...(o.claude ?? [])];

  const initial: Snapshot = new Map(Object.entries(o.files ?? {}).map(([p, c]) => [p, { bytes: typeof c === "string" ? enc.encode(c) : c, sha: sha() }]));
  const first = sha();
  snapshots.set(first, initial);
  branches.set("main", first);

  const snapshotOf = (ref: string): Snapshot | undefined => snapshots.get(branches.get(ref) ?? ref);
  const b64 = (bytes: Uint8Array): string => {
    let s = "";
    for (const b of bytes) s += String.fromCharCode(b);
    // GitHub wraps its base64 in line breaks.
    return btoa(s).replace(/(.{60})/g, "$1\n");
  };
  const decode = (b64text: string): Uint8Array => Uint8Array.from(atob(b64text), (c) => c.charCodeAt(0));
  const text = (bytes: Uint8Array): string => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);

  function github(method: string, url: URL, body: any): Response {
    const path = url.pathname.replace(/^\/repos\/[^/]+\/[^/]+/, "");
    const override = o.github?.(method, path);
    if (override) return override;
    if (path === "") return json({ full_name: REPO, default_branch: "main", permissions: { push: true } });
    let m = path.match(/^\/git\/ref\/heads\/(.+)$/);
    if (m && method === "GET") {
      const at = branches.get(decodeURIComponent(m[1]!));
      return at ? json({ object: { sha: at } }) : miss();
    }
    m = path.match(/^\/git\/trees\/([^/]+)$/);
    if (m && method === "GET") {
      const snap = snapshots.get(m[1]!);
      if (!snap) return miss();
      return json({ truncated: o.truncated ?? false, tree: [...snap].map(([p, b]) => ({ path: p, mode: "100644", type: "blob", sha: b.sha, size: b.bytes.length })) });
    }
    if (path === "/git/refs" && method === "POST") {
      const name = String(body.ref).replace("refs/heads/", "");
      if (branches.has(name)) return json({ message: "Reference already exists" }, 422);
      if (!snapshots.has(body.sha)) return json({ message: "Object does not exist" }, 422);
      branches.set(name, body.sha);
      created.push({ ref: body.ref, sha: body.sha });
      return json({ ref: body.ref }, 201);
    }
    m = path.match(/^\/contents\/(.+)$/);
    if (m) {
      const file = m[1]!.split("/").map(decodeURIComponent).join("/");
      if (method === "GET") {
        const snap = snapshotOf(url.searchParams.get("ref") ?? "main");
        if (!snap) return miss();
        const blob = snap.get(file);
        if (blob) return json({ type: "file", sha: blob.sha, size: blob.bytes.length, encoding: "base64", content: b64(blob.bytes) });
        if ([...snap.keys()].some((p) => p.startsWith(`${file}/`))) return json([{ type: "file", name: "x" }]);
        return miss();
      }
      const branch = String(body.branch);
      const head = branches.get(branch);
      if (!head) return miss();
      const next: Snapshot = new Map(snapshots.get(head)!);
      const old = next.get(file);
      if (method === "PUT") {
        if (old && body.sha !== old.sha) return json({ message: "sha mismatch" }, body.sha ? 409 : 422);
        if (!old && body.sha) return json({ message: "unknown sha" }, 422);
        const blob = { bytes: decode(String(body.content)), sha: sha() };
        next.set(file, blob);
        const commit = sha();
        snapshots.set(commit, next);
        branches.set(branch, commit);
        commits.push({ branch, op: "put", path: file, message: String(body.message), text: text(blob.bytes) });
        return json({ content: { sha: blob.sha }, commit: { sha: commit } }, old ? 200 : 201);
      }
      if (method === "DELETE") {
        if (!old || body.sha !== old.sha) return json({ message: "sha mismatch" }, 409);
        next.delete(file);
        const commit = sha();
        snapshots.set(commit, next);
        branches.set(branch, commit);
        commits.push({ branch, op: "delete", path: file, message: String(body.message), text: "" });
        return json({ content: null, commit: { sha: commit } });
      }
    }
    if (path === "/pulls" && method === "POST") {
      pulls.push({ title: body.title, body: body.body, head: body.head, base: body.base });
      return json({ html_url: `https://github.com/${REPO}/pull/${pulls.length}`, number: pulls.length }, 201);
    }
    return json({ message: `unexpected ${method} ${path}` }, 500);
  }

  const fetchFn = fakeFetch((url, call) => {
    const u = new URL(url);
    const body = call.body?.startsWith("{") ? JSON.parse(call.body) : undefined;
    if (u.host === "api.github.com") return github(call.method, u, body);
    if (u.host === "api.anthropic.com") {
      claudeBodies.push(body);
      claudeHeaders.push(call.headers);
      const next = script.shift() ?? o.forever?.();
      if (!next) throw new Error("The test script has no more Claude answers.");
      const answer = typeof next === "function" ? next(body) : next;
      return answer instanceof Response ? answer : json({ id: "msg_1", type: "message", role: "assistant", model: body.model, ...answer });
    }
    if (u.pathname.endsWith("/audio/transcriptions")) return o.speech?.() ?? json({ text: o.transcript ?? "" });
    return new Response("no", { status: 404 });
  });

  return {
    fetch: fetchFn,
    commits,
    pulls,
    created,
    branches,
    claudeBodies,
    claudeHeaders,
    /** Claude answers not used yet. */
    left: () => script.length,
    /** The text of a file on a branch (or commit), or null. */
    read: (branch: string, path: string): string | null => {
      const blob = snapshotOf(branch)?.get(path);
      return blob ? text(blob.bytes) : null;
    },
    calls: fetchFn.calls,
  };
}

export type World = ReturnType<typeof world>;

export const SETTINGS: SettingsOf<"code"> = {
  claudeKey: CLAUDE_KEY,
  speech: { provider: "groq", key: SPEECH_KEY },
  github: { token: TOKEN, repo: REPO, branch: "main" },
};

/** The engine with a clock the test moves, and every message it emits. */
export function codeRig(w: World, settings: SettingsOf<"code"> = SETTINGS) {
  const messages: CodeHub[] = [];
  const errors: string[] = [];
  const raw: unknown[] = [];
  let clock = 1_000_000;
  const ctx: EngineContext<SettingsOf<"code">> = {
    settings,
    fetch: w.fetch,
    now: () => clock,
    emit: (m) => {
      raw.push(m);
      if (m.type === "code") messages.push(CodeHubSchema.parse(m.data));
      else if (m.type === "error") errors.push(m.message);
    },
  };
  let n = 0;
  const engine = createCodeEngine({ id: () => "abc123" + (n++ ? n : "") })(ctx);
  const send = (m: ClientMessage): void => engine.onMessage(m);
  const hub = (): CodeHub => messages.at(-1)!;
  const view = (tab = 1): CodeView => hub().tabs.find((t) => t.id === tab)!.view;
  const waitState = (state: CodeView["state"], tab = 1) => vi_waitFor(() => view(tab).state === state, `state ${state}`);
  return {
    engine,
    messages,
    errors,
    raw,
    send,
    hub,
    view,
    waitState,
    advance: (ms: number) => void (clock += ms),
    /** Every state the tab went through, without repeats. */
    states: (tab = 1): string[] => messages.map((h) => h.tabs.find((t) => t.id === tab)?.view.state ?? "").filter((s, i, all) => s && s !== all[i - 1]),
    /** Allow the request on show, after the minimum time. */
    async allow(tab = 1) {
      await waitState("approval", tab);
      const id = view(tab).approval!.id;
      clock += 800;
      send({ type: "code_decide", tab, id, allow: true });
      return id;
    },
    async deny(tab = 1) {
      await waitState("approval", tab);
      const id = view(tab).approval!.id;
      send({ type: "code_decide", tab, id, allow: false });
      return id;
    },
  };
}

import { expect, vi } from "vitest";
/** Waits until the check is true (microtasks and timers run meanwhile). */
export async function vi_waitFor(check: () => boolean, what: string): Promise<void> {
  await vi.waitFor(() => expect(check(), what).toBe(true), { timeout: 3000, interval: 5 });
}
