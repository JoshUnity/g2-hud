import { z } from "zod";
import { clip, editedLines, MAX_FOLDERS, visible } from "../core/codekit";
import { HttpError } from "../../server/open/http";
import { fromBase64, type GitHubApi, type TreeEntry } from "./github";
import type { ToolDefinition } from "./codeclaude";
import { MAX_FILES_PER_TASK, MAX_READ_BYTES } from "./codeerrors";

/**
 * The tools Claude has on the user's repository, on the GitHub API. Reads and searches run at once. Every write,
 * delete and the pull request is a `Change`: it is shown on the glasses in full, and runs only after an allow.
 * A `Change` holds exactly the checked values it will apply, so what was shown is what runs.
 */

const MAX_LIST = 300;
const MAX_READ_LINES = 2000;
const MAX_SEARCH_READS = 40;
const MAX_MATCHES = 30;
const SEARCH_BATCH = 8;
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "vendor", ".next", "coverage"]);
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|woff2?|ttf|otf|mp[34]|mov|wasm|lock|lockb|bin|exe|dll|so|dylib|class|jar|pyc)$/i;
const WORKFLOW_NOTE = "WARNING: this changes GitHub Actions, which can run code in your repository.";
export const BRANCH_PREFIX = "hud/";

/** Thrown when a limit of the task is reached: the task ends with the note. */
export class TaskLimit extends Error {}

export type Touch = { path: string; state: "read" | "edit" };
export type Outcome = { text: string; error?: boolean; touch?: Touch };
export type Applied = Outcome & { added: number; removed: number; pr?: string };
export type Change = {
  /** Upper case, 24 characters or fewer: "EDIT". */
  tool: string;
  /** One line, for the log and the tab menu. */
  summary: string;
  /** The whole change, as the wearer must see it. */
  text: string;
  workflow: boolean;
  run(): Promise<Applied>;
};
export type Prepared = { done: Outcome } | { change: Change };

const fail = (text: string): Prepared => ({ done: { text, error: true } });

// ---- Paths, branches, text --------------------------------------------------------------

/** A repository path: relative, with "/" only, and nothing that leaves the repository or reaches .git. */
export function checkPath(raw: string): { path: string } | { why: string } {
  const path = raw.trim();
  if (!path) return { why: "The path is empty." };
  if (path.length > 200) return { why: "The path is too long." };
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return { why: "Use a path relative to the repository root, such as src/app.ts." };
  if (path.includes("\\") || /[\u0000-\u001f\u007f]/.test(path)) return { why: "The path has a character that is not allowed." };
  const parts = path.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return { why: "The path must not contain empty, . or .. parts." };
  if (parts.some((p) => p.toLowerCase() === ".git")) return { why: "The .git folder is not available." };
  return { path };
}

export const isWorkflowPath = (path: string): boolean => /^\.github\/(workflows|actions)(\/|$)/i.test(path);

/** `hud/<short task slug>-<short id>` */
export function workBranch(prompt: string, id: string): string {
  const slug = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30)
    .replace(/-+$/g, "");
  return `${BRANCH_PREFIX}${slug || "task"}-${id}`;
}

export function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(3));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The text of file bytes, or why it is not text. */
export function decodeText(bytes: Uint8Array): { text: string } | { why: string } {
  if (bytes.includes(0)) return { why: "binary file" };
  try {
    return { text: decoder.decode(bytes) };
  } catch {
    return { why: "not UTF-8 text" };
  }
}

const countOf = (text: string, part: string): number => (part ? text.split(part).length - 1 : 0);

