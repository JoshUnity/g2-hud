import { z } from "zod";
import { HttpError, retryAfterMs, type Fetch } from "../../server/open/http";
import { fetchHttp } from "../core/mailbox";
import { norm } from "../../server/vaultparse";
import { decodeBase64, encodeBase64 } from "./base64";
import { describeError } from "./errors";
import { describeMailboxError, mailboxStore, type MailboxStoreOptions } from "./mailboxstore";
import type { SettingsOf } from "./settings";

/**
 * Where the notes of Answers live in the store build. Everything the engine needs from a place that holds
 * Markdown files is these three calls. To add a place (Dropbox, WebDAV, the user's own computer), write
 * another `VaultStore` and pick it in `vaultStoreFor`: the scan, the recall index, the graph and the meeting
 * notes do not change.
 */
export type VaultFile = { path: string; /** Changes when the content changes (a git blob sha). */ version: string; size: number };

export type VaultStore = {
  /** Every markdown file under the given folders: path, a version id (blob sha), size. A folder "" is the whole vault. */
  list(folders: string[]): Promise<VaultFile[]>;
  /** The first `maxBytes` of a file as text. */
  read(path: string, maxBytes: number): Promise<string>;
  /** Creates or replaces a file. */
  write(path: string, text: string): Promise<void>;
  /** True when the last `list` left files out because the place is too big to list. Optional. */
  incomplete?(): boolean;
  /** True when the place names a new file itself on a clash (the mailbox), so `write` never replaces a note. Optional. */
  readonly resolvesClashes?: boolean;
};

// ---- GitHub ---------------------------------------------------------------------

export type GithubVault = Extract<NonNullable<SettingsOf<"answers">["vault"]>, { kind: "github" }>;

const API = "https://api.github.com";
const API_VERSION = "2022-11-28";
const TIMEOUT_MS = 20_000;
/** When GitHub cuts a recursive listing short, folders are walked one level at a time, at most this many calls. */
export const MAX_TREE_CALLS = 120;

const TreeSchema = z.object({
  tree: z.array(z.object({ path: z.string(), type: z.string(), sha: z.string(), size: z.number().optional() })),
  truncated: z.boolean().optional(),
});
const FileSchema = z.object({ sha: z.string(), encoding: z.string().optional(), content: z.string().optional(), size: z.number().optional() });
const RepoSchema = z.object({ permissions: z.object({ push: z.boolean().optional() }).optional() });

const encodePath = (path: string): string => path.split("/").map(encodeURIComponent).join("/");

/** The first `maxBytes` of a text. A cut inside a character leaves a replacement mark at the end: it is dropped. */
export function headText(bytes: Uint8Array, maxBytes: number): string {
  const cut = bytes.length > maxBytes;
  const text = new TextDecoder().decode(cut ? bytes.subarray(0, maxBytes) : bytes);
  return cut ? text.replace(/�+$/, "") : text;
}

