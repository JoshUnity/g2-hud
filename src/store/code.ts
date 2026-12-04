import { CAP_NOTE, DISCARD_NOTE, LOG_LINES, MAX_FILES, MAX_PATH, MAX_RECORDING_MS, MAX_TABS, MIN_SHOWN_MS } from "../core/codekit";
import { CodeHubSchema, type ClientMessage, type CodeHub, type CodeView } from "../core/protocol";
import type { Engine, EngineContext, EngineFactory } from "./backend";
import { DEFAULT_MODEL, type ClaudeMessage } from "./codeclaude";
import { compact, runAgent, SYSTEM_PROMPT } from "./codeagent";
import { describeCodeError, ServiceFailure } from "./codeerrors";
import { randomId, treeOf, Workspace, workBranch, type Change } from "./codetools";
import { GitHubApi } from "./github";
import type { SettingsOf } from "./settings";
import { SAMPLE_RATE, transcribe } from "./speech";
import { describeError } from "./errors";

/**
 * The Code engine of the store build: the Mac server's `Hub` and `Coder`, running in the page.
 * Claude works on the user's GitHub repository through the GitHub API, on a work branch, and opens a pull request.
 * It cannot run commands or tests. Every change waits for an allow on the glasses.
 *
 * Each tab is its own conversation on the same repository. The view of every tab goes to the app whole, on every change.
 */

type Settings = SettingsOf<"code">;

const APPROVAL_TIMEOUT_MS = 120_000;
/** Less audio than this (0.3 s) is not sent to speech-to-text. */
const MIN_AUDIO_BYTES = Math.round(SAMPLE_RATE * 2 * 0.3);
/** The most audio kept for one instruction: the recording cap. */
const MAX_AUDIO_BYTES = (MAX_RECORDING_MS / 1000) * SAMPLE_RATE * 2;

export type CodeEngineOptions = {
  /** The short id of a work branch. Default: random. */
  id?: () => string;
};

type Pending = { id: number; shownAt: number; resolve: (allow: boolean) => void };
type Tab = {
  id: number;
  view: CodeView;
  /** The conversation with Claude, kept between instructions. */
  history: ClaudeMessage[];
  abort: AbortController | null;
  pending: Pending | null;
};

const tokensText = (n: number): string => (n < 1000 ? `${n} tokens` : `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k tokens`);
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
/** The folder line of an approval: the repository and the branch the change lands on; the tail when it is longer than the view allows (80). */
const place = (repo: string, branch: string): string => {
  const text = `${repo}@${branch}`;
  return text.length > 80 ? `…${text.slice(-79)}` : text;
};

