import { describe, expect, it } from "vitest";
import { ANSWERS_SETUP } from "../src/store/setup/answers";
import { testAnswersSpeech, testClaudeKey, testVault } from "../src/store/setup/answerstests";
import { SETUPS, setupFor } from "../src/store/setup/apps";
import { applySection, effectiveValues, guideFor, hasSaved, isVisible, removeSection, sectionValues, validate, type Section } from "../src/store/setup/model";
import { SCHEMAS, isReady, missing } from "../src/store/settings";
import { statusFromMessage } from "../src/store/status";
import { splitFolders } from "../src/store/vaultscan";
import { claudeError, GITHUB } from "./answerskit";
import { repoFetch } from "./githubkit";
import { fakeFetch, ok, status } from "./storekit";

const [claude, speech, about, vault] = ANSWERS_SETUP.sections as [Section, Section, Section, Section];

describe("the Answers set-up screen", () => {
  it("is registered, with four sections in order", () => {
    expect(SETUPS.answers).toBe(ANSWERS_SETUP);
    expect(setupFor("answers").sections.map((s) => s.id)).toEqual(["claude", "speech", "about", "vault"]);
    expect([claude, speech, about, vault].map((s) => !!s.optional)).toEqual([false, false, true, true]);
  });

  it("tells the user where the cost goes, and that a claude.ai login does not work", () => {
    expect(claude.about).toContain("your own Claude Console account");
    const guide = guideFor(claude, {});
    expect(guide.text).toContain("claude.ai subscription login does not work here");
    expect(guide.href).toBe("https://console.anthropic.com/");
  });

  it("points to the right place for each speech service", () => {
    expect(guideFor(speech, { provider: "groq" }).href).toBe("https://console.groq.com/keys");
    expect(guideFor(speech, { provider: "openai" }).href).toBe("https://platform.openai.com/api-keys");
  });

  it("explains the token the GitHub vault needs, and nothing for 'none'", () => {
    expect(guideFor(vault, { kind: "github" }).text).toContain("fine-grained token");
    expect(guideFor(vault, { kind: "github" }).text).toContain("Contents: Read and write");
    expect(guideFor(vault, { kind: "none" }).href).toBeUndefined();
  });

  it("writes copy of short sentences with no emoji", () => {
    const all = JSON.stringify(ANSWERS_SETUP, (_k, v) => (v instanceof RegExp ? "" : v));
    expect(all).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(all).not.toContain("utilize");
  });
});

describe("saving the sections", () => {
  it("keeps the Claude key, the speech service and the about text as settings that fit the schema", () => {
    let s = applySection<"answers">(claude, {}, { claudeKey: " sk-ant-1 " });
    s = applySection<"answers">(speech, s, { provider: "openai", key: "sk-2" });
    s = applySection<"answers">(about, s, { userName: "Josh", context: "Designer." });
    expect(s).toEqual({ claudeKey: "sk-ant-1", speech: { provider: "openai", key: "sk-2" }, userName: "Josh", context: "Designer." });
    expect(SCHEMAS.answers.safeParse(s).success).toBe(true);
    expect(isReady("answers", s)).toBe(true);
    // The optional text can be emptied again.
    expect(applySection<"answers">(about, s, { userName: "", context: "" })).toEqual({ claudeKey: "sk-ant-1", speech: { provider: "openai", key: "sk-2" } });
  });

  it("saves a GitHub vault, with the folders as a list", () => {
    const values = { kind: "github", token: "ghp-1", repo: "me/notes", branch: "main", meetingsFolder: "Meetings", recallFolders: "People, Projects/Work ,," };
    const s = applySection<"answers">(vault, {}, values);
    const parsed = SCHEMAS.answers.parse(s);
    expect(parsed.vault).toEqual({ kind: "github", token: "ghp-1", repo: "me/notes", branch: "main", meetingsFolder: "Meetings", recallFolders: ["People", "Projects/Work"] });
    // What was saved shows as the text the user typed.
    expect(sectionValues(vault, parsed)).toMatchObject({ kind: "github", repo: "me/notes", recallFolders: "People, Projects/Work" });
    expect(hasSaved(vault, parsed)).toBe(true);
  });

  it("falls back to the 'Meetings' folder and no recall when those fields are empty", () => {
    const s = applySection<"answers">(vault, {}, { kind: "github", token: "t", repo: "me/notes", branch: "main", meetingsFolder: "", recallFolders: "" });
    expect(SCHEMAS.answers.parse(s).vault).toMatchObject({ meetingsFolder: "Meetings", recallFolders: [] });
  });

  it("keeps only the choice for None, and drops what the GitHub fields held", () => {
    const github = applySection<"answers">(vault, {}, { kind: "github", token: "t", repo: "me/notes", branch: "main", meetingsFolder: "M", recallFolders: "A" });
    const none = applySection<"answers">(vault, github, { kind: "none", token: "t", repo: "me/notes", branch: "main", meetingsFolder: "M", recallFolders: "A" });
    expect(none).toEqual({ vault: { kind: "none" } });
    expect(SCHEMAS.answers.safeParse(none).success).toBe(true);
    expect(missing("answers", { claudeKey: "k", speech: { provider: "groq", key: "k" }, vault: { kind: "none" } })).toEqual([]);
  });

  it("removes a section with its key", () => {
    const s = applySection<"answers">(vault, applySection<"answers">(claude, {}, { claudeKey: "k" }), { kind: "github", token: "t", repo: "a/b", branch: "main" });
    expect(removeSection<"answers">(vault, s)).toEqual({ claudeKey: "k" });
    expect(removeSection<"answers">(claude, s)).toEqual({ vault: s.vault });
  });

  it("asks for the GitHub token when the vault needs it", () => {
    expect(missing("answers", { claudeKey: "k", speech: { provider: "groq", key: "k" }, vault: { ...GITHUB, token: "" } })).toEqual(["GitHub token"]);
  });
});

