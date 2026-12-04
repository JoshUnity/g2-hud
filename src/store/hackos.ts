import { CAP_NOTE, DISCARD_NOTE, MAX_RECORDING_MS, MAX_TURNS, PUSH_MS, StreamMeter, answerStats, chatMessages, storeSystemPrompt } from "../core/hackchat";
import { HackViewSchema, type ClientMessage, type HackView } from "../core/protocol";
import type { Engine, EngineContext, EngineFactory } from "./backend";
import { callChat, chatErrorText, defaultModel, parseChatStream, type ChatTarget } from "./chat";
import { describeError } from "./errors";
import { setupMessage, type SettingsOf } from "./settings";
import { SAMPLE_RATE, transcribe } from "./speech";

/**
 * The HackOS engine of the store build: what `HackSession` and `HackBrain` do on the Mac server, in the page.
 * It reads the same `hack_*` messages, keeps the same conversation and sends the whole `HackView` on every change.
 *
 * What differs from the server, and why:
 *  - The model is a hosted one (Anthropic, OpenRouter, OpenAI or Groq) with the user's key. There is no sleeping GPU,
 *    so the "waking" state is never entered: a slow first byte stays "thinking". The view schema still allows it.
 *  - No retry loop. A failed call is one error on the lens; the user asks again. A paid API should not retry by itself.
 *  - Speech goes to Groq or OpenAI as one clip per hold. The server's energy detector cuts a hold into utterances;
 *    here a clip with no loud part is dropped before the call (same floor as the detector), so silence costs nothing.
 *  - One page, one conversation: no shared recorder across connections.
 */

type Settings = SettingsOf<"hackos">;

/** No reply from the service in this time. */
const REPLY_MS = 60_000;
/** No bytes for this long in the middle of an answer. */
const STALL_MS = 45_000;
const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000;
/** The audio of a hold is kept up to its cap; later frames are dropped (the cap timer ends the hold anyway). */
const MAX_PCM_BYTES = MAX_RECORDING_MS * BYTES_PER_MS;
/** A clip shorter than this is a tap or a cough. Same as the server's detector. */
const MIN_SPEECH_MS = 400;
/** The server's detector floor: the level (RMS of 16-bit samples) below which nothing counts as speech. */
const MIN_LEVEL = 400;
const WINDOW_SAMPLES = SAMPLE_RATE / 10;

export const NO_SPEECH_NOTE = "Didn't catch that. Hold and speak again.";
export const EMPTY_ANSWER_NOTE = "The model returned no text. Ask again.";
export const STALLED_NOTE = "The model stopped answering part way. Ask again.";
export const STREAM_NOTE = "Chat stopped with an error. Ask again.";
export const SLOW_NOTE = "The model did not answer in time. Ask again.";

/** An error with a message that is ready to show on the glasses. */
class HackError extends Error {}

/** True when some 100 ms stretch of 16-bit little-endian PCM reaches the speech floor. */
export function hasSpeech(pcm: Uint8Array): boolean {
  if (pcm.length < MIN_SPEECH_MS * BYTES_PER_MS) return false;
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const samples = Math.floor(pcm.length / 2);
  for (let at = 0; at < samples; at += WINDOW_SAMPLES) {
    const end = Math.min(samples, at + WINDOW_SAMPLES);
    let sum = 0;
    for (let i = at; i < end; i++) {
      const s = view.getInt16(i * 2, true);
      sum += s * s;
    }
    if (Math.sqrt(sum / (end - at)) >= MIN_LEVEL) return true;
  }
  return false;
}

