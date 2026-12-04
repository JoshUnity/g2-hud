/**
 * One merge rule for every note the apps write into the vault: generated text sits in a section between two
 * markers, `<!-- <id>:start -->` and `<!-- <id>:end -->`. A new run replaces only its own section.
 * The wearer's own text in the note is never changed.
 *
 * Section ids in use: web-profile, mined, contact, linkedin, instagram, commitments, decisions, timeline, digest, captured.
 */

const ID = /^[a-z][a-z0-9-]{0,30}$/;

function checked(id: string): string {
  if (!ID.test(id)) throw new Error(`Bad section id: ${id}`);
  return id;
}

export const sectionStart = (id: string): string => `<!-- ${checked(id)}:start -->`;
export const sectionEnd = (id: string): string => `<!-- ${checked(id)}:end -->`;

/** Text from outside (the web, a model, a file) as one safe line: no line breaks and no HTML comment, so it cannot forge a marker. */
export const oneLine = (text: string): string => text.replace(/<!--|-->/g, "").replace(/\s+/g, " ").trim();

/** `body` (Markdown, without markers) as a section with its markers. */
export const wrapSection = (id: string, body: string): string => `${sectionStart(id)}\n${body.replace(/<!--|-->/g, "").trim()}\n${sectionEnd(id)}`;

/** The body of a note's section (without the markers), or null when the note has no such section. */
export function readSection(note: string, id: string): string | null {
  const from = note.indexOf(sectionStart(id));
  const to = from < 0 ? -1 : note.indexOf(sectionEnd(id), from);
  if (from < 0 || to < 0) return null;
  return note.slice(from + sectionStart(id).length, to).trim();
}

/** The note with its section `id` replaced by `section` (markers included), or with the section added at the end when it has none. */
export function mergeSection(note: string, id: string, section: string): string {
  const start = sectionStart(id);
  const end = sectionEnd(id);
  const from = note.indexOf(start);
  const to = from < 0 ? -1 : note.indexOf(end, from + start.length);
  if (from >= 0 && to > from) return note.slice(0, from) + section + note.slice(to + end.length);
  return note.replace(/\s*$/, "") + "\n\n" + section + "\n";
}
