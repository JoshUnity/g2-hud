import { z } from "zod";
import { HttpError, retryAfterMs, type Fetch } from "../../server/open/http";

/**
 * A small GitHub REST client for one repository, for the store build of Code.
 * It calls api.github.com from the page with a fine-grained token. Answers are checked with Zod.
 * A failed call throws `HttpError` (status, and the host in the message; never the token).
 */

export const GITHUB_API = "https://api.github.com";
const API_VERSION = "2022-11-28";
const TIMEOUT_MS = 20_000;

const RepoSchema = z.object({
  full_name: z.string(),
  default_branch: z.string().optional(),
  permissions: z.object({ push: z.boolean().optional() }).passthrough().optional(),
});
const RefSchema = z.object({ object: z.object({ sha: z.string() }) });
const TreeSchema = z.object({
  truncated: z.boolean(),
  tree: z.array(z.object({ path: z.string(), mode: z.string(), type: z.string(), sha: z.string(), size: z.number().optional() })),
});
const EntrySchema = z.object({ type: z.string(), sha: z.string(), size: z.number().optional(), content: z.string().optional(), encoding: z.string().optional() });
const ContentsSchema = z.union([z.array(z.unknown()), EntrySchema]);
const PutSchema = z.object({ content: z.object({ sha: z.string() }).nullable().optional(), commit: z.object({ sha: z.string() }) });
const PullSchema = z.object({ html_url: z.string(), number: z.number() });

export type TreeEntry = z.infer<typeof TreeSchema>["tree"][number];
export type Repo = z.infer<typeof RepoSchema>;
/** What a path holds at a ref: a text-or-binary file with its blob sha and bytes, or something that is not a plain file. */
export type FileAt = { kind: "file"; sha: string; size: number; base64: string | null } | { kind: "folder" } | { kind: "other"; type: string };

export type GitHubOptions = { fetch: Fetch; token: string; repo: string; signal?: AbortSignal };

/** Each path segment encoded, the slashes kept. */
export const encodePath = (path: string): string => path.split("/").map(encodeURIComponent).join("/");

/** Bytes of a text as base64 (no Buffer: the page has none). */
export function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** The bytes of GitHub's base64 (it adds line breaks). */
export function fromBase64(base64: string): Uint8Array {
  const binary = atob(base64.replace(/\s/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** A signal that aborts after `ms`, or when `outer` aborts. (AbortSignal.any is missing in older WebViews.) */
export function withTimeout(outer: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  if (!outer) return timeout;
  const both = new AbortController();
  const stop = (from: AbortSignal) => () => both.abort(from.reason);
  if (outer.aborted) both.abort(outer.reason);
  else {
    outer.addEventListener("abort", stop(outer), { once: true });
    timeout.addEventListener("abort", stop(timeout), { once: true });
  }
  return both.signal;
}

export class GitHubApi {
  constructor(private readonly o: GitHubOptions) {}

  private async call<T>(method: string, path: string, schema: z.ZodType<T>, body?: object): Promise<T> {
    const signal = withTimeout(this.o.signal, TIMEOUT_MS);
    const res = await this.o.fetch(`${GITHUB_API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.o.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": API_VERSION,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      // A 403 with no calls left is a rate limit, not a refused token.
      const limited = res.status === 403 && (res.headers.get("x-ratelimit-remaining") === "0" || res.headers.has("retry-after"));
      const status = limited ? 429 : res.status;
      throw new HttpError(status, `HTTP ${res.status} from api.github.com`, retryAfterMs(res.headers.get("retry-after")));
    }
    return schema.parse(await res.json());
  }

  private get base(): string {
    return `/repos/${this.o.repo}`;
  }

  repo(): Promise<Repo> {
    return this.call("GET", this.base, RepoSchema);
  }

  /** The commit a branch points at. */
  async branchSha(branch: string): Promise<string> {
    return (await this.call("GET", `${this.base}/git/ref/heads/${encodePath(branch)}`, RefSchema)).object.sha;
  }

  /** Every file and folder of a commit (recursive). `truncated` is true when the repository is too big for one answer. */
  async tree(commitSha: string): Promise<{ entries: TreeEntry[]; truncated: boolean }> {
    const t = await this.call("GET", `${this.base}/git/trees/${commitSha}?recursive=1`, TreeSchema);
    return { entries: t.tree, truncated: t.truncated };
  }

  /** A path at a ref (a branch name or a commit sha); null when it does not exist. */
  async file(path: string, ref: string): Promise<FileAt | null> {
    try {
      const c = await this.call("GET", `${this.base}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`, ContentsSchema);
      if (Array.isArray(c)) return { kind: "folder" };
      if (c.type !== "file") return { kind: "other", type: c.type };
      const base64 = c.encoding === "base64" && c.content !== undefined ? c.content : null;
      return { kind: "file", sha: c.sha, size: c.size ?? 0, base64 };
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return null;
      throw error;
    }
  }

  async createBranch(branch: string, sha: string): Promise<void> {
    await this.call("POST", `${this.base}/git/refs`, z.unknown(), { ref: `refs/heads/${branch}`, sha });
  }

  /** One commit that creates or replaces a file (`sha` is the blob it replaces). Returns the new blob sha. */
  async put(path: string, text: string, message: string, branch: string, sha: string | undefined): Promise<string | null> {
    const r = await this.call("PUT", `${this.base}/contents/${encodePath(path)}`, PutSchema, { message, content: toBase64(text), branch, ...(sha ? { sha } : {}) });
    return r.content?.sha ?? null;
  }

  /** One commit that deletes a file. */
  async remove(path: string, message: string, branch: string, sha: string): Promise<void> {
    await this.call("DELETE", `${this.base}/contents/${encodePath(path)}`, z.unknown(), { message, branch, sha });
  }

  async pull(title: string, body: string, head: string, base: string): Promise<{ url: string; number: number }> {
    const p = await this.call("POST", `${this.base}/pulls`, PullSchema, { title, body, head, base });
    return { url: p.html_url, number: p.number };
  }
}