/** Top-level folders with a file count, as the view wants them: no hidden folders, at most MAX_FOLDERS (the fullest), in name order. */
export function treeOf(entries: Iterable<TreeEntry>): { name: string; files: number }[] {
  const counts = new Map<string, number>();
  for (const e of entries) {
    const at = e.path.indexOf("/");
    if (e.type !== "blob" || at < 1) continue;
    const name = e.path.slice(0, at);
    if (name.startsWith(".") || SKIP_DIRS.has(name) || name.length > 40) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts]
    .map(([name, files]) => ({ name, files }))
    .sort((a, b) => b.files - a.files || a.name.localeCompare(b.name))
    .slice(0, MAX_FOLDERS)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ---- Tool definitions ---------------------------------------------------------------------

const Path = z.string().max(400);
const Message = z.string().max(200).optional();
const Inputs = {
  list_files: z.object({ path: z.string().max(400).optional(), recursive: z.boolean().optional() }),
  read_file: z.object({ path: Path, start_line: z.number().int().min(1).optional(), end_line: z.number().int().min(1).optional() }),
  search_code: z.object({ query: z.string().min(1).max(200), path: z.string().max(400).optional() }),
  write_file: z.object({ path: Path, content: z.string(), message: Message }),
  edit_file: z.object({ path: Path, old_string: z.string(), new_string: z.string(), message: Message }),
  delete_file: z.object({ path: Path, message: Message }),
  open_pull_request: z.object({ title: z.string().trim().min(1).max(200), body: z.string().max(4000) }),
} as const;
export type ToolName = keyof typeof Inputs;

const str = (description: string) => ({ type: "string", description });
export const TOOLS: ToolDefinition[] = [
  {
    name: "list_files",
    description: "List the files of the repository. By default it lists one folder (its files and its sub-folders with file counts). Set recursive to list every file under the path.",
    input_schema: { type: "object", properties: { path: str("Folder, relative to the repository root. Omit for the root."), recursive: { type: "boolean" } } },
  },
  {
    name: "read_file",
    description: "Read a text file. Lines come back numbered; the numbers are not part of the file. Binary and very large files are refused.",
    input_schema: { type: "object", properties: { path: str("File path."), start_line: { type: "integer", minimum: 1 }, end_line: { type: "integer", minimum: 1 } }, required: ["path"] },
  },
  {
    name: "search_code",
    description: "Find files by name and lines by text (case-insensitive, literal text, not a regular expression). Reads the files of the work branch. For a big repository it reads only some files: narrow it with path.",
    input_schema: { type: "object", properties: { query: str("Text to find."), path: str("Only search under this folder.") }, required: ["query"] },
  },
  {
    name: "write_file",
    description: "Create a file or replace a whole file. One commit on the work branch. The person must approve it on glasses that show the full content, so keep files short. Prefer edit_file for changes to an existing file.",
    input_schema: { type: "object", properties: { path: str("File path."), content: str("The full new content."), message: str("Commit message, 72 characters or fewer.") }, required: ["path", "content"] },
  },
  {
    name: "edit_file",
    description: "Replace text in a file. old_string must match exactly once, so include enough surrounding text. One commit on the work branch. The person must approve it.",
    input_schema: {
      type: "object",
      properties: { path: str("File path."), old_string: str("The exact text to replace."), new_string: str("The new text."), message: str("Commit message, 72 characters or fewer.") },
      required: ["path", "old_string", "new_string"],
    },
  },
  {
    name: "delete_file",
    description: "Delete a file. One commit on the work branch. The person must approve it.",
    input_schema: { type: "object", properties: { path: str("File path."), message: str("Commit message, 72 characters or fewer.") }, required: ["path"] },
  },
  {
    name: "open_pull_request",
    description: "Open a pull request from the work branch into the base branch. Do this once, when the changes are done. The person must approve it.",
    input_schema: { type: "object", properties: { title: str("Short title."), body: str("What changed and why, in a few lines. Say that nothing was run or tested.") }, required: ["title", "body"] },
  },
];

/** One short line for the log, like the server's `describeTool`. */
export function describeStoreTool(name: string, input: unknown): string {
  const o = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const s = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : "");
  switch (name) {
    case "list_files":
      return `List ${s("path") || "files"}`;
    case "read_file":
      return `Read ${s("path")}`;
    case "search_code":
      return `Search “${clip(s("query"), 40)}”`;
    case "write_file":
      return `Write ${s("path")}`;
    case "edit_file":
      return `Edit ${s("path")}`;
    case "delete_file":
      return `Delete ${s("path")}`;
    case "open_pull_request":
      return `Open pull request: ${clip(s("title"), 50)}`;
    default:
      return clip(`${name} ${JSON.stringify(input)}`, 70);
  }
}

