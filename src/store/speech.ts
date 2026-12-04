import { z } from "zod";
import { HttpError, retryAfterMs, type Fetch } from "../../server/open/http";
import { cleanTranscript } from "../core/transcript";
import type { SpeechSettings } from "./settings";

/**
 * Speech-to-text for the store build: the page sends the audio to the service the user chose, with the user's key.
 * Both services take the same request (the OpenAI transcription API).
 */

export const SAMPLE_RATE = 16_000;

/** The endpoint and the model of each service. */
export const SPEECH_SERVICES: Record<SpeechSettings["provider"], { url: string; model: string; name: string }> = {
  groq: { url: "https://api.groq.com/openai/v1/audio/transcriptions", model: "whisper-large-v3-turbo", name: "Groq" },
  openai: { url: "https://api.openai.com/v1/audio/transcriptions", model: "whisper-1", name: "OpenAI" },
};

const ResponseSchema = z.object({ text: z.string() });

/** Wraps 16-bit mono PCM in a WAV header. */
export function toWav(pcm: Uint8Array, sampleRate = SAMPLE_RATE): Uint8Array<ArrayBuffer> {
  const wav = new Uint8Array(44 + pcm.length);
  const view = new DataView(wav.buffer);
  const ascii = (at: number, text: string): void => {
    for (let i = 0; i < text.length; i++) wav[at + i] = text.charCodeAt(i);
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + pcm.length, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, pcm.length, true);
  wav.set(pcm, 44);
  return wav;
}

/**
 * The text of 16 kHz s16le mono PCM, with Whisper's non-speech markers removed ("" for silence).
 * Throws `HttpError` on a refusal (use `describeError(error, "Speech")` for the words to show).
 */
export async function transcribe(pcm: Uint8Array, speech: SpeechSettings, fetchFn: Fetch, timeoutMs = 20_000, prompt = ""): Promise<string> {
  const service = SPEECH_SERVICES[speech.provider];
  const form = new FormData();
  form.append("file", new Blob([toWav(pcm)], { type: "audio/wav" }), "audio.wav");
  form.append("model", service.model);
  form.append("response_format", "json");
  form.append("temperature", "0");
  // The transcription API's `prompt`: how the vault spells its people's names. Whisper reads at most 224 tokens of it.
  if (prompt) form.append("prompt", prompt);
  const res = await fetchFn(service.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${speech.key}` },
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new HttpError(res.status, `HTTP ${res.status} from ${new URL(service.url).host}`, retryAfterMs(res.headers.get("retry-after")));
  }
  return cleanTranscript(ResponseSchema.parse(await res.json()).text);
}

/** One cheap call that proves the key: half a second of silence. Throws like `transcribe`. */
export async function testSpeech(speech: SpeechSettings, fetchFn: Fetch): Promise<void> {
  await transcribe(new Uint8Array(SAMPLE_RATE), speech, fetchFn);
}
