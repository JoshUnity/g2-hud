import type { AppName, Settings, SettingsOf } from "../settings";
import type { IconName } from "./icons";

/**
 * What the set-up screen shows, as data. An app is a list of sections (one per connection: "Flight data",
 * "Traffic"); a section is a short explanation, a link to where the key comes from, some fields, and an
 * optional Test. The screen (mount.ts) turns this into a form, so a new app is a new `AppSetup`, not new UI.
 *
 * Fields know where their value lives in the app's settings (`path`), so reading, saving and removing a
 * section need no code of their own.
 */

export type Values = Record<string, string>;
export type Option = { value: string; label: string };

export type Field = {
  /** Unique in the app; the key of `Values`. */
  id: string;
  label: string;
  /** "secret": a password input, masked after saving. "choice": a segmented control over `options`. */
  kind: "secret" | "text" | "textarea" | "choice";
  /** Where the value sits in the settings object, such as ["aircraft", "key"]. */
  path: readonly string[];
  help?: string;
  placeholder?: string;
  options?: readonly Option[];
  /** The value of a field that is not saved yet (a choice starts here). */
  defaultValue?: string;
  /**
   * The default of a field that depends on a choice (the model of a provider). Used while the user has not typed
   * a value, and again when the choice changes, so a saved value of another service is not carried over.
   */
  defaultFor?: (values: Values) => string;
  required?: boolean;
  maxLength?: number;
  pattern?: { re: RegExp; message: string };
  /**
   * The field shows only while the choice field `field` holds `value` (a hidden field is not checked and not saved).
   * Two fields for different choices may share a `path` (the meetings folder of each place).
   */
  showWhen?: { field: string; value: string };
  /** Presentation only: a text that works like a key (a pairing code). The list row shows it masked. */
  masked?: boolean;
};

/** Where to get the key. A guide with no link is only a note. */
export type Guide = { text: string; linkLabel?: string; href?: string };
export type TestResult = { ok: boolean; message: string };

export type Section = {
  id: string;
  title: string;
  /** What this connection is for, in one or two short sentences. */
  about: string;
  /** Where to get the key. A function when it depends on a choice (the provider). */
  /** Optional: a section with nothing to look up (a name) has none. */
  guide?: Guide | ((values: Values) => Guide);
  fields: readonly Field[];
  /** True when the app works without this section. */
  optional?: boolean;
  /** Presentation only: the icon of the section's row in the list. */
  icon?: IconName;
  /** Presentation only: a few words under the title of the row ("Writes the answers"). */
  summary?: string;
  /** One real, cheap call with these values. Never throws: a failure is `{ ok: false, message }`. */
  test?: (values: Values, fetchFn: typeof fetch) => Promise<TestResult>;
};

/** `tagline` is presentation only: what the app shows on the glasses, in a few words. */
export type AppSetup = { app: AppName; intro: string; tagline?: string; sections: readonly Section[] };

// ---- Paths --------------------------------------------------------------------------

type Tree = Record<string, unknown>;
const isTree = (v: unknown): v is Tree => typeof v === "object" && v !== null && !Array.isArray(v);

export function getPath(root: unknown, path: readonly string[]): unknown {
  let at: unknown = root;
  for (const key of path) {
    if (!isTree(at)) return undefined;
    at = at[key];
  }
  return at;
}

/** A copy of `root` with `value` at `path` (or the key removed when `value` is undefined). `root` is not changed. */
export function setPath<T extends object>(root: T, path: readonly string[], value: unknown): T {
  const [head, ...rest] = path;
  if (head === undefined) return root;
  const copy: Tree = { ...(root as Tree) };
  if (rest.length === 0) {
    if (value === undefined) delete copy[head];
    else copy[head] = value;
  } else {
    const child = isTree(copy[head]) ? copy[head] : {};
    copy[head] = setPath(child, rest, value);
  }
  return copy as T;
}

// ---- Values and settings ---------------------------------------------------------------

