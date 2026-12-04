import { describe, expect, it } from "vitest";
import { NAME_PROMPT_CHARS, RecallTracker, buildIndex, fold, namePrompt, soundKey, spokenSubjects } from "../server/recall";
import { isBlocked, parseNote, type BlockedNote, type VaultNote } from "../server/vaultparse";
import { transcribe } from "../src/store/speech";

/**
 * Speech-to-text writes "Catrin" for "Katrin": recall finds the person by a sound-alike name, and the transcription
 * gets the vault's names as its prompt. Made-up vaults.
 */

const CONFIG = { people: ["People"], meetings: "Meetings", exclude: [] as string[] };
const NOW = new Date(2026, 11, 4, 12).getTime();

/** Katrin Jansen is well known (a rich note, two meetings, linked); Catrin Vos is a bare contact. */
const KARLA = `---\ntags: [person]\naliases: ["Kaja Jansen"]\n---\nKatrin Jansen runs the bakery in Ghent. She works with [[Tom Baker]].\n`;
const CARLA = `---\ntags: [person]\n---\nCatrin Vos.\n`;
const TOM = `---\ntags: [person]\n---\nTom Baker is a carpenter. He made the counter for [[Katrin Jansen]].\n`;
const meeting = (day: number) => `---\ntags: [meeting]\npeople: ["Katrin Jansen", "Tom Baker"]\n---\n## Summary\n\nKatrin Jansen planned the counter.\n`;
const SECRET = `---\nrecall: false\ntags: [person]\n---\nMira Secret.\n`;
const OWN = `---\ntags: [person]\n---\nJosh Hendriks. Me.\n`;

function vaultOf(files: Record<string, string>) {
  const notes: VaultNote[] = [];
  const blocked: BlockedNote[] = [];
  for (const [path, text] of Object.entries(files)) {
    const note = parseNote(path, text, 0, CONFIG);
    if (!note) continue;
    if (isBlocked(note)) blocked.push(note);
    else notes.push(note as VaultNote);
  }
  return buildIndex(notes, blocked, ["Josh Hendriks"]);
}

const BOTH = {
  "People/Katrin Jansen.md": KARLA,
  "People/Catrin Vos.md": CARLA,
  "People/Tom Baker.md": TOM,
  "People/Josh Hendriks.md": OWN,
  "People/Mira Secret.md": SECRET,
  "Meetings/2026-11-20 10-00 Counter.md": meeting(20),
  "Meetings/2026-11-22 10-00 Counter check.md": meeting(22),
};

const idOf = (index: ReturnType<typeof vaultOf>, name: string) => index.names.get(fold(name))!.id!;