export function createCodeEngine(options: CodeEngineOptions = {}): EngineFactory<Settings> {
  return (ctx: EngineContext<Settings>): Engine => {
    const github = ctx.settings.github;
    const claudeKey = ctx.settings.claudeKey?.trim() ?? "";
    const model = ctx.settings.model ?? DEFAULT_MODEL;
    const repo = github?.repo ?? "";
    const base = github?.branch ?? "main";
    const token = github?.token.trim() ?? "";
    const system = SYSTEM_PROMPT(repo, base);
    const newId = options.id ?? randomId;

    let stopped = false;
    let hubError = "";
    let nextTab = 1;
    /** Request ids are never reused (not across tabs, not after a request is answered). */
    let nextApproval = 1;
    const tabs: Tab[] = [];
    let recording: { tab: number; chunks: Uint8Array[]; bytes: number } | null = null;
    let capTimer: ReturnType<typeof setTimeout> | null = null;
    /** The instruction a tab is transcribing: a stop or a new session cancels it. */
    const speeches = new Map<number, { cancelled: boolean }>();

    const snapshot = (): CodeHub => ({ tabs: tabs.map((t) => ({ id: t.id, view: t.view })), error: hubError });
    const changed = (): void => {
      if (stopped) return;
      const checked = CodeHubSchema.safeParse(snapshot());
      if (checked.success) ctx.emit({ type: "code", data: checked.data });
      else ctx.emit({ type: "error", message: "The Code view did not pass the check." });
    };
    const set = (tab: Tab, patch: Partial<CodeView>): void => {
      tab.view = { ...tab.view, ...patch };
      changed();
    };
    const addLog = (tab: Tab, line: string): void => set(tab, { log: [...tab.view.log, line].slice(-LOG_LINES) });
    const find = (id: number): Tab | undefined => tabs.find((t) => t.id === id);
    const busy = (tab: Tab): boolean => tab.abort !== null;

    const emptyView = (project: string, tree: CodeView["tree"]): CodeView => ({ state: "idle", project, prompt: "", log: [], approval: null, result: "", stats: "", error: "", startedAt: null, files: [], current: null, tree });
    const addTab = (tree: CodeView["tree"] = []): Tab => {
      const tab: Tab = { id: nextTab++, view: emptyView(repo.split("/")[1] ?? repo, tree), history: [], abort: null, pending: null };
      tabs.push(tab);
      return tab;
    };

    const reader = (signal?: AbortSignal) => new GitHubApi({ fetch: ctx.fetch, token, repo, signal });

    /** The folders of the repository for the file map. A failure shows on the lens as the hub error. */
    async function loadTree(tab: Tab): Promise<void> {
      try {
        const api = reader();
        const t = await api.tree(await api.branchSha(base));
        hubError = "";
        if (!stopped) set(tab, { tree: treeOf(t.entries) });
      } catch (error) {
        hubError = describeCodeError(new ServiceFailure("GitHub", error), "GitHub");
        changed();
      }
    }

    // ---- approvals

    function approve(tab: Tab, change: Change, branch: string, signal: AbortSignal): Promise<boolean> {
      // Stopped or ended while it waited its turn: never show it.
      if (signal.aborted || tab.pending) return Promise.resolve(false);
      const id = nextApproval++;
      set(tab, {
        state: "approval",
        approval: { id, summary: change.summary, text: change.text, tool: change.tool.slice(0, 24), cwd: place(repo, branch), network: true },
      });
      return new Promise<boolean>((resolve) => {
        let done = false;
        const finish = (allow: boolean): void => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          tab.pending = null;
          // After the run has ended, leave its final state alone.
          set(tab, busy(tab) ? { state: "working", approval: null } : { approval: null });
          addLog(tab, allow ? `● allowed: ${change.summary}` : `■ denied: ${change.summary}`);
          resolve(allow);
        };
        const onAbort = (): void => finish(false);
        const timer = setTimeout(() => finish(false), APPROVAL_TIMEOUT_MS);
        signal.addEventListener("abort", onAbort, { once: true });
        tab.pending = { id, shownAt: ctx.now(), resolve: finish };
      });
    }

    /** The answer for one pending request. A stale id, or an allow too soon after it went on show, is ignored. */
    function decide(tabId: number, id: number, allow: boolean): void {
      const p = find(tabId)?.pending;
      if (!p || p.id !== id) return;
      if (allow && ctx.now() - p.shownAt < MIN_SHOWN_MS) return;
      p.resolve(allow);
    }

    // ---- a task

    async function run(tab: Tab, prompt: string): Promise<void> {
      if (busy(tab)) {
        addLog(tab, "Still working; double tap to stop first.");
        return;
      }
      const abort = new AbortController();
      const branch = workBranch(prompt, newId());
      let workspace: Workspace;
      try {
        workspace = new Workspace({ read: reader(abort.signal), write: reader(), repo, base, branch });
      } catch {
        // The work branch would be the base branch: nothing is written.
        set(tab, { state: "error", prompt, error: "Could not start: the work branch name clashes with the base branch. Ask again.", approval: null });
        return;
      }
      tab.abort = abort;
      const startedAt = ctx.now();
      let tokens = 0;
      let added = 0;
      let removed = 0;
      set(tab, { state: "working", prompt, log: [], result: "", stats: "", error: "", approval: null, startedAt, files: [], current: null, added: 0, removed: 0 });
      const stats = (): string => {
        const files = workspace.changed.size;
        const diff = files ? `${plural(files, "file", "files")}, ${added} +, ${removed} −` : "";
        return [diff, `${Math.round((ctx.now() - startedAt) / 1000)}s`, tokens ? tokensText(tokens) : ""].filter(Boolean).join("  ·  ");
      };
      /** Work that is on the branch but has no pull request, said plainly. */
      const note = (): string => (workspace.commits > 0 && !workspace.pr ? ` Changes are on branch ${branch}. No pull request was opened.` : "");
      const touch = (file: { path: string; state: "read" | "edit" }): void => {
        if (file.path.length > MAX_PATH) return;
        const files = tab.view.files ?? [];
        const at = files.findIndex((f) => f.path === file.path);
        const next = at < 0 ? [...files, file].slice(-MAX_FILES) : files.map((f, i) => (i === at && file.state === "edit" ? { ...f, state: "edit" as const } : f));
        set(tab, { files: next, current: file.path });
      };
      try {
        await workspace.load();
        hubError = "";
        set(tab, { tree: workspace.tree });
        tab.history = compact(tab.history);
        const end = await runAgent({
          fetch: ctx.fetch,
          key: claudeKey,
          model,
          system,
          history: tab.history,
          prompt,
          workspace,
          signal: abort.signal,
          hooks: {
            log: (line) => addLog(tab, line),
            touch,
            counts: (a, r) => {
              added += a;
              removed += r;
              set(tab, { added, removed });
            },
            tokens: (n) => void (tokens += n),
            approve: (change) => approve(tab, change, workspace.branch, abort.signal),
          },
        });
        const text = end.kind === "stopped" ? tab.view.result || "Stopped." : end.text;
        const url = workspace.pr && !text.includes(workspace.pr) ? `\n${workspace.pr}` : "";
        set(tab, { state: "done", approval: null, current: null, tree: workspace.tree, result: `${text}${url}${note()}`.trim(), stats: stats() });
      } catch (error) {
        if (abort.signal.aborted) set(tab, { state: "done", approval: null, current: null, result: `Stopped.${note()}`, stats: stats() });
        else set(tab, { state: "error", approval: null, current: null, error: `${describeCodeError(error instanceof ServiceFailure ? error : new ServiceFailure("GitHub", error), "GitHub")}${note()}`, stats: stats() });
      } finally {
        tab.abort = null;
      }
    }

    function stopTab(tab: Tab): void {
      tab.pending?.resolve(false);
      tab.abort?.abort();
    }

    function reset(tab: Tab): void {
      if (busy(tab)) return;
      tab.history = [];
      set(tab, { ...emptyView(tab.view.project, tab.view.tree), added: undefined, removed: undefined });
    }

    // ---- speech

    function setInput(tab: Tab, state: "recording" | "transcribing" | "idle", note = ""): void {
      if (busy(tab)) return;
      set(tab, { state, error: note });
    }

    function cancelSpeech(tabId: number): void {
      const speech = speeches.get(tabId);
      if (!speech) return;
      speech.cancelled = true;
      speeches.delete(tabId);
      const tab = find(tabId);
      if (tab) setInput(tab, "idle", "Cancelled.");
    }

    /** Ends the recording and throws its audio away; `note` shows on the tab that recorded. */
    function discardSpeech(note: string): void {
      if (capTimer) clearTimeout(capTimer);
      capTimer = null;
      const r = recording;
      recording = null;
      const tab = r ? find(r.tab) : undefined;
      if (tab) setInput(tab, "idle", note);
    }

    async function finishSpeech(): Promise<void> {
      const r = recording;
      if (!r) return;
      recording = null;
      if (capTimer) clearTimeout(capTimer);
      capTimer = null;
      const tab = find(r.tab);
      if (!tab) return;
      setInput(tab, "transcribing");
      const pcm = new Uint8Array(r.bytes);
      let at = 0;
      for (const chunk of r.chunks) {
        pcm.set(chunk, at);
        at += chunk.length;
      }
      const speech = { cancelled: false };
      speeches.set(tab.id, speech);
      let prompt = "";
      let failure = "";
      try {
        if (pcm.length >= MIN_AUDIO_BYTES && ctx.settings.speech) prompt = (await transcribe(pcm, ctx.settings.speech, ctx.fetch)).trim();
      } catch (error) {
        failure = describeError(error, "Speech");
      }
      if (speeches.get(tab.id) === speech) speeches.delete(tab.id);
      // Stopped, or a new session asked for, while it was transcribed: drop it.
      if (speech.cancelled || stopped) return;
      // The tab was closed meanwhile: nothing could show or stop the run.
      if (find(tab.id) !== tab) return;
      if (failure) return setInput(tab, "idle", failure);
      if (!prompt) return setInput(tab, "idle", "Didn't catch that. Hold and speak again.");
      await run(tab, prompt);
    }

    function press(tabId: number): void {
      const tab = find(tabId);
      if (!tab) return;
      // A press while a recording is open: its release was lost. Start over, without what it heard.
      discardSpeech("");
      // The tab's last instruction is still being transcribed: refused, so neither is lost.
      if (speeches.has(tabId)) return;
      recording = { tab: tabId, chunks: [], bytes: 0 };
      setInput(tab, "recording");
      capTimer = setTimeout(() => discardSpeech(CAP_NOTE), MAX_RECORDING_MS);
    }

    // ---- start

    const first = addTab();
    changed();
    void loadTree(first);

    return {
      onMessage(message: ClientMessage) {
        switch (message.type) {
          case "code_ptt":
            if (message.on) press(message.tab);
            // A forced stop (an exit, the page's time limit) drops what was heard; a release runs it.
            else if (message.discard) discardSpeech(DISCARD_NOTE);
            else void finishSpeech();
            break;
          case "code_prompt": {
            const tab = find(message.tab);
            if (tab) void run(tab, message.text);
            break;
          }
          case "code_decide":
            decide(message.tab, message.id, message.allow);
            break;
          case "code_stop": {
            cancelSpeech(message.tab);
            const tab = find(message.tab);
            if (tab) stopTab(tab);
            break;
          }
          case "code_new": {
            cancelSpeech(message.tab);
            const tab = find(message.tab);
            if (tab) reset(tab);
            break;
          }
          case "code_tab_open": {
            const from = find(message.tab);
            if (from && tabs.length < MAX_TABS) {
              addTab(from.view.tree);
              changed();
            }
            break;
          }
          case "code_tab_close": {
            const tab = find(message.tab);
            // Keep at least one tab.
            if (!tab || tabs.length <= 1) break;
            cancelSpeech(tab.id);
            if (recording?.tab === tab.id) discardSpeech("");
            stopTab(tab);
            tabs.splice(tabs.indexOf(tab), 1);
            changed();
            break;
          }
          default:
            break;
        }
      },
      onBinary(data) {
        if (!recording || data.length < 3 || recording.bytes >= MAX_AUDIO_BYTES) return;
        // The first byte is the speaker; the rest is the audio.
        const pcm = data.slice(1);
        recording.chunks.push(pcm);
        recording.bytes += pcm.length;
      },
      stop() {
        stopped = true;
        if (capTimer) clearTimeout(capTimer);
        recording = null;
        for (const tab of tabs) stopTab(tab);
      },
    };
  };
}

export const codeEngine = createCodeEngine();