export function createHackosEngine(ctx: EngineContext<Settings>): Engine {
  const { chat, speech } = ctx.settings;
  const userName = ctx.settings.userName?.trim() || "the user";
  const key = chat?.key.trim() ?? "";
  const target: ChatTarget | null = chat && key ? { provider: chat.provider, key, model: chat.model.trim() || defaultModel(chat.provider) } : null;
  let stopped = false;

  let view: HackView = {
    state: target ? "idle" : "off",
    model: target?.model ?? "",
    prompt: "",
    answer: "",
    stats: "",
    error: target ? "" : setupMessage("hackos"),
    startedAt: null,
    history: [],
  };
  const blank = (): HackView => ({ state: target ? "idle" : "off", model: view.model, prompt: "", answer: "", stats: "", error: view.state === "off" ? view.error : "", startedAt: null, history: [] });

  let abort: AbortController | null = null;
  let pushTimer: ReturnType<typeof setTimeout> | null = null;
  let recording = false;
  let capTimer: ReturnType<typeof setTimeout> | null = null;
  let frames: Uint8Array[] = [];
  let frameBytes = 0;
  /** Speech that is being transcribed; hack_stop cancels it. */
  let pendingSpeech: { cancelled: boolean } | null = null;

  const busy = (): boolean => view.state === "thinking" || view.state === "waking" || view.state === "answering";

  const push = (): void => {
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = null;
    if (stopped) return;
    // The same check the server's clients make: a view that does not pass never reaches the page.
    ctx.emit({ type: "hack", data: HackViewSchema.parse(view) });
  };

  /** `now: false` holds the push back for PUSH_MS, so a fast stream does not redraw the lens on every chunk. */
  const set = (patch: Partial<HackView>, now = true): void => {
    view = { ...view, ...patch };
    if (now) push();
    else pushTimer ??= setTimeout(push, PUSH_MS);
  };

  /** Push-to-talk feedback: recording, transcribing, or back to rest with a note. */
  const setInput = (state: "recording" | "transcribing" | "idle", note = ""): void => {
    if (view.state === "off" || busy()) return;
    set(state === "idle" ? { state: view.answer ? "done" : "idle", error: note } : { state, error: "" });
  };

  const stopAnswer = (): void => {
    if (!busy()) return;
    abort?.abort();
    abort = null;
    set({ state: view.answer ? "done" : "idle", stats: view.answer ? "stopped" : "", startedAt: null });
  };

  const reset = (): void => {
    abort?.abort();
    abort = null;
    view = blank();
    push();
  };

  async function read(response: Response, signal: AbortSignal, provider: ChatTarget["provider"]): Promise<{ answer: string; tokens: number | null; generatedMs: number }> {
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let answer = "";
    let stalled = false;
    const meter = new StreamMeter(ctx.now());
    for (;;) {
      // No bytes for STALL_MS: the stream has stalled. cancel() ends the pending read with done.
      const idle = setTimeout(() => {
        stalled = true;
        void reader.cancel().catch(() => undefined);
      }, STALL_MS);
      const { value, done } = await reader.read().finally(() => clearTimeout(idle));
      if (stalled) throw new HackError(STALLED_NOTE);
      if (signal.aborted) break;
      // At the end, flush the decoder and close the last line, so a final line without a newline still counts.
      const parsed = parseChatStream(provider, buffer + (done ? decoder.decode() + "\n" : decoder.decode(value, { stream: true })));
      buffer = parsed.rest;
      meter.add(parsed, ctx.now());
      if (parsed.deltas.length > 0) {
        answer += parsed.deltas.join("");
        set({ state: "answering", answer, rate: [...meter.rate] }, view.state !== "answering");
      }
      if (parsed.failed) throw new HackError(answer ? STALLED_NOTE : STREAM_NOTE);
      if (done || parsed.done) break;
    }
    return { answer, tokens: meter.tokens, generatedMs: meter.generatedMs };
  }

  async function run(prompt: string): Promise<void> {
    if (!target || view.state === "off") return;
    abort?.abort();
    const controller = new AbortController();
    abort = controller;
    const started = ctx.now();
    const context = view.history;
    set({ state: "thinking", prompt, answer: "", stats: "", error: "", startedAt: started, rate: [] });
    // The wait for the first reply is capped; the timer is cleared once the reply starts, so it never cuts a long answer.
    let timedOut = false;
    const replyTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REPLY_MS);
    try {
      const messages = chatMessages(storeSystemPrompt(new Date(ctx.now()), userName), context, prompt);
      const response = await callChat(ctx.fetch, target, messages, { signal: controller.signal });
      clearTimeout(replyTimer);
      if (!response.body) throw new HackError(EMPTY_ANSWER_NOTE);
      const { answer, tokens, generatedMs } = await read(response, controller.signal, target.provider);
      if (controller.signal.aborted) return;
      if (!answer.trim()) throw new HackError(EMPTY_ANSWER_NOTE);
      set({ state: "done", answer, stats: answerStats(generatedMs, tokens), startedAt: null, history: [...context, { prompt, answer }].slice(-MAX_TURNS) });
    } catch (error) {
      if (controller.signal.aborted && !timedOut) return; // stopped, or replaced by a newer message
      const message = error instanceof HackError ? error.message : timedOut ? SLOW_NOTE : chatErrorText(error, target.model);
      set({ state: "error", error: message, startedAt: null });
    } finally {
      clearTimeout(replyTimer);
      if (abort === controller) abort = null;
    }
  }

  // ---- Push to talk ------------------------------------------------------------------------

  /** Ends the recording and throws its audio away. */
  const discardSpeech = (note: string): void => {
    if (capTimer) clearTimeout(capTimer);
    capTimer = null;
    frames = [];
    frameBytes = 0;
    if (!recording) return;
    recording = false;
    setInput("idle", note);
  };

  const finishSpeech = async (): Promise<void> => {
    if (!recording) return;
    recording = false;
    if (capTimer) clearTimeout(capTimer);
    capTimer = null;
    setInput("transcribing");
    const pcm = new Uint8Array(frameBytes);
    let at = 0;
    for (const frame of frames) {
      pcm.set(frame, at);
      at += frame.length;
    }
    frames = [];
    frameBytes = 0;
    const mine = { cancelled: false };
    pendingSpeech = mine;
    let text = "";
    let note = "";
    if (!hasSpeech(pcm)) note = NO_SPEECH_NOTE;
    else if (!speech?.key.trim()) note = setupMessage("hackos");
    else {
      try {
        text = await transcribe(pcm, { ...speech, key: speech.key.trim() }, ctx.fetch);
      } catch (error) {
        note = describeError(error, "Speech");
      }
    }
    if (pendingSpeech === mine) pendingSpeech = null;
    if (mine.cancelled || stopped) return;
    if (!text) return setInput("idle", note || NO_SPEECH_NOTE);
    await run(text);
  };

  // The first view goes out at once, like the server's subscribe().
  push();

  return {
    onMessage(message: ClientMessage) {
      switch (message.type) {
        case "hack_ptt":
          if (message.on) {
            // A press while a recording is open: its release was lost. Start over, without what it heard.
            discardSpeech("");
            // Also while the last hold is still being transcribed: refused (the page refuses it too), so neither message is lost.
            if (busy() || view.state === "off" || pendingSpeech) return;
            recording = true;
            setInput("recording");
            capTimer = setTimeout(() => discardSpeech(CAP_NOTE), MAX_RECORDING_MS);
          } else if (message.discard) discardSpeech(DISCARD_NOTE); // a forced stop (an exit, the page's time limit)
          else void finishSpeech();
          break;
        case "hack_prompt":
          void run(message.text);
          break;
        case "hack_stop":
          if (pendingSpeech) {
            // A double tap while the speech is transcribed: drop it, so it is not sent to the model.
            pendingSpeech.cancelled = true;
            pendingSpeech = null;
            setInput("idle", "Cancelled.");
          }
          stopAnswer();
          break;
        case "hack_new":
          reset();
          break;
        default:
          break;
      }
    },
    onBinary(data) {
      // A speaker byte, then PCM. Under 3 bytes holds no sample.
      if (!recording || data.length < 3 || frameBytes >= MAX_PCM_BYTES) return;
      const pcm = data.slice(1);
      frames.push(pcm);
      frameBytes += pcm.length;
    },
    stop() {
      stopped = true;
      abort?.abort();
      abort = null;
      if (pendingSpeech) pendingSpeech.cancelled = true;
      if (capTimer) clearTimeout(capTimer);
      if (pushTimer) clearTimeout(pushTimer);
      capTimer = pushTimer = null;
    },
  };
}

export const hackosEngine: EngineFactory<Settings> = createHackosEngine;
