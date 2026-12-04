import { aircraftProvider } from "../aircraft";
import { describeError } from "../errors";
import { browserFetch } from "../osint";
import { chatErrorText, defaultModel, isChatProvider, probeChat } from "../chat";
import type { AircraftSettings, SpeechSettings } from "../settings";
import { testSpeech } from "../speech";
import { tomtom } from "../traffic";
import type { TestResult, Values } from "./model";

/**
 * The Test buttons: one real, cheap call each. They say in plain words what happened and never throw.
 * A place with air traffic and roads, so a working key has something to answer with.
 */
const HEATHROW = { lat: 51.47, lon: -0.4543 };
const AMSTERDAM = { lat: 52.3731, lon: 4.8922 };

const noKey = (what: string): TestResult => ({ ok: false, message: `Paste your ${what} first.` });

export async function testAircraft(values: Values, fetchFn: typeof fetch): Promise<TestResult> {
  const key = (values.key ?? "").trim();
  if (!key) return noKey("key");
  try {
    // 2 nm: the smallest answer that can still hold a plane, so a call that bills by the plane stays cheap.
    const provider = aircraftProvider({ provider: values.provider as AircraftSettings["provider"], key }, browserFetch(fetchFn));
    const planes = await provider.fetchAircraft(HEATHROW, 2);
    return { ok: true, message: planes.length ? `Key works. ${planes.length} aircraft near London Heathrow.` : "Key works." };
  } catch (error) {
    return { ok: false, message: describeError(error, "Flight data") };
  }
}

export async function testTraffic(values: Values, fetchFn: typeof fetch): Promise<TestResult> {
  const key = (values.tomtomKey ?? "").trim();
  if (!key) return noKey("key");
  try {
    const items = await tomtom(browserFetch(fetchFn), key).load(AMSTERDAM, Date.now(), 1000);
    return { ok: true, message: items.length ? `Key works. ${items.length} incidents near Amsterdam.` : "Key works." };
  } catch (error) {
    return { ok: false, message: describeError(error, "Traffic data") };
  }
}

export async function testHackosChat(values: Values, fetchFn: typeof fetch): Promise<TestResult> {
  const key = (values.key ?? "").trim();
  if (!key) return noKey("key");
  const provider = isChatProvider(values.provider) ? values.provider : "anthropic";
  const model = (values.model ?? "").trim() || defaultModel(provider);
  try {
    // One message, one token out: the cheapest call that proves the key and the model name.
    await probeChat(fetchFn, { provider, key, model });
    return { ok: true, message: "Key works." };
  } catch (error) {
    return { ok: false, message: chatErrorText(error, model) };
  }
}

export async function testHackosSpeech(values: Values, fetchFn: typeof fetch): Promise<TestResult> {
  const key = (values.key ?? "").trim();
  if (!key) return noKey("key");
  try {
    await testSpeech({ provider: values.provider as SpeechSettings["provider"], key }, fetchFn);
    return { ok: true, message: "Key works." };
  } catch (error) {
    return { ok: false, message: describeError(error, "Speech") };
  }
}