// ---- The workspace of one task -------------------------------------------------------------

export type WorkspaceOptions = {
  /** Reads: stop with the task. */
  read: GitHubApi;
  /** Writes: not cut off in the middle, so a stop never leaves a commit unknown. */
  write: GitHubApi;
  /** "owner/name" */
  repo: string;
  base: string;
  branch: string;
};

export class Workspace {
  private baseSha = "";
  private entries = new Map<string, TreeEntry>();
  private truncated = false;
  private made = false;
  private readonly touched = new Set<string>();
  readonly changed = new Set<string>();
  commits = 0;
  pr: string | null = null;

  constructor(private readonly o: WorkspaceOptions) {
    // Defence in depth: nothing below can write to the base branch, whatever the names are.
    if (!o.branch.startsWith(BRANCH_PREFIX) || o.branch === o.base) throw new Error("The work branch must differ from the base branch.");
  }

  get branch(): string {
    return this.o.branch;
  }
  get branchMade(): boolean {
    return this.made;
  }
  get tree(): { name: string; files: number }[] {
    return treeOf(this.entries.values());
  }
  /** The place a read looks at: the work branch once it exists, else the commit it will start from. */
  private get ref(): string {
    return this.made ? this.o.branch : this.baseSha;
  }

  /** The commit of the base branch and its file list. Called once, at the start of the task. */
  async load(): Promise<void> {
    this.baseSha = await this.o.read.branchSha(this.o.base);
    const t = await this.o.read.tree(this.baseSha);
    this.truncated = t.truncated;
    this.entries = new Map(t.entries.map((e) => [e.path, e]));
  }

  private touch(path: string): void {
    if (!this.touched.has(path) && this.touched.size >= MAX_FILES_PER_TASK) throw new TaskLimit(`Stopped: this task reached the limit of ${MAX_FILES_PER_TASK} files. Ask for a smaller task.`);
    this.touched.add(path);
  }

  private async readText(path: string): Promise<{ text: string; sha: string } | { why: string }> {
    const f = await this.o.read.file(path, this.ref);
    if (!f) return { why: `There is no file at ${path}.` };
    if (f.kind === "folder") return { why: `${path} is a folder. Use list_files.` };
    if (f.kind === "other") return { why: `${path} is a ${f.type}, not a file.` };
    if (f.size > MAX_READ_BYTES) return { why: `${path} is too large (${Math.ceil(f.size / 1000)} KB; the limit is ${Math.floor(MAX_READ_BYTES / 1000)} KB).` };
    if (f.base64 === null) return { why: `${path} could not be read.` };
    const decoded = decodeText(fromBase64(f.base64));
    return "why" in decoded ? { why: `${path} is a ${decoded.why}, so it is not shown.` } : { text: decoded.text, sha: f.sha };
  }