describe("the fields that wait for a choice", () => {
  const fields = Object.fromEntries(vault.fields.map((f) => [f.id, f]));

  it("show only for GitHub", () => {
    for (const id of ["token", "repo", "branch", "meetingsFolder", "recallFolders"]) {
      expect(isVisible(fields[id]!, { kind: "none" })).toBe(false);
      expect(isVisible(fields[id]!, { kind: "github" })).toBe(true);
    }
    expect(isVisible(fields.kind!, { kind: "none" })).toBe(true);
  });

  it("are not checked while hidden", () => {
    expect(validate(vault, { kind: "none", token: "", repo: "", branch: "" })).toEqual({});
  });

  it("are checked for GitHub", () => {
    expect(validate(vault, { kind: "github", token: "", repo: "nope", branch: "" })).toEqual({ token: "Paste your key.", repo: "Write it as owner/name.", branch: "Fill this in." });
    expect(validate(vault, { kind: "github", token: "t", repo: "me/notes", branch: "main", meetingsFolder: "", recallFolders: "" })).toEqual({});
  });

  it("start with the 'None' choice, branch 'main' and folder 'Meetings'", () => {
    expect(sectionValues(vault, {})).toEqual({ kind: "none", code: "", obsidianMeetingsFolder: "Meetings", token: "", repo: "", branch: "main", meetingsFolder: "Meetings", recallFolders: "" });
  });

  it("keep a saved token when the user types nothing", () => {
    const saved = { kind: "github", token: "ghp-saved", repo: "me/notes", branch: "main", meetingsFolder: "Meetings", recallFolders: "" };
    expect(effectiveValues(vault, saved, { kind: "github", token: "" }).token).toBe("ghp-saved");
  });
});

describe("folders typed as text", () => {
  it("are split, trimmed and de-duplicated, and '.' means the whole repository", () => {
    expect(splitFolders("People, Projects/ , /Notes,People")).toEqual(["People", "Projects", "Notes"]);
    expect(splitFolders(".")).toEqual([""]);
    expect(splitFolders(" , ")).toEqual([]);
  });
});