/** A saved list (such as folders) shows as one comma-separated text. */
const text = (v: unknown): string => (typeof v === "string" ? v : Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").join(", ") : "");

/** False for a field that waits for another field's choice. */
export const isVisible = (field: Field, values: Values): boolean => !field.showWhen || values[field.showWhen.field] === field.showWhen.value;

/** The values of a section as the settings hold them. A missing value is the field's default, or "". */
export function sectionValues(section: Section, settings: object): Values {
  return Object.fromEntries(section.fields.map((f) => [f.id, text(getPath(settings, f.path)) || f.defaultValue || ""]));
}

/** True when the settings hold something for this section (a saved key, or any text). Choices alone do not count. */
export function hasSaved(section: Section, settings: object): boolean {
  return section.fields.some((f) => f.kind !== "choice" && text(getPath(settings, f.path)).trim() !== "");
}

/** The settings with these values written in. An empty optional value is removed. */
export function applySection<A extends AppName>(section: Section, settings: SettingsOf<A>, values: Values): SettingsOf<A> {
  let next: object = settings;
  // A shown field wins over a hidden one at the same path, so the hidden ones go first.
  const ordered = [...section.fields.filter((f) => !isVisible(f, values)), ...section.fields.filter((f) => isVisible(f, values))];
  for (const f of ordered) {
    const v = (values[f.id] ?? "").trim();
    next = setPath(next, f.path, !isVisible(f, values) || (v === "" && !f.required) ? undefined : v);
  }
  return next as SettingsOf<A>;
}

/** The settings without this section: the top-level key of each of its fields goes. */
export function removeSection<A extends AppName>(section: Section, settings: SettingsOf<A>): SettingsOf<A> {
  let next: object = settings;
  for (const root of new Set(section.fields.map((f) => f.path[0]!))) next = setPath(next, [root], undefined);
  return next as SettingsOf<A>;
}

/** Plain messages by field id; empty when the values are fine. */
export function validate(section: Section, values: Values): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const f of section.fields) {
    if (!isVisible(f, values)) continue;
    const v = (values[f.id] ?? "").trim();
    if (f.required && v === "") errors[f.id] = f.kind === "secret" ? "Paste your key." : "Fill this in.";
    else if (f.maxLength !== undefined && v.length > f.maxLength) errors[f.id] = `Use ${f.maxLength} characters or fewer.`;
    else if (v !== "" && f.pattern && !f.pattern.re.test(v)) errors[f.id] = f.pattern.message;
  }
  return errors;
}

/** What the user sees of a saved key: dots and the last 4 characters. A short key shows only dots. */
export function maskKey(key: string): string {
  const k = key.trim();
  return k.length >= 8 ? `•••• ${k.slice(-4)}` : "••••";
}

/** Typed values win; a secret field the user did not touch keeps the saved value. */
export function effectiveValues(section: Section, saved: Values, typed: Values): Values {
  const base = plainValues(section, saved, typed);
  const choiceChanged = section.fields.some((f) => f.kind === "choice" && base[f.id] !== saved[f.id]);
  for (const f of section.fields) {
    if (!f.defaultFor || (typed[f.id] ?? "").trim() !== "") continue;
    base[f.id] = !choiceChanged && (saved[f.id] ?? "").trim() !== "" ? saved[f.id]! : f.defaultFor(base);
  }
  return base;
}

const plainValues = (section: Section, saved: Values, typed: Values): Values =>
  Object.fromEntries(section.fields.map((f) => [f.id, (typed[f.id] ?? "").trim() !== "" || f.kind !== "secret" ? (typed[f.id] ?? saved[f.id] ?? "") : (saved[f.id] ?? "")]));

export const guideFor = (section: Section, values: Values): Guide =>
  typeof section.guide === "function" ? section.guide(values) : (section.guide ?? { text: "", linkLabel: "", href: "" });

/** True when a section the app needs is not complete yet (a key is missing, or a required field is empty). */
export const needsSetup = (section: Section, settings: object): boolean => !section.optional && Object.keys(validate(section, sectionValues(section, settings))).length > 0;

export type { Settings };