  prepare(name: string, raw: unknown): Promise<Prepared> {
    if (!(name in Inputs)) return Promise.resolve(fail(`Unknown tool: ${name}.`));
    const parsed = Inputs[name as ToolName].safeParse(raw);
    if (!parsed.success) return Promise.resolve(fail(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"} ${i.message}`).join("; ")}`));
    const input = parsed.data as never;
    switch (name as ToolName) {
      case "list_files":
        return this.list(input);
      case "read_file":
        return this.read(input);
      case "search_code":
        return this.search(input);
      case "write_file":
        return this.write(input);
      case "edit_file":
        return this.edit(input);
      case "delete_file":
        return this.remove(input);
      case "open_pull_request":
        return this.openPull(input);
    }
  }

  // ---- reads

  private async list(i: z.infer<typeof Inputs.list_files>): Promise<Prepared> {
    const folder = (i.path ?? "").trim().replace(/^\.?\/+|\/+$/g, "");
    if (folder) {
      const ok = checkPath(folder);
      if ("why" in ok) return fail(ok.why);
    }
    const prefix = folder ? `${folder}/` : "";
    const under = [...this.entries.values()].filter((e) => e.type === "blob" && e.path.startsWith(prefix));
    const note = this.truncated ? "\n(The repository is very large. GitHub gave only part of the list, so this may be incomplete.)" : "";
    if (!under.length) return { done: { text: `Nothing found under ${folder || "the root"}.${note}`, error: !this.truncated } };
    if (i.recursive) {
      const paths = under.map((e) => e.path).sort();
      const shown = paths.slice(0, MAX_LIST);
      return { done: { text: `${shown.join("\n")}${paths.length > shown.length ? `\n... and ${paths.length - shown.length} more. Use a deeper path.` : ""}${note}` } };
    }
    const files: string[] = [];
    const dirs = new Map<string, number>();
    for (const e of under) {
      const rest = e.path.slice(prefix.length);
      const at = rest.indexOf("/");
      if (at < 0) files.push(rest);
      else dirs.set(rest.slice(0, at), (dirs.get(rest.slice(0, at)) ?? 0) + 1);
    }
    const lines = [...[...dirs].sort(([a], [b]) => a.localeCompare(b)).map(([d, n]) => `${d}/ (${n} files)`), ...files.sort()];
    return { done: { text: `${lines.slice(0, MAX_LIST).join("\n")}${lines.length > MAX_LIST ? `\n... and ${lines.length - MAX_LIST} more.` : ""}${note}` } };
  }

  private async read(i: z.infer<typeof Inputs.read_file>): Promise<Prepared> {
    const ok = checkPath(i.path);
    if ("why" in ok) return fail(ok.why);
    this.touch(ok.path);
    const r = await this.readText(ok.path);
    if ("why" in r) return fail(r.why);
    const lines = r.text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    const from = i.start_line ?? 1;
    const to = Math.min(i.end_line ?? lines.length, lines.length, from + MAX_READ_LINES - 1);
    if (from > lines.length && lines.length > 0) return fail(`${ok.path} has only ${lines.length} lines.`);
    const body = lines.slice(from - 1, to).map((l, n) => `${from + n}\t${l}`).join("\n");
    const head = from > 1 || to < lines.length ? `Lines ${from}-${to} of ${lines.length}.\n` : "";
    return { done: { text: `${head}${body}`, touch: { path: ok.path, state: "read" } } };
  }

  private async search(i: z.infer<typeof Inputs.search_code>): Promise<Prepared> {
    const folder = (i.path ?? "").trim().replace(/^\.?\/+|\/+$/g, "");
    if (folder) {
      const ok = checkPath(folder);
      if ("why" in ok) return fail(ok.why);
    }
    const prefix = folder ? `${folder}/` : "";
    const q = i.query.toLowerCase();
    const inScope = [...this.entries.values()].filter((e) => e.type === "blob" && e.mode !== "120000" && e.path.startsWith(prefix) && !e.path.split("/").some((p) => SKIP_DIRS.has(p)));
    const byName = inScope.filter((e) => e.path.toLowerCase().includes(q)).map((e) => e.path).sort();
    const readable = inScope.filter((e) => !BINARY_EXT.test(e.path) && (e.size ?? 0) <= MAX_READ_BYTES).sort((a, b) => Number(b.path.toLowerCase().includes(q)) - Number(a.path.toLowerCase().includes(q)) || a.path.localeCompare(b.path));
    const candidates = readable.slice(0, MAX_SEARCH_READS);
    const hits: string[] = [];
    for (let at = 0; at < candidates.length && hits.length < MAX_MATCHES; at += SEARCH_BATCH) {
      const batch = await Promise.all(candidates.slice(at, at + SEARCH_BATCH).map(async (e) => ({ e, r: await this.readText(e.path).catch(searchMiss) })));
      for (const { e, r } of batch) {
        if (!r || "why" in r) continue;
        r.text.split("\n").forEach((line, n) => {
          if (hits.length < MAX_MATCHES && line.toLowerCase().includes(q)) hits.push(`${e.path}:${n + 1}: ${clip(line, 160)}`);
        });
      }
    }
    const parts = [
      byName.length ? `File names that match:\n${byName.slice(0, 20).join("\n")}` : "",
      hits.length ? `Lines that match:\n${hits.join("\n")}` : "",
      candidates.length < readable.length || this.truncated
        ? `Looked in ${candidates.length} of ${readable.length} readable files${this.truncated ? " (the file list is incomplete too)" : ""}. Use path to search one folder.`
        : "",
    ].filter(Boolean);
    return { done: { text: parts.length ? parts.join("\n\n") : `Nothing matches “${clip(i.query, 40)}”.` } };
  }

  // ---- changes

  private message(i: { message?: string }, fallback: string): string {
    return clip(i.message ?? "", 72) || fallback;
  }

  /** The text every change starts with: what it is, where it lands, the commit message. */
  private header(verb: string, path: string, message: string): string {
    return `${isWorkflowPath(path) ? `${WORKFLOW_NOTE}\n` : ""}${verb} ${visible(path)}\non ${this.o.branch}${this.made ? "" : ` (new branch from ${this.o.base})`}\nCommit: ${visible(message)}`;
  }

  /** Creates the work branch on the first write. It starts from the commit the task has been reading. */
  private async ensureBranch(): Promise<void> {
    if (this.made) return;
    if (this.o.branch === this.o.base || !this.o.branch.startsWith(BRANCH_PREFIX)) throw new Error("The work branch must differ from the base branch.");
    await this.o.write.createBranch(this.o.branch, this.baseSha);
    this.made = true;
  }

  private async commitFile(path: string, text: string, message: string, sha: string | undefined): Promise<void> {
    await this.ensureBranch();
    const blob = await this.o.write.put(path, text, message, this.o.branch, sha);
    this.commits++;
    this.changed.add(path);
    if (blob) this.entries.set(path, { path, mode: "100644", type: "blob", sha: blob, size: new TextEncoder().encode(text).length });
  }

  private async write(i: z.infer<typeof Inputs.write_file>): Promise<Prepared> {
    const ok = checkPath(i.path);
    if ("why" in ok) return fail(ok.why);
    const path = ok.path;
    this.touch(path);
    const now = await this.o.read.file(path, this.ref);
    if (now?.kind === "folder") return fail(`${path} is a folder.`);
    if (now?.kind === "other") return fail(`${path} is a ${now.type}; it cannot be replaced here.`);
    const sha = now?.kind === "file" ? now.sha : undefined;
    const message = this.message(i, `${sha ? "Update" : "Add"} ${path}`);
    const { added } = editedLines("Write", { content: i.content });
    return {
      change: {
        tool: "WRITE",
        summary: `Write ${path}`,
        text: `${this.header(sha ? "Write (replaces the whole file)" : "Write (new file)", path, message)}\n${visible(i.content)}`,
        workflow: isWorkflowPath(path),
        run: async () => {
          await this.commitFile(path, i.content, message, sha);
          return { text: `${sha ? "Replaced" : "Created"} ${path} on ${this.o.branch}.`, touch: { path, state: "edit" }, added, removed: 0 };
        },
      },
    };
  }

  private async edit(i: z.infer<typeof Inputs.edit_file>): Promise<Prepared> {
    const ok = checkPath(i.path);
    if ("why" in ok) return fail(ok.why);
    const path = ok.path;
    this.touch(path);
    const r = await this.readText(path);
    if ("why" in r) return fail(r.why);
    if (!i.old_string) return fail("old_string is empty. To create a file, use write_file.");
    if (i.old_string === i.new_string) return fail("old_string and new_string are the same.");
    // A file with Windows line breaks: match the way the file is written.
    const crlf = r.text.includes("\r\n") && !i.old_string.includes("\r\n");
    const from = crlf ? i.old_string.replace(/\n/g, "\r\n") : i.old_string;
    const to = crlf ? i.new_string.replace(/\r?\n/g, "\r\n") : i.new_string;
    const n = countOf(r.text, from);
    if (n === 0) return fail(`old_string was not found in ${path}. Read the file again and copy the text exactly.`);
    if (n > 1) return fail(`old_string was found ${n} times in ${path}. Add more surrounding text so it matches once.`);
    const next = r.text.replace(from, () => to);
    const message = this.message(i, `Edit ${path}`);
    const counts = editedLines("Edit", { old_string: i.old_string, new_string: i.new_string });
    return {
      change: {
        tool: "EDIT",
        summary: `Edit ${path}`,
        text: `${this.header("Edit", path, message)}\n- ${visible(i.old_string)}\n+ ${visible(i.new_string)}`,
        workflow: isWorkflowPath(path),
        run: async () => {
          await this.commitFile(path, next, message, r.sha);
          return { text: `Edited ${path} on ${this.o.branch}.`, touch: { path, state: "edit" }, ...counts };
        },
      },
    };
  }

  private async remove(i: z.infer<typeof Inputs.delete_file>): Promise<Prepared> {
    const ok = checkPath(i.path);
    if ("why" in ok) return fail(ok.why);
    const path = ok.path;
    this.touch(path);
    const now = await this.o.read.file(path, this.ref);
    if (!now) return fail(`There is no file at ${path}.`);
    if (now.kind !== "file") return fail(`${path} is not a plain file.`);
    const message = this.message(i, `Delete ${path}`);
    return {
      change: {
        tool: "DELETE",
        summary: `Delete ${path}`,
        text: this.header("Delete", path, message),
        workflow: isWorkflowPath(path),
        run: async () => {
          await this.ensureBranch();
          await this.o.write.remove(path, message, this.o.branch, now.sha);
          this.commits++;
          this.changed.add(path);
          this.entries.delete(path);
          return { text: `Deleted ${path} on ${this.o.branch}.`, touch: { path, state: "edit" }, added: 0, removed: 0 };
        },
      },
    };
  }

  private async openPull(i: z.infer<typeof Inputs.open_pull_request>): Promise<Prepared> {
    if (this.pr) return fail(`A pull request is already open: ${this.pr}`);
    if (!this.made || this.commits === 0) return fail("There are no changes on the work branch yet. Make a change first.");
    const { title, body } = i;
    return {
      change: {
        tool: "PULL REQUEST",
        summary: `Open pull request: ${clip(title, 50)}`,
        text: `Open pull request\nfrom ${this.o.branch}\ninto ${this.o.base}\n${this.commits} commit${this.commits === 1 ? "" : "s"}, ${this.changed.size} file${this.changed.size === 1 ? "" : "s"}\nTitle: ${visible(title)}\n${visible(body)}`,
        workflow: false,
        run: async () => {
          const pr = await this.o.write.pull(title, body, this.o.branch, this.o.base);
          this.pr = pr.url;
          return { text: `Pull request opened: ${pr.url}`, added: 0, removed: 0, pr: pr.url };
        },
      },
    };
  }
}

/** A file that cannot be read during a search is skipped (it may have gone, or be too big); a refused token is not. */
function searchMiss(error: unknown): null {
  if (error instanceof HttpError && (error.status === 404 || error.status === 422)) return null;
  throw error;
}
