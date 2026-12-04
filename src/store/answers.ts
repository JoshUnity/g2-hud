import { buildGraph, graphForCue, nodeTitle, type SentGraph, type VaultGraph } from "../../server/graph";
import { log } from "../../server/log";
import { currentTime, NO_CONTEXT, buildSystemPrompt, userContent, type TranscriptLine } from "../../server/prompt";
import { namesBlocked, NO_RECALL, RecallTracker, type Cue } from "../../server/recall";
import { recallDetail, recallGraph, strongestKeys } from "../../server/persongraph";
import { Segmenter, dominantSpeaker, type Segment, type SegmenterOptions } from "../../server/segmenter";
import type { NoteLine } from "../../server/notes";
import { HttpError } from "../../server/open/http";
import { speakerFromCode, type ServerMessage, type Speaker } from "../core/protocol";
import { streamAnswer, summarize } from "./answerclaude";
import { MeetingRecorder, VaultWriteError, recentMeetings } from "./answermeetings";
import type { Engine, EngineContext, EngineFactory } from "./backend";
import { describeError } from "./errors";
import { setupMessage, type SettingsOf } from "./settings";
import { transcribe } from "./speech";
import { describeAge, isLastingMailbox, type MailboxStore, type MailboxStoreOptions } from "./mailboxstore";
import { MAX_NOTES, RemoteVault, browserNoteCache, recallConfigFor, type NoteCache } from "./vaultscan";
import { describeVaultError, vaultStoreFor } from "./vaultstore";

/**
 * The engine of Answers in the store build: what the Mac server's `Session` (server/index.ts) does, in the page.
 * Audio from the glasses goes through the same segmenter, then to the speech service the user chose, then the
 * line goes to Claude with the user's key, and the answer streams back as the same `ServerMessage`s, in the
 * same order. The prompt, the question check, the recall index, the graph and the meeting note all come from the
 * server's own modules.
 *
 * Differences from the server, all because the page has no disk and no computer behind it:
 *  - The notes are read from and written to the user's notes place (a `VaultStore`: None, Obsidian through the
 *    vault mailbox, or a GitHub repository).
 *  - The meeting note is written when the conversation ends, not appended to a draft as people speak.
 *  - A speech or notes problem that lasts reaches the lens as an `error`, said once; the server only logs it.
 */

const HISTORY_LINES = 16;
/** No audio for this long ends the utterance in progress: the page paused or the link went silent. */
const AUDIO_GAP_MS = 1000;
/** A conversation ends after this long without speech; the next words start a new note. */
const IDLE_END_MS = 10 * 60_000;
const IDLE_CHECK_MS = 30_000;

export const NO_VAULT_STATUS = "Connect a notes vault on your phone to save meetings.";
export const NO_NAME_STATUS = "Add your name on your phone to use notes recall.";
export const VAULT_ERROR = "Cannot save to your notes vault. This conversation is not saved. Check the vault on your phone, then hold to save.";
const SAVE_ERROR = "Could not save the meeting. Hold to try again.";
/** An Obsidian index older than this is named on the lens, so old notes are not taken for new ones. */
/**
 * Notes indexed from an Obsidian vault. The plugin already sent their heads, so reading costs no call: the cap is the
 * mailbox index's own limit (`IndexSchema`), not the GitHub scan's.
 */
export const OBSIDIAN_MAX_NOTES = 20_000;

export const OLD_INDEX_MS = 24 * 60 * 60_000;

export type AnswersEngineOptions = {
  /** Where parsed notes are kept between visits. Default: IndexedDB. */
  cache?: () => NoteCache;
  /** The relay and the index cache of an Obsidian vault. Default: this build's relay, IndexedDB. */
  mailbox?: Omit<MailboxStoreOptions, "http" | "now">;
  audioGapMs?: number;
  idleMs?: number;
  segmenter?: Partial<SegmenterOptions>;
};

type Settings = SettingsOf<"answers">;

/** A lasting trouble at the notes place that the user can fix: told on the lens once. */
const lastingVault = (error: unknown): boolean => (error instanceof HttpError && [401, 403, 404].includes(error.status)) || isLastingMailbox(error);

