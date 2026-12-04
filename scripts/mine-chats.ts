// The chat miner: reads the AI chat logs of the vault and writes one note for each project and person.
// Run as: npm run mine -- [--vault <path>] [--out <path>] [--limit N] [--estimate] [--concurrency 4]
//   --vault        the Obsidian vault (default: OBSIDIAN_VAULT). Only read, unless it is also the out folder.
//   --out          where Projects/, People/ and .mine-cache.json go (default: the vault).
//   --limit N      extract at most the N most recently modified chats in this run. Chats of earlier runs stay in the notes.
//   --estimate     make no request: print the size and a rough cost of a full run.
//   --concurrency  requests at the same time (default 4).
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { log } from "../server/log";
import {
  ExtractionSchema,
  MineAuthError,
  SYSTEM,
  chatPrompt,
  cost,
  estimate,
  extractChat,
  mergeNote,
  noteFiles,
  ownerOf,
  parseChat,
  NameMapSchema,
  applyNames,
  reduce,
  type NameMap,
  type Extraction,
  type MinedChat,
  type ParsedChat,
  type Usage,
} from "../server/mine";

const CHAT_FOLDERS = ["Chats/Claude", "Chats/Codex"];
const CACHE_FILE = ".mine-cache.json";

type Args = { vault: string; out: string; limit: number | null; estimate: boolean; concurrency: number };

function readArgs(argv: string[]): Args {
  const value = (flag: string): string | null => {
    const at = argv.indexOf(flag);
    if (at < 0) return null;
    const next = argv[at + 1];
    if (next === undefined || next.startsWith("--")) throw new Error(`${flag} needs a value.`);
    return next;
  };
  const count = (flag: string, fallback: number | null): number | null => {
    const raw = value(flag);
    if (raw === null) return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1) throw new Error(`${flag} must be a whole number of 1 or more.`);
    return n;
  };
  const known = new Set(["--vault", "--out", "--limit", "--estimate", "--concurrency"]);
  for (const arg of argv) if (arg.startsWith("--") && !known.has(arg)) throw new Error(`Unknown option: ${arg}`);
  const vault = value("--vault") ?? process.env.OBSIDIAN_VAULT?.trim();
  if (!vault) throw new Error("No vault. Set OBSIDIAN_VAULT in .env or pass --vault <path>.");
  return {
    vault: resolve(vault),
    out: resolve(value("--out") ?? vault),
    limit: count("--limit", null),
    estimate: argv.includes("--estimate"),
    concurrency: Math.min(count("--concurrency", 4) ?? 4, 16),
  };
}

type ChatFile = { path: string; abs: string; size: number; mtimeMs: number };

/** Every Markdown file under the chat folders, newest first. Hidden folders and links are skipped. */
async function listChats(vault: string): Promise<ChatFile[]> {
  const files: ChatFile[] = [];
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".")) await walk(abs);
      } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
        const st = await stat(abs);
        files.push({ path: relative(vault, abs).split(sep).join("/"), abs, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  };
  for (const folder of CHAT_FOLDERS) await walk(join(vault, folder));
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path));
}

const CacheSchema = z.object({
  /** A hash of the model and the prompt: a new prompt makes every entry stale. */
  prompt: z.string(),
  chats: z.record(z.string(), z.object({ size: z.number(), mtimeMs: z.number(), extraction: ExtractionSchema })),
});
type Cache = z.infer<typeof CacheSchema>;

async function readCache(path: string, prompt: string): Promise<Cache> {
  try {
    const cache = CacheSchema.parse(JSON.parse(await readFile(path, "utf8")));
    if (cache.prompt === prompt) return cache;
    log.info("the prompt or the model changed: the cache starts again");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") log.warn("cache not readable, starting again", { error: String(error) });
  }
  return { prompt, chats: {} };
}

async function writeCache(path: string, cache: Cache): Promise<void> {
  await writeFile(`${path}.tmp`, JSON.stringify(cache));
  await rename(`${path}.tmp`, path);
}

async function load(file: ChatFile): Promise<ParsedChat> {
  const chat = parseChat(file.path, await readFile(file.abs, "utf8"));
  return chat.day ? chat : { ...chat, day: new Date(file.mtimeMs).toISOString().slice(0, 10) };
}

const money = (usd: number): string => `$${usd.toFixed(2)}`;
const say = (line: string): void => void process.stdout.write(`${line}\n`);

async function runEstimate(files: ChatFile[]): Promise<void> {
  let chatChars = 0;
  let allChars = 0;
  for (const file of files) {
    const chat = await load(file);
    chatChars += chat.text.length;
    allChars += SYSTEM.length + chatPrompt(chat).length;
  }
  const est = estimate(files.length, allChars);
  say(`Chats: ${est.chats}`);
  say(`Chat characters after the cap: ${chatChars.toLocaleString("en-US")}`);
  say(`Input characters with the prompt of each request: ${est.chars.toLocaleString("en-US")}`);
  say(`Input tokens (characters / 4): about ${est.inputTokens.toLocaleString("en-US")}`);
  say(`Output tokens (${est.outputTokens / Math.max(est.chats, 1)} for each chat, assumed): about ${est.outputTokens.toLocaleString("en-US")}`);
  say(`Cost at $4 input and $20 output for a million tokens: about ${money(est.cost)}`);
  say("These numbers are rough: the real token count and the real price of the model can differ.");
}

