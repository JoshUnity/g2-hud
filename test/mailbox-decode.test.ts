import { describe, expect, it } from "vitest";
import { MAILBOX_VERSION, MailboxError, NoteSchema, deriveKeys, newCode, open, type MailboxKeys } from "../src/core/mailbox";

/** A blob sealed with the right code whose content is not what `seal` writes: it must be a MailboxError, not a crash. */

/** Encrypts `content` exactly as `seal` does, but without gzip or JSON. */
async function sealRaw(keys: MailboxKeys, content: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode(`${keys.room}|note`);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, keys.key, content));
  const out = new Uint8Array(1 + iv.length + cipher.length);
  out[0] = MAILBOX_VERSION;
  out.set(iv, 1);
  out.set(cipher, 1 + iv.length);
  return out;
}

async function gzip(text: string): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function expectUnreadable(blob: Uint8Array, keys: MailboxKeys): Promise<void> {
  const error = await open(keys, "note", blob, NoteSchema).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(MailboxError);
  expect((error as MailboxError).message).toBe("The mailbox holds data this version cannot read.");
  // No HTTP status: the inbox skips the note until restart instead of retrying it every sync.
  expect((error as MailboxError).status).toBeUndefined();
}

describe("open with content that decrypts but does not decode", () => {
  it("throws a MailboxError for data that is not gzip", async () => {
    const keys = await deriveKeys(newCode());
    await expectUnreadable(await sealRaw(keys, new TextEncoder().encode('{"v":1}')), keys);
  });

  it("throws a MailboxError for gzip that is not JSON", async () => {
    const keys = await deriveKeys(newCode());
    await expectUnreadable(await sealRaw(keys, await gzip("not json {")), keys);
  });
});