export function createAnswersEngine(options: AnswersEngineOptions = {}): EngineFactory<Settings> {
  return (ctx: EngineContext<Settings>): Engine => {
    const { settings } = ctx;
    const key = settings.claudeKey?.trim() ?? "";
    const speech = settings.speech && settings.speech.key.trim() ? { ...settings.speech, key: settings.speech.key.trim() } : null;
    if (!key || !speech) {
      // The set-up screen has the real message; this keeps the engine safe when it is started without keys.
      ctx.emit({ type: "error", message: setupMessage("answers") });
      return { onMessage: () => undefined, stop: () => undefined };
    }

    const userName = settings.userName?.trim() || "the wearer";
    const context = settings.context?.trim() || NO_CONTEXT;
    const send = (message: ServerMessage): void => ctx.emit(message);
    const date = (): Date => new Date(ctx.now());

    // The notes: the place, the recall index (only with recall folders and the wearer's name), the meetings.
    const place = settings.vault?.kind === "github" || settings.vault?.kind === "obsidian" ? settings.vault : null;
    const store = vaultStoreFor(place ?? undefined, ctx.fetch, { ...options.mailbox, now: ctx.now });
    const mailbox = place?.kind === "obsidian" ? (store as MailboxStore) : null;
    const meetings = place ? place.meetingsFolder.trim().replace(/^\/+|\/+$/g, "") || "Meetings" : null;
    const config = settings.userName?.trim() ? recallConfigFor(settings) : null;
    let vaultTold: string | null = null;
    /** The age of the Obsidian index was told on the lens (once per visit). */
    let ageTold = false;
    const vault =
      store && config && place
        ? new RemoteVault(config, store, (options.cache ?? browserNoteCache)(), {
            // The cache key of an Obsidian vault is a hash of its code, never the code itself.
            scope: place.kind === "github" ? `${place.repo}@${place.branch}` : `obsidian:${codeTag(place.code)}`,
            now: ctx.now,
            // Reading the mailbox index costs no call, so the whole index is taken in one scan.
            ...(mailbox ? { maxNotes: OBSIDIAN_MAX_NOTES, maxReads: OBSIDIAN_MAX_NOTES, maxBytes: Number.POSITIVE_INFINITY } : {}),
            onProblem: (error) => {
              const text = describeVaultError(error, place.kind);
              if (lastingVault(error) && text !== vaultTold) {
                vaultTold = text;
                send({ type: "error", message: text });
              }
            },
          })
        : null;
    const recorder = store && meetings !== null ? new MeetingRecorder(store, meetings) : null;
    let pastMeetings = "";
    const pastMeetingsInclude = (title: string): boolean => pastMeetings.includes(`### ${title}\n`);

    const segmenter = new Segmenter((segment) => enqueue(segment), options.segmenter);
    /** Transcriptions run one at a time so lines stay in order. */
    let queue: Promise<void> = Promise.resolve();
    let history: TranscriptLine[] = [];
    /** Claude requests that are still running, by answer id. */
    const liveAnswers = new Map<number, () => void>();
    let answerId = 0;
    let closed = false;
    let gapTimer: ReturnType<typeof setTimeout> | null = null;
    /** lastActivity of a conversation the vault refused: the idle timer does not retry it (a new line, a long press or a close does). */
    let idleFailedAt = 0;
    /** The graph last sent: its signature, and which recall subject is which node. */
    let sentGraph: SentGraph | null = null;
    let graphCache: { index: object; graph: VaultGraph; signature: string } | null = null;
    /** The name of each cue sent with a person graph → that person's subject id, for `recall_open`. */
    const explored = new Map<string, string>();
    /** The speech problem the lens was told about; cleared by the next line that goes through. */
    let speechTold: string | null = null;

    const recall = vault ? new RecallTracker(() => vault.index, { cue: vault.config.cue, skipMeeting: pastMeetingsInclude, topicLines: HISTORY_LINES }) : null;

    // ---- The graph ----

    /** The graph of the index in use, rebuilt only when the index is. Never throws: a broken vault sends no graph. */
    function currentGraph(): { graph: VaultGraph; signature: string } | null {
      try {
        const index = vault?.index;
        if (!vault || !index) return null;
        if (graphCache?.index !== index) {
          const graph = buildGraph(index, vault.notes);
          graphCache = { index, graph, signature: JSON.stringify([graph.nodes, graph.links, graph.total]) };
        }
        return graphCache;
      } catch (error) {
        log.warn("vault graph failed; the page gets no graph", { error: String(error) });
        return null;
      }
    }

    /** Sends the vault graph when it differs from the one the page has. */
    function sendGraph(): void {
      if (closed) return;
      const current = currentGraph();
      if (!current || current.signature === sentGraph?.base) return;
      if (!sentGraph && current.graph.nodes.length === 0) return;
      sentGraph = { base: current.signature, graph: current.graph, pinned: [] };
      send({ type: "vault_graph", nodes: current.graph.nodes, links: current.graph.links, total: current.graph.total });
    }

    /** Sends a cue, with the person's node in the vault graph and the person's own graph when the vault knows them. */
    function sendRecall(cue: Cue, subject: string | undefined): void {
      const index = vault?.index;
      // A subject outside the page's graph gets a node first, so the cue opens the Recall graph view.
      if (vault && index && subject !== undefined && sentGraph) {
        const next = graphForCue(index, vault.notes, sentGraph, subject, strongestKeys(index, vault.notes, subject, ctx.now(), vault.diary));
        sentGraph = next.sent;
        if (next.changed) send({ type: "vault_graph", nodes: next.sent.graph.nodes, links: next.sent.graph.links, total: next.sent.graph.total });
      }
      const node = subject === undefined ? undefined : sentGraph?.graph.ids.get(subject);
      const graph = vault && index && subject && index.subjects.get(subject)?.kind === "person" ? recallGraph(index, vault.notes, subject, ctx.now(), vault.diary) : undefined;
      if (graph && subject) explored.set(cue.name, subject);
      send({ type: "recall", ...cue, ...(node === undefined ? {} : { id: node }), ...(graph ? { graph } : {}) });
    }

    /** Rescans the vault (throttled inside); when the index changed, the page gets the new graph if it differs. */
    function rescan(force = false): void {
      void vault?.refresh(force).then((changed) => {
        if (changed) sendGraph();
        tellIndexAge();
      });
    }

    /** An old or offline Obsidian index is named once, so the wearer knows the notes may be behind. */
    function tellIndexAge(): void {
      const info = mailbox?.indexInfo();
      if (!info || ageTold || closed) return;
      const age = ctx.now() - info.at;
      if (!info.offline && age < OLD_INDEX_MS) return;
      ageTold = true;
      send({ type: "status", text: info.offline ? `No connection. Using notes from ${describeAge(age)}.` : `Notes from Obsidian are from ${describeAge(age)}. Open Obsidian to update them.` });
    }

    /** Titles of the vault notes whose extracts go with a request, in the order of the audit list. At most 6. */
    function noteTitles(paths: string[]): string[] {
      if (!vault || paths.length === 0) return [];
      try {
        const index = vault.index;
        if (!index) return [];
        const byPath = new Map(vault.notes.map((note) => [note.path, note]));
        const titles = [...paths].sort().flatMap((path) => {
          const note = byPath.get(path);
          return note ? [nodeTitle(note)] : [];
        });
        // The rule of the graph: a title that names a blocked note is not sent.
        return [...new Set(titles.filter((title) => title !== "" && !namesBlocked(index, title)))].slice(0, 6);
      } catch (error) {
        log.warn("vault note titles failed; the answer goes without them", { error: String(error) });
        return [];
      }
    }

    async function refreshPastMeetings(): Promise<void> {
      if (store && meetings !== null) pastMeetings = await recentMeetings(store, meetings);
    }

    // ---- Lines in, answers out ----

    function enqueue(segment: Segment): void {
      const speaker = dominantSpeaker(segment.speakers);
      const at = date();
      queue = queue.then(async () => {
        try {
          const text = await transcribe(segment.pcm, speech!, ctx.fetch, undefined, recall?.namePrompt() ?? "");
          if (speechTold !== null) {
            // The speech service works again: the error leaves the lens.
            speechTold = null;
            send({ type: "status", text: "Listening…" });
          }
          if (!text) return;
          recorder?.add({ at, speaker, text });
          onUtterance(text, speaker);
        } catch (error) {
          log.warn("transcription failed", { error: String(error) });
          const message = describeError(error, "Speech");
          if (message !== speechTold) {
            speechTold = message;
            send({ type: "error", message });
          }
        }
      });
    }

    /** `typed`: a question from the phone page, answered however short it is. */
    function onUtterance(text: string, speaker: Speaker, typed = false): void {
      history = [...history, { speaker, text }].slice(-HISTORY_LINES);
      send({ type: "utterance", text, speaker });
      const cue = recall?.observe(text, { typed, now: ctx.now() }) ?? null;
      if (cue) sendRecall(cue, recall?.subjectOf(cue.name));
      // Only lines from someone else can be questions for the wearer.
      if (closed || speaker === "self" || (!typed && text.split(/\s+/).length < 3)) {
        // No request goes out for this line, so a rescan cannot delay one. Throttled inside to one per minute.
        rescan();
        return;
      }

      const id = ++answerId;
      const live = (): boolean => liveAnswers.has(id);
      let answer = "";
      send({ type: "thinking", id });
      // Built here, from the index in memory: nothing on the answer path waits for the network.
      const recalled = recall?.context(text, { now: ctx.now() }) ?? NO_RECALL;
      recorder?.addRecalled(recalled.paths);
      const notes = noteTitles(recalled.paths);
      const system = buildSystemPrompt({ userName, context, pastMeetings, vaultRecall: vault !== null });
      const cancel = streamAnswer(ctx.fetch, key, system, userContent(history, recalled.text, currentTime(date())), {
        onNone: () => {
          if (!live()) return;
          liveAnswers.delete(id);
          // An older line can still be waiting for its answer; stay in "thinking" until all have decided.
          if (liveAnswers.size === 0) send({ type: "answer_none", id });
          // This request has decided: a rescan now cannot delay it.
          rescan();
        },
        onStart: () => {
          if (!live()) return;
          // Only now is this line known to be a question: it replaces the answers to older lines.
          for (const [older, cancelOlder] of liveAnswers) {
            if (older >= id) continue;
            liveAnswers.delete(older);
            cancelOlder();
          }
          send({ type: "answer_start", id, question: text, ...(notes.length > 0 ? { notes } : {}) });
        },
        onDelta: (delta) => {
          if (!live()) return;
          answer += delta;
          send({ type: "answer_delta", id, text: delta });
        },
        onDone: () => {
          if (!live()) return;
          liveAnswers.delete(id);
          send({ type: "answer_done", id });
          recorder?.addAnswer({ at: date(), question: text, answer });
          rescan();
        },
        onError: (message) => {
          if (!live()) return;
          send({ type: "error", message });
          // A refusal calls onDone right after this, in the same tick; a failed request does not.
          queueMicrotask(() => liveAnswers.delete(id));
        },
      });
      liveAnswers.set(id, cancel);
    }

    // ---- Meetings ----

    async function endMeeting(): Promise<void> {
      // First, before any await: names said from now on belong to the next conversation.
      recall?.reset();
      if (!recorder) {
        send({ type: "status", text: NO_VAULT_STATUS });
        return;
      }
      try {
        const saving = recorder.finish((lines: NoteLine[]) => summarize(ctx.fetch, key, userName, lines));
        // finish() has taken its lines; what is heard from now on belongs to the next conversation.
        history = [];
        const saved = await saving;
        if (!saved) {
          send({ type: "status", text: "Nothing to save yet." });
          return;
        }
        send({ type: "status", text: `Saved: ${saved.title}` });
        await refreshPastMeetings();
        // Index the new meeting note now, not at the next throttled rescan.
        rescan(true);
      } catch (error) {
        log.error("saving meeting failed", { error: String(error) });
        if (error instanceof VaultWriteError) idleFailedAt = recorder.lastActivity;
        send({ type: "error", message: error instanceof VaultWriteError ? VAULT_ERROR : SAVE_ERROR });
      }
    }

    const idleTimer = setInterval(() => {
      const last = recorder?.lastActivity ?? 0;
      if (last > 0 && last !== idleFailedAt && ctx.now() - last > (options.idleMs ?? IDLE_END_MS)) void endMeeting();
    }, IDLE_CHECK_MS);

    // ---- Start ----

    send({ type: "status", text: "Listening…" });
    const wantsRecall = place?.kind === "obsidian" || (place?.kind === "github" && place.recallFolders.length > 0);
    if (wantsRecall && !config) send({ type: "status", text: NO_NAME_STATUS });
    sendGraph();
    // The first scan runs in the background; until it ends there is no cue and no <vault_notes> block.
    rescan(true);
    void refreshPastMeetings();

    return {
      onMessage(message) {
        if (closed) return;
        switch (message.type) {
          case "reset":
            history = [];
            recall?.reset();
            break;
          case "recall_shown":
            recall?.shown(message.name);
            break;
          case "recall_open":
            send({ type: "recall_detail", name: message.name, id: message.id, ...recallDetail(vault?.index ?? null, vault?.notes ?? [], explored.get(message.name), message.id, ctx.now(), vault?.diary) });
            break;
          case "end_meeting":
            // Let the utterance in progress and the queued transcriptions land in this note first.
            segmenter.flush();
            void queue.then(() => endMeeting());
            break;
          case "ask":
            onUtterance(message.text, "other", true);
            break;
          default:
            break;
        }
      },

      onBinary(data) {
        if (closed || data.length < 3) return;
        segmenter.push(data.subarray(1), speakerFromCode(data[0]));
        if (gapTimer) clearTimeout(gapTimer);
        gapTimer = setTimeout(() => segmenter.flush(), options.audioGapMs ?? AUDIO_GAP_MS);
      },

      stop() {
        if (closed) return;
        closed = true;
        clearInterval(idleTimer);
        if (gapTimer) clearTimeout(gapTimer);
        segmenter.flush();
        for (const cancel of liveAnswers.values()) cancel();
        liveAnswers.clear();
        // Let the last transcription land, then save (as the server does when the socket closes).
        void queue.then(() => endMeeting());
      },
    };
  };
}

export const answersEngine = createAnswersEngine();

/** A short tag of a pairing code for cache keys (FNV-1a): tells vaults apart without keeping the code. */
function codeTag(code: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < code.length; i++) hash = Math.imul(hash ^ code.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(36);
}
