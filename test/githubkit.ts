import { createHash } from "node:crypto";
import { fakeFetch, ok, type Call } from "./openkit";

/**
 * A pretend GitHub for the notes vault: one repository in memory, the Git Trees and Contents calls the app makes,
 * with the checks that matter (token, sha on replace, branch). Every call is recorded.
 */
export const API = "https://api.github.com/repos";

const sha = (text: string): string => createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");
const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(body), { status, headers });
const wrap = (b64: string): string => b64.replace(/(.{60})/g, "$1\n");

export type RepoOptions = {
  repo?: string;
  branch?: string;
  token?: string;
  files?: Record<string, string>;
  /** The recursive listing of the whole repository comes back cut short. */
  truncateRoot?: boolean;
  /** Every recursive listing comes back cut short (forces the walk, one level at a time). */
  truncateAll?: boolean;
  /** The token may read but not write. */
  readOnly?: boolean;
  /** A PUT that answers 409 this many times first. */
  conflicts?: number;
  /** Files over this many bytes come with no content (as GitHub does over 1 MB). */
  bigOver?: number;
};

export function fakeRepo(options: RepoOptions = {}) {
  const repo = options.repo ?? "me/notes";
  const branch = options.branch ?? "main";
  const token = options.token ?? "ghp-good";
  const files = new Map(Object.entries(options.files ?? {}));
  const puts: { path: string; text: string; sha?: string; message: string }[] = [];
  let conflicts = options.conflicts ?? 0;
  const prefix = `${API}/${repo}`;

  const dirOf = (ref: string): string | null => (ref === branch ? "" : ref.startsWith("tree:") ? ref.slice(5) : null);
  const entries = (dir: string, recursive: boolean) => {
    const out: { path: string; type: "blob" | "tree"; sha: string; size?: number }[] = [];
    const folders = new Set<string>();
    for (const [path, text] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (dir && !path.startsWith(dir + "/")) continue;
      const rel = dir ? path.slice(dir.length + 1) : path;
      const parts = rel.split("/");
      if (parts.length > 1) {
        for (let i = 1; i < parts.length; i++) {
          const folder = parts.slice(0, i).join("/");
          if (!recursive && i > 1) break;
          if (!folders.has(folder)) {
            folders.add(folder);
            out.push({ path: folder, type: "tree", sha: `tree:${dir ? dir + "/" : ""}${folder}` });
          }
        }
        if (!recursive) continue;
      }
      out.push({ path: rel, type: "blob", sha: sha(text), size: Buffer.byteLength(text) });
    }
    return out;
  };

  const route = (url: string, call: Call): Response => {
    if (call.headers.Authorization !== `Bearer ${token}`) return json({ message: "Bad credentials" }, 401);
    if (!url.startsWith(prefix)) return json({ message: "Not Found" }, 404);
    const rest = url.slice(prefix.length);
    if (rest === "") return json({ permissions: { push: !options.readOnly, pull: true } });
    const tree = /^\/git\/trees\/([^?]+)(\?recursive=1)?$/.exec(rest);
    if (tree) {
      const dir = dirOf(decodeURIComponent(tree[1]!));
      if (dir === null) return json({ message: "Not Found" }, 404);
      const recursive = Boolean(tree[2]);
      const cut = recursive && (options.truncateAll || (options.truncateRoot && dir === ""));
      return json({ sha: "x", tree: cut ? entries(dir, true).slice(0, 1) : entries(dir, recursive), truncated: cut });
    }
    const contents = /^\/contents\/([^?]+)(\?ref=(.+))?$/.exec(rest);
    if (contents) {
      const path = contents[1]!.split("/").map(decodeURIComponent).join("/");
      if (call.method === "GET") {
        if (contents[3] && decodeURIComponent(contents[3]) !== branch) return json({ message: "No commit found for the ref" }, 404);
        const text = files.get(path);
        if (text === undefined) return json({ message: "Not Found" }, 404);
        const size = Buffer.byteLength(text);
        if (call.headers.Accept === "application/vnd.github.raw+json") return new Response(text);
        if (options.bigOver !== undefined && size > options.bigOver) return json({ sha: sha(text), size, encoding: "none", content: "" });
        return json({ sha: sha(text), size, encoding: "base64", content: wrap(Buffer.from(text).toString("base64")) });
      }
      if (call.method === "PUT") {
        if (options.readOnly) return json({ message: "Resource not accessible by personal access token" }, 403);
        const body = JSON.parse(call.body ?? "{}") as { message: string; content: string; branch?: string; sha?: string };
        if (body.branch !== branch) return json({ message: "Branch not found" }, 404);
        if (conflicts > 0) {
          conflicts--;
          return json({ message: "conflict" }, 409);
        }
        const current = files.get(path);
        if (current !== undefined && !body.sha) return json({ message: '"sha" wasn\'t supplied.' }, 422);
        if (current !== undefined && body.sha !== sha(current)) return json({ message: "does not match" }, 409);
        const text = Buffer.from(body.content, "base64").toString("utf8");
        files.set(path, text);
        puts.push({ path, text, sha: body.sha, message: body.message });
        return json({ content: { sha: sha(text) } }, current === undefined ? 201 : 200);
      }
    }
    return json({ message: "Not Found" }, 404);
  };

  return { repo, branch, token, files, puts, route, sha };
}

/** The repository as a fetch of its own (for the store tests). */
export function repoFetch(options: RepoOptions = {}) {
  const repo = fakeRepo(options);
  const fetchFn = fakeFetch((url, call) => repo.route(url, call));
  return { ...repo, fetch: fetchFn, calls: fetchFn.calls as Call[] };
}

export { ok };