describe("sound-alike names", () => {
  it("keys names by sound: c/k/q, ph/f, y/i, doubled letters, a final h", () => {
    expect(soundKey("catrin")).toBe(soundKey("katrin"));
    expect(soundKey("stephy")).toBe(soundKey("steffi"));
    expect(soundKey("sarah")).toBe(soundKey("sara"));
    expect(soundKey("phillip")).toBe(soundKey("filip"));
    expect(soundKey("tom baker")).not.toBe(soundKey("tim baker"));
  });

  it("finds the only person whose name sounds alike when no name matches", () => {
    const index = vaultOf({ "People/Katrin Jansen.md": KARLA, "People/Tom Baker.md": TOM });
    const katrin = idOf(index, "Katrin Jansen");
    expect(spokenSubjects(index, "Have you talked to Catrin today?")).toEqual([katrin]);
    expect(spokenSubjects(index, "Have you talked to Catrin Janssen today?")).toEqual([katrin]);
    // Lower case is not a name; a typed line never goes by sound.
    expect(spokenSubjects(index, "a catrin")).toEqual([]);
    const tracker = new RecallTracker(() => index, { cue: true, topicLines: 16 });
    expect(tracker.observe("Have you talked to Catrin today?", { now: NOW })?.name).toBe("Katrin Jansen");
    expect(new RecallTracker(() => index, { cue: true, topicLines: 16 }).observe("Have you talked to Catrin today?", { now: NOW, typed: true })).toBeNull();
  });

  it("with Katrin and Catrin both in the vault: the one mentioned earlier, else the better connected", () => {
    const index = vaultOf(BOTH);
    const katrin = idOf(index, "Katrin Jansen");
    const catrin = idOf(index, "Catrin Vos");
    expect(spokenSubjects(index, "Have you talked to Catrin today?")).toEqual([katrin]);
    expect(spokenSubjects(index, "Have you talked to Katrin today?")).toEqual([katrin]);
    expect(spokenSubjects(index, "Have you talked to Catrin today?", (id) => id === catrin)).toEqual([catrin]);
    // In a conversation: Catrin Vos was named in full, so a later "Catrin" is her.
    const tracker = new RecallTracker(() => index, { cue: true, topicLines: 16 });
    expect(tracker.observe("I met Catrin Vos at the market.", { now: NOW })?.name).toBe("Catrin Vos");
    expect(spokenSubjects(index, "Catrin said hello.", (id) => id === catrin)).toEqual([catrin]);
    // A typed line takes the name as written.
    expect(new RecallTracker(() => index, { cue: true, topicLines: 16 }).observe("Did Catrin call?", { now: NOW, typed: true })?.name).toBe("Catrin Vos");
  });

  it("never resolves by sound to or past a blocked name", () => {
    const index = vaultOf({ ...BOTH, "People/Mira Secret.md": SECRET, "People/Myra Lane.md": `---\ntags: [person]\n---\nMyra Lane.\n` });
    expect(spokenSubjects(index, "I saw Mira Secret.")).toEqual([]);
    // "Myra Secret" sounds like the blocked "Mira Secret": nothing, even though "Myra" is a person.
    expect(spokenSubjects(index, "I saw Myra Secret.")).toEqual([]);
    const tracker = new RecallTracker(() => index, { cue: true, topicLines: 16 });
    expect(tracker.observe("I saw Mira Secret yesterday.", { now: NOW })).toBeNull();
  });
});

describe("the name prompt for speech-to-text", () => {
  it("lists the vault's people, best connected first, with alias first names, never blocked or own, within 800 characters", () => {
    const index = vaultOf(BOTH);
    const prompt = namePrompt(index);
    expect(prompt.startsWith("Names: Katrin Jansen, ")).toBe(true);
    expect(prompt).toContain("Kaja");
    expect(prompt).toContain("Catrin Vos");
    expect(prompt).not.toMatch(/Mira|Secret|Josh/);
    expect(prompt.endsWith(".")).toBe(true);
    const big: Record<string, string> = { ...BOTH };
    for (let i = 0; i < 200; i++) big[`People/Person${i} Longname.md`] = `---\ntags: [person]\n---\nPerson${i} Longname.\n`;
    expect(namePrompt(vaultOf(big)).length).toBeLessThanOrEqual(NAME_PROMPT_CHARS);
  });

  it("puts the people named in this conversation first", () => {
    const index = vaultOf(BOTH);
    const tracker = new RecallTracker(() => index, { cue: true, topicLines: 16 });
    tracker.observe("I met Catrin Vos at the market.", { now: NOW });
    expect(tracker.namePrompt().startsWith("Names: Catrin Vos, Katrin Jansen")).toBe(true);
  });

  it("goes to the transcription service as its prompt field", async () => {
    let form: FormData | null = null;
    const fetchFn = (async (_url: string, init: RequestInit) => {
      form = init.body as FormData;
      return new Response(JSON.stringify({ text: "Katrin" }), { status: 200 });
    }) as never;
    await transcribe(new Uint8Array(3200), { provider: "groq", key: "k" }, fetchFn, 1000, "Names: Katrin Jansen.");
    expect(form!.get("prompt")).toBe("Names: Katrin Jansen.");
    await transcribe(new Uint8Array(3200), { provider: "groq", key: "k" }, fetchFn, 1000);
    expect(form!.has("prompt")).toBe(false);
  });
});
