import { describe, expect, it } from "vitest";
import { MailboxError, NoteSchema, deriveKeys, formatCode, newCode, normalizeCode, open, seal } from "../src/core/mailbox";

describe("pairing codes", () => {
  it("makes 20-character codes that normalize to themselves", () => {
    for (let i = 0; i < 50; i++) {
      const code = newCode();
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{20}$/);
      expect(normalizeCode(formatCode(code).toLowerCase())).toBe(code);
    }
  });
  it("reads O as 0 and I, L as 1, and rejects bad input", () => {
    expect(normalizeCode("oooo0-IIII1-LLLL1-ABCDE")).toBe("000001111111111ABCDE");
    expect(normalizeCode("short")).toBeNull();
    expect(normalizeCode("UUUUU-UUUUU-UUUUU-UUUUU")).toBeNull();
  });
});

describe("keys and sealing", () => {
  it("derives a stable room that does not contain the code", async () => {
    const code = newCode();
    const a = await deriveKeys(code);
    const b = await deriveKeys(formatCode(code));
    expect(a.room).toBe(b.room);
    expect(a.auth).toBe(b.auth);
    expect(a.room).toMatch(/^[0-9a-f]{32}$/);
    expect(a.room.toUpperCase()).not.toContain(code.slice(0, 8));
  });
  it("round-trips a note, and refuses another code, another kind and a changed byte", async () => {
    const keys = await deriveKeys(newCode());
    const note = { v: 1 as const, at: 1, path: "Meetings/2026-12-04 Café.md", text: "Résumé ✓\n".repeat(50) };
    const blob = await seal(keys, "note", note);
    expect(await open(keys, "note", blob, NoteSchema)).toEqual(note);
    await expect(open(await deriveKeys(newCode()), "note", blob, NoteSchema)).rejects.toBeInstanceOf(MailboxError);
    await expect(open(keys, "index", blob, NoteSchema)).rejects.toBeInstanceOf(MailboxError);
    const bad = blob.slice();
    bad[20]! ^= 1;
    await expect(open(keys, "note", bad, NoteSchema)).rejects.toBeInstanceOf(MailboxError);
  });
});
