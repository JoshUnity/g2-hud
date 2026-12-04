import { claudeMessage, testClaude } from "../answerclaude";
import { describeError } from "../errors";
import type { SpeechSettings } from "../settings";
import { testSpeech } from "../speech";
import { fetchHttp, normalizeCode } from "../../core/mailbox";
import { describeAge, describeMailboxError, mailboxStore, type MailboxStoreOptions } from "../mailboxstore";
import { describeVaultError, githubStore } from "../vaultstore";
import { splitFolders } from "../vaultscan";
import type { TestResult, Values } from "./model";

/** The Test buttons of Answers: one real, cheap call each. They say in plain words what happened and never throw. */

const noKey = (what: string): TestResult => ({ ok: false, message: `Paste your ${what} first.` });

export async function testClaudeKey(values: Values, fetchFn: typeof fetch): Promise<TestResult> {
  const key = (values.claudeKey ?? "").trim();
  if (!key) return noKey("key");
  try {
    await testClaude(fetchFn, key);
    return { ok: true, message: "Key works." };
  } catch (error) {
    return { ok: false, message: claudeMessage(error) };
  }
}

export async function testAnswersSpeech(values: Values, fetchFn: typeof fetch): Promise<TestResult> {
  const key = (values.key ?? "").trim();
  if (!key) return noKey("key");
  try {
    await testSpeech({ provider: values.provider as SpeechSettings["provider"], key }, fetchFn);
    return { ok: true, message: "Key works." };
  } catch (error) {
    return { ok: false, message: describeError(error, "Speech") };
  }
}

/**
 * Obsidian: downloads the index the plugin sent and says how many notes it holds and how old it is.
 * GitHub: reads the repository's branch and counts the notes. Nothing is written.
 * `mailbox` sets the relay, the clock and the index cache (tests).
 */
export async function testVault(values: Values, fetchFn: typeof fetch, mailbox: Omit<MailboxStoreOptions, "http"> = {}): Promise<TestResult> {
  if (values.kind === "obsidian") return testObsidian(values, fetchFn, mailbox);
  if (values.kind !== "github") return { ok: true, message: "No vault. Answers will not save meetings or use notes." };
  const token = (values.token ?? "").trim();
  const repo = (values.repo ?? "").trim();
  const branch = (values.branch ?? "").trim() || "main";
  if (!token) return noKey("token");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return { ok: false, message: "Write the repository as owner/name." };
  try {
    const store = githubStore({ token, repo, branch }, fetchFn);
    const info = await store.repoInfo();
    const folders = splitFolders(values.recallFolders ?? "");
    const files = await store.list(folders.length > 0 ? folders : [""]);
    const where = folders.length > 0 ? " in the recall folders" : "";
    const found = `${files.length} ${files.length === 1 ? "note" : "notes"} found${where}.`;
    if (info.canWrite === false) return { ok: false, message: `${found} The token can read but not write. Give it Contents: Read and write.` };
    return { ok: true, message: `Connected. ${found}${store.incomplete?.() ? " The repository is large: some notes are left out." : ""}` };
  } catch (error) {
    return { ok: false, message: describeVaultError(error) };
  }
}

async function testObsidian(values: Values, fetchFn: typeof fetch, options: Omit<MailboxStoreOptions, "http">): Promise<TestResult> {
  const typed = (values.code ?? "").trim();
  if (!typed) return { ok: false, message: "Paste the pairing code from the plugin first." };
  const code = normalizeCode(typed);
  if (!code) return { ok: false, message: "This is not a pairing code. Copy it again from the plugin." };
  const now = options.now ?? Date.now;
  try {
    const info = await mailboxStore(code, { ...options, http: fetchHttp(fetchFn) }).check();
    const notes = `${info.notes} ${info.notes === 1 ? "note" : "notes"}`;
    return { ok: true, message: `Found ${notes} in ${info.vault || "your vault"}, updated ${describeAge(now() - info.at)}.` };
  } catch (error) {
    return { ok: false, message: describeMailboxError(error) };
  }
}