/** Writes one note under `out`. An existing note keeps everything outside its mined section. */
async function writeNote(out: string, folder: string, file: string, fresh: string, section: string): Promise<"new" | "updated"> {
  const path = join(out, folder, file);
  await mkdir(join(out, folder), { recursive: true });
  let existing: string | null = null;
  try {
    const st = await lstat(path);
    if (!st.isFile()) throw new Error(`Not a plain file: ${path}`);
    existing = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await writeFile(path, mergeNote(existing, fresh, section));
  return existing === null ? "new" : "updated";
}

async function main(): Promise<void> {
  const args = readArgs(process.argv.slice(2));
  const files = await listChats(args.vault);
  if (files.length === 0) throw new Error(`No chat files under ${CHAT_FOLDERS.join(" or ")} in ${args.vault}.`);
  if (args.estimate) return runEstimate(files);

  const model = process.env.CLAUDE_MODEL ?? "claude-opus-5-5";
  const promptHash = createHash("sha256").update(model).update(SYSTEM).update(JSON.stringify(z.toJSONSchema(ExtractionSchema))).digest("hex").slice(0, 16);
  await mkdir(args.out, { recursive: true });
  const cachePath = join(args.out, CACHE_FILE);
  const cache = await readCache(cachePath, promptHash);
  const fresh = (file: ChatFile): Extraction | null => {
    const entry = cache.chats[file.path];
    return entry && entry.size === file.size && entry.mtimeMs === file.mtimeMs ? entry.extraction : null;
  };

  const todo = files.filter((file) => !fresh(file));
  // The files are newest first, so a limit takes the newest chats that have no extraction yet.
  const batch = args.limit === null ? todo : files.slice(0, args.limit).filter((file) => !fresh(file));
  log.info("mine start", { chats: files.length, cached: files.length - todo.length, toExtract: batch.length, concurrency: args.concurrency });

  const usage: Usage = { input: 0, output: 0 };
  let done = 0;
  let failed = 0;
  let fatal: MineAuthError | null = null;
  const queue = [...batch];
  const worker = async (): Promise<void> => {
    for (let file = queue.shift(); file && !fatal; file = queue.shift()) {
      try {
        const result = await extractChat(await load(file));
        cache.chats[file.path] = { size: file.size, mtimeMs: file.mtimeMs, extraction: result.extraction };
        usage.input += result.usage.input;
        usage.output += result.usage.output;
      } catch (error) {
        if (error instanceof MineAuthError) {
          fatal = error;
          return;
        }
        failed++;
        log.warn("chat skipped", { path: file.path, error: error instanceof Error ? error.message : String(error) });
      }
      done++;
      if (done % 10 === 0 || done === batch.length) {
        log.info("mine progress", { done, of: batch.length, failed });
        await writeCache(cachePath, cache);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(args.concurrency, Math.max(batch.length, 1)) }, worker));
  // A chat file that is gone leaves the cache.
  const live = new Set(files.map((file) => file.path));
  for (const path of Object.keys(cache.chats)) if (!live.has(path)) delete cache.chats[path];
  await writeCache(cachePath, cache);
  if (fatal) throw fatal;

  const mined: MinedChat[] = [];
  // The owner: HUD_USER_NAME, and the account name in the folder paths of the chats.
  const self = new Set((process.env.HUD_USER_NAME ?? "").split(",").map((name) => name.trim()).filter(Boolean));
  for (const file of files) {
    const extraction = fresh(file);
    if (!extraction) continue;
    const { path, title, day, project } = await load(file);
    mined.push({ chat: { path, title, day }, extraction });
    if (ownerOf(project)) self.add(ownerOf(project));
  }
  // The owner's name corrections: <out>/.g2hud/mine-names.json, { "rename": { "old name": "note name" }, "drop": ["name"] }.
  let names: NameMap = { rename: {}, drop: [] };
  try {
    names = NameMapSchema.parse(JSON.parse(await readFile(join(args.out, ".g2hud", "mine-names.json"), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`mine-names.json is not valid: ${error instanceof Error ? error.message : String(error)}`);
  }
  const result = reduce(applyNames(mined, names), [...self]);
  const counts = { new: 0, updated: 0 };
  for (const note of noteFiles(result, new Date())) counts[await writeNote(args.out, note.folder, note.file, note.fresh, note.section)]++;

  say(`Chats: ${files.length} found, ${mined.length} in the notes, ${batch.length - failed} extracted in this run, ${failed} failed.`);
  say(`Notes: ${result.projects.length} projects, ${result.people.length} people (${counts.new} new, ${counts.updated} updated) in ${args.out}`);
  say(`Tokens of this run: ${usage.input.toLocaleString("en-US")} input, ${usage.output.toLocaleString("en-US")} output. About ${money(cost(usage))} at $4 and $20 for a million tokens.`);
  if (failed > 0) say(`${failed} chats failed and were skipped. Run the command again to retry them.`);
}

main().catch((error: unknown) => {
  log.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