/** Notes in a GitHub repository, with the user's fine-grained token. `repo` is "owner/name". */
export function githubStore(config: Pick<GithubVault, "token" | "repo" | "branch">, fetchFn: Fetch): VaultStore & { repoInfo(): Promise<{ canWrite: boolean | null }> } {
  const base = `${API}/repos/${config.repo}`;
  const branch = config.branch;
  let partial = false;

  const request = async (method: string, path: string, options: { body?: object; accept?: string } = {}): Promise<Response> => {
    const res = await fetchFn(`${base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${config.token}`,
        Accept: options.accept ?? "application/vnd.github+json",
        "X-GitHub-Api-Version": API_VERSION,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      // A read after a write must see the write.
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) return res;
    await res.body?.cancel().catch(() => undefined);
    // GitHub answers a used-up hourly quota with 403 and "x-ratelimit-remaining: 0".
    const limited = res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0";
    throw new HttpError(limited ? 429 : res.status, `HTTP ${res.status} from api.github.com`, retryAfterMs(res.headers.get("retry-after")));
  };
  const json = async <T>(schema: z.ZodType<T>, method: string, path: string, body?: object): Promise<T> => schema.parse(await (await request(method, path, { body })).json());

  const tree = (ref: string, recursive: boolean) => json(TreeSchema, "GET", `/git/trees/${encodeURIComponent(ref)}${recursive ? "?recursive=1" : ""}`);

  /** The files of one folder tree, one level at a time. Used only when GitHub cuts a recursive listing short. */
  async function walk(sha: string, prefix: string, budget: { calls: number }, out: { path: string; sha: string; size?: number }[]): Promise<void> {
    const queue = [{ sha, prefix }];
    while (queue.length > 0) {
      const next = queue.shift()!;
      if (budget.calls >= MAX_TREE_CALLS) {
        partial = true;
        return;
      }
      budget.calls++;
      const level = await tree(next.sha, false);
      for (const entry of level.tree) {
        const path = next.prefix ? `${next.prefix}/${entry.path}` : entry.path;
        if (entry.type === "blob") out.push({ path, sha: entry.sha, size: entry.size });
        else if (entry.type === "tree" && !entry.path.startsWith(".")) queue.push({ sha: entry.sha, prefix: path });
      }
    }
  }

  /** The tree sha of a folder, found by going down from the branch. Null when there is no such folder. */
  async function folderSha(folder: string, budget: { calls: number }): Promise<string | null> {
    let current = branch;
    for (const part of folder.split("/")) {
      if (budget.calls >= MAX_TREE_CALLS) return null;
      budget.calls++;
      const level = await tree(current, false);
      const hit = level.tree.find((e) => e.type === "tree" && norm(e.path) === norm(part));
      if (!hit) return null;
      current = hit.sha;
    }
    return current;
  }

  const isNote = (path: string): boolean => /\.md$/i.test(path);
  const under = (path: string, folders: string[]): boolean => {
    const p = norm(path);
    return folders.some((f) => f === "" || p.startsWith(norm(f) + "/"));
  };

  return {
    async list(folders) {
      partial = false;
      const root = await tree(branch, true);
      let blobs = root.tree.filter((e) => e.type === "blob");
      if (root.truncated) {
        // Too big for one answer: ask for each wanted folder on its own.
        partial = false;
        blobs = [];
        const budget = { calls: 0 };
        for (const folder of folders) {
          if (folder === "") {
            await walk(branch, "", budget, blobs);
            continue;
          }
          const sha = await folderSha(folder, budget);
          if (!sha) continue;
          const sub = await tree(sha, true);
          if (!sub.truncated) blobs.push(...sub.tree.filter((e) => e.type === "blob").map((e) => ({ ...e, path: `${folder}/${e.path}` })));
          else await walk(sha, folder, budget, blobs);
        }
      }
      const seen = new Set<string>();
      const files: VaultFile[] = [];
      for (const entry of blobs) {
        if (!isNote(entry.path) || !under(entry.path, folders) || seen.has(entry.path)) continue;
        seen.add(entry.path);
        files.push({ path: entry.path, version: entry.sha, size: entry.size ?? 0 });
      }
      return files;
    },

    async read(path, maxBytes) {
      const res = await request("GET", `/contents/${encodePath(path)}?ref=${encodeURIComponent(branch)}`);
      const file = FileSchema.parse(await res.json());
      if (file.encoding === "base64" && file.content) return headText(decodeBase64(file.content), maxBytes);
      if (!file.size) return "";
      // A file over 1 MB comes with no content: ask for the raw bytes and stop after the part that is needed.
      const raw = await request("GET", `/contents/${encodePath(path)}?ref=${encodeURIComponent(branch)}`, { accept: "application/vnd.github.raw+json" });
      const reader = raw.body?.getReader();
      if (!reader) return "";
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (size <= maxBytes) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.length;
      }
      await reader.cancel().catch(() => undefined);
      const all = new Uint8Array(size);
      let at = 0;
      for (const chunk of chunks) {
        all.set(chunk, at);
        at += chunk.length;
      }
      return headText(all, maxBytes);
    },

    async write(path, text) {
      const content = encodeBase64(text);
      const sha = async (): Promise<string | undefined> => {
        try {
          return FileSchema.parse(await (await request("GET", `/contents/${encodePath(path)}?ref=${encodeURIComponent(branch)}`)).json()).sha;
        } catch (error) {
          if (error instanceof HttpError && error.status === 404) return undefined;
          throw error;
        }
      };
      const name = path.split("/").pop() ?? path;
      for (let attempt = 0; ; attempt++) {
        const current = await sha();
        try {
          await request("PUT", `/contents/${encodePath(path)}`, { body: { message: `${current ? "Update" : "Add"} ${name}`, content, branch, ...(current ? { sha: current } : {}) } });
          return;
        } catch (error) {
          // The file changed between the read of its sha and the write (or appeared): look again once.
          const clash = error instanceof HttpError && (error.status === 409 || error.status === 422);
          if (!clash || attempt > 0) throw error;
        }
      }
    },

    incomplete: () => partial,

    /** The repository itself: whether the token may write (null when GitHub does not say). Throws like the others. */
    async repoInfo() {
      const repo = await json(RepoSchema, "GET", "");
      return { canWrite: repo.permissions?.push ?? null };
    },
  };
}

/** The place the user chose, or null for "None". `mailbox` sets the relay and the index cache of Obsidian (tests). */
export function vaultStoreFor(vault: SettingsOf<"answers">["vault"], fetchFn: Fetch, mailbox: Omit<MailboxStoreOptions, "http"> = {}): VaultStore | null {
  if (vault?.kind === "github") return githubStore(vault, fetchFn);
  if (vault?.kind === "obsidian") return mailboxStore(vault.code, { ...mailbox, http: fetchHttp(fetchFn) });
  return null;
}

export type VaultKind = NonNullable<SettingsOf<"answers">["vault"]>["kind"];

/** A failed call to the notes place in plain words, for the lens and the Test button. */
export function describeVaultError(error: unknown, kind: VaultKind = "github"): string {
  if (kind === "obsidian") return describeMailboxError(error);
  if (error instanceof HttpError) {
    if (error.status === 401) return "GitHub token was refused. Check it on your phone.";
    if (error.status === 403) return "GitHub token cannot use this repository. It needs Contents: Read and write.";
    if (error.status === 404) return "GitHub did not find that repository or branch. Check them on your phone.";
    if (error.status === 409 || error.status === 422) return "GitHub notes changed while saving. Try again.";
    if (error.status === 429) return "GitHub rate limit reached. Try again later.";
  }
  if (error instanceof DOMException || error instanceof SyntaxError || error instanceof z.ZodError) return describeError(error, "GitHub");
  return "No connection to GitHub.";
}
