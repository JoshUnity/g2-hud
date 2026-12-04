import { ZodError } from "zod";
import { HttpError } from "../../server/open/http";

/**
 * A failed call to a third-party API in plain words, for the lens, the phone status and the Test button.
 * `service` is what the user knows it as: "Flight data", "Traffic data", "Map data".
 * The text never holds a key: HttpError names only the host.
 */
export function describeError(error: unknown, service: string): string {
  if (error instanceof HttpError) {
    if (error.status === 401 || error.status === 403) return `${service} key was refused. Check it on your phone.`;
    if (error.status === 402) return `${service} credits are used up.`;
    if (error.status === 429) return `Too many ${service.toLowerCase()} requests. Waiting.`;
    return `${service} had an error (HTTP ${error.status}).`;
  }
  if (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError")) return `${service} did not answer in time.`;
  if (error instanceof ZodError || error instanceof SyntaxError) return `${service} sent an answer this app cannot read.`;
  return `No connection to ${service.toLowerCase()}.`;
}

/** A refused key or used-up credits stay wrong until the user acts, so the lens says so. A network blip does not. */
export function isLasting(error: unknown): boolean {
  return error instanceof HttpError && (error.status === 401 || error.status === 402 || error.status === 403);
}