describe("the Test buttons", () => {
  it("Claude: one call with one output token", async () => {
    const f = fakeFetch(() => ok({ content: [] }));
    expect(await testClaudeKey({ claudeKey: "sk-ant-1" }, f)).toEqual({ ok: true, message: "Key works." });
    expect(f.calls).toHaveLength(1);
    expect(JSON.parse(f.calls[0]!.body!)).toMatchObject({ max_tokens: 1 });
    expect(f.calls[0]!.headers["anthropic-dangerous-direct-browser-access"]).toBe("true");
  });

  it("Claude: says what is wrong in plain words and never holds the key", async () => {
    expect(await testClaudeKey({ claudeKey: "" }, fakeFetch(() => status(200)))).toEqual({ ok: false, message: "Paste your key first." });
    const refused = await testClaudeKey({ claudeKey: "sk-ant-secret" }, fakeFetch(() => claudeError(401, "authentication_error")));
    expect(refused).toEqual({ ok: false, message: "Claude key was refused. Check it on your phone." });
    const broke = await testClaudeKey({ claudeKey: "sk-ant-secret" }, fakeFetch(() => claudeError(400, "invalid_request_error", "Your credit balance is too low")));
    expect(broke.message).toBe("Claude credits are used up.");
    const offline = await testClaudeKey({ claudeKey: "sk-ant-secret" }, (() => Promise.reject(new TypeError("offline"))) as unknown as typeof fetch);
    expect(offline).toEqual({ ok: false, message: "No connection to Claude." });
    expect(JSON.stringify([refused, broke, offline])).not.toContain("secret");
  });

  it("Speech: tests the key of the chosen service", async () => {
    const f = fakeFetch(() => ok({ text: "" }));
    expect(await testAnswersSpeech({ provider: "openai", key: "k" }, f)).toEqual({ ok: true, message: "Key works." });
    expect(f.calls[0]!.url).toContain("api.openai.com");
    expect(await testAnswersSpeech({ provider: "groq", key: "k" }, fakeFetch(() => status(401)))).toEqual({ ok: false, message: "Speech key was refused. Check it on your phone." });
    expect((await testAnswersSpeech({ provider: "groq", key: "" }, f)).ok).toBe(false);
  });

  it("Vault: None needs no call", async () => {
    const f = fakeFetch(() => status(500));
    expect((await testVault({ kind: "none" }, f)).ok).toBe(true);
    expect(f.calls).toHaveLength(0);
  });

  it("Vault: reads the branch and counts the notes", async () => {
    const r = repoFetch({ files: { "People/A.md": "a", "People/B.md": "b", "Other/C.md": "c", "x.txt": "t" } });
    const values = { kind: "github", token: "ghp-good", repo: "me/notes", branch: "main", recallFolders: "People" };
    expect(await testVault(values, r.fetch)).toEqual({ ok: true, message: "Connected. 2 notes found in the recall folders." });
    expect(await testVault({ ...values, recallFolders: "" }, r.fetch)).toEqual({ ok: true, message: "Connected. 3 notes found." });
    // Nothing is written by a test.
    expect(r.calls.some((c) => c.method !== "GET")).toBe(false);
  });

  it("Vault: warns when the token cannot write", async () => {
    const r = repoFetch({ files: { "a.md": "a" }, readOnly: true });
    const result = await testVault({ kind: "github", token: "ghp-good", repo: "me/notes", branch: "main" }, r.fetch);
    expect(result.ok).toBe(false);
    expect(result.message).toBe("1 note found. The token can read but not write. Give it Contents: Read and write.");
  });

  it("Vault: names a wrong token, repository or branch", async () => {
    const r = repoFetch({ files: { "a.md": "a" } });
    const base = { kind: "github", token: "ghp-good", repo: "me/notes", branch: "main" };
    expect((await testVault({ ...base, token: "ghp-bad" }, r.fetch)).message).toBe("GitHub token was refused. Check it on your phone.");
    expect((await testVault({ ...base, repo: "me/other" }, r.fetch)).message).toContain("did not find that repository or branch");
    expect((await testVault({ ...base, branch: "gone" }, r.fetch)).message).toContain("did not find that repository or branch");
    expect((await testVault({ ...base, repo: "bad" }, r.fetch)).message).toBe("Write the repository as owner/name.");
    expect((await testVault({ ...base, token: "" }, r.fetch)).message).toBe("Paste your token first.");
  });
});

describe("the live status of Answers", () => {
  it("is 'Listening' after the greeting, and a problem after an error", () => {
    expect(statusFromMessage("answers", { type: "status", text: "Listening…" })).toEqual({ kind: "live", text: "Listening" });
    expect(statusFromMessage("answers", { type: "status", text: "Saved: x" })).toBeNull();
    expect(statusFromMessage("answers", { type: "error", message: "Claude credits are used up." })).toEqual({ kind: "problem", text: "Claude credits are used up." });
    expect(statusFromMessage("sky", { type: "status", text: "Listening…" })).toBeNull();
  });
});
