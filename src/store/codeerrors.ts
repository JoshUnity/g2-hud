import { HttpError } from "../../server/open/http";
import { describeError } from "./errors";
import { ClaudeError } from "./codeclaude";

/** Limits of one task, as names. Hitting one ends the task with a plain note. */
export const MAX_ROUNDS = 40;
export const MAX_OUTPUT_TOKENS = 16_000;
export const MAX_READ_BYTES = 200_000;
export const MAX_FILES_PER_TASK = 30;

export type Service = "Claude" | "GitHub" | "Speech";

/** A failure with the service it came from, so a network error can say which one was unreachable. */
export class ServiceFailure extends Error {
  constructor(
    readonly service: Service,
    readonly reason: unknown,
  ) {
    super(`${service} call failed`);
    this.name = "ServiceFailure";
  }
}

/**
 * A failed call in plain words for the lens, the phone and the Test button. The text never holds a key or token:
 * the errors name only the host.
 */
export function describeCodeError(error: unknown, service: Service): string {
  if (error instanceof ServiceFailure) return describeCodeError(error.reason, error.service);
  if (error instanceof ClaudeError) {
    if (error.kind === "credits") return "Claude credits are used up. Add credit in the Anthropic Console.";
    if (error.status === 401 || error.status === 403) return "Claude key was refused. Check it on your phone.";
    if (error.status === 429) return "Claude is busy (rate limit). Try again in a minute.";
    if (error.kind === "overloaded" || error.status >= 500) return "Claude is overloaded. Try again soon.";
    if (error.status === 404) return "Claude does not know this model. Pick another on your phone.";
    return `Claude refused the request (HTTP ${error.status}).`;
  }
  if (service === "GitHub" && error instanceof HttpError) {
    if (error.status === 401) return "GitHub refused the token. Check it on your phone.";
    if (error.status === 403) return "GitHub token has no access to this repository, or lacks a permission. Check it on your phone.";
    if (error.status === 404) return "GitHub cannot find the repository or the branch, or the token cannot see it.";
    if (error.status === 409 || error.status === 422) return "The file changed on GitHub, or the request was refused. Ask again.";
    if (error.status === 429) return "GitHub rate limit reached. Try again later.";
    return `GitHub had an error (HTTP ${error.status}).`;
  }
  // "No connection to claude." would lower-case a name: say it as it is written.
  return describeError(error, service).replace(/^No connection to .*\.$/, `No connection to ${service}.`);
}
