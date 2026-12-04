import { HttpError } from "../../../server/open/http";
import { callClaude, CLAUDE_MODELS, DEFAULT_MODEL } from "../codeclaude";
import { describeCodeError } from "../codeerrors";
import { describeError } from "../errors";
import { GitHubApi } from "../github";
import type { SpeechSettings } from "../settings";
import { testSpeech } from "../speech";
import type { TestResult, Values } from "./model";

/** The Test buttons of the Code app: one cheap call each, in plain words, never throwing. */

const noValue = (what: string): TestResult => ({ ok: false, message: `Paste your ${what} first.` });

export async function testClaude(values: Values, fetchFn: typeof fetch): Promise<TestResult> {
  const key = (values.claudeKey ?? "").trim();
  if (!key) return noValue("key");
  const chosen = CLAUDE_MODELS.find((m) => m.value === values.model);
  try {
    // One word in, one token out: the cheapest call that proves the key and the model.
    await callClaude({ fetch: fetchFn, key, model: chosen?.value ?? DEFAULT_MODEL, maxTokens: 1, messages: [{ role: "user", content: "Hi" }] });
    return { ok: true, message: `Key works. ${(chosen ?? CLAUDE_MODELS[0]).label.split(" (")[0]} answered.` };
  } catch (error) {
    return { ok: false, message: describeCodeError(error, "Claude") };
  }
}

export async function testCodeSpeech(values: Values, fetchFn: typeof fetch): Promise<TestResult> {
  const key = (values.key ?? "").trim();
  if (!key) return noValue("key");
  try {
    await testSpeech({ provider: values.provider as SpeechSettings["provider"], key }, fetchFn);
    return { ok: true, message: "Key works." };
  } catch (error) {
    return { ok: false, message: describeError(error, "Speech") };
  }
}

/** Reads the repository and the branch, and checks that the token can write. It does not write. */
export async function testGitHub(values: Values, fetchFn: typeof fetch): Promise<TestResult> {
  const token = (values.token ?? "").trim();
  const repo = (values.repo ?? "").trim();
  const branch = (values.branch ?? "").trim() || "main";
  if (!token) return noValue("token");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return { ok: false, message: "Write the repository as owner/name." };
  const api = new GitHubApi({ fetch: fetchFn, token, repo });
  let info;
  try {
    info = await api.repo();
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return { ok: false, message: `GitHub cannot find ${repo}, or the token has no access to it. Make the token reach this one repository.` };
    return { ok: false, message: describeCodeError(error, "GitHub") };
  }
  try {
    await api.branchSha(branch);
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return { ok: false, message: `The repository was found, but not the branch ${branch}.` };
    return { ok: false, message: describeCodeError(error, "GitHub") };
  }
  if (info.permissions?.push !== true) {
    return { ok: false, message: "The repository and branch were found, but the token cannot write. Give it Contents: Read and write, and Pull requests: Read and write." };
  }
  return { ok: true, message: "The repository and branch were found, and the token can write." };
}
