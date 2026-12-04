import { parseArgs } from "node:util";
import { log } from "../server/log";
import { VaultUnreachableError, askClaude, isoDay, runDigest, type DigestReport } from "../server/digest";

/**
 * The nightly digest of the Obsidian vault (server/digest.ts).
 *   npm run digest -- [--vault <path>] [--date YYYY-MM-DD] [--dry] [--no-model]
 * Exit code: 0, 1 when the vault is not set or not reachable, 2 for a bad argument.
 */

const USAGE = "Usage: npm run digest -- [--vault <path>] [--date YYYY-MM-DD] [--dry] [--no-model]\n";

function validDate(text: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  return isoDay(new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime()) === text;
}

function reportText(report: DigestReport): string {
  const out = [`Digest ${report.date}${report.dry ? " (dry run: nothing written)" : ""}`];
  out.push(`Changed notes: ${report.changed}. Stale tasks: ${report.stale.length}. Model: ${report.model}${report.capped ? " (input cut to the cap)" : ""}.`);
  if (report.writes.length === 0) out.push("No note changed.");
  for (const write of report.writes) {
    out.push(`${report.dry ? "Would write" : "Wrote"} ${write.section} in ${write.path}${write.created ? " (new note)" : ""}`);
    if (report.dry) out.push("", write.body, "");
  }
  return out.join("\n") + "\n";
}

async function main(): Promise<number> {
  let args;
  try {
    args = parseArgs({
      options: { vault: { type: "string" }, date: { type: "string" }, dry: { type: "boolean" }, "no-model": { type: "boolean" }, help: { type: "boolean" } },
    }).values;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 2;
  }
  if (args.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (args.date !== undefined && !validDate(args.date)) {
    process.stderr.write(`Bad --date: ${args.date}\n${USAGE}`);
    return 2;
  }
  const root = (args.vault ?? process.env.OBSIDIAN_VAULT ?? "").trim();
  if (!root) {
    log.error("digest: no vault. Set OBSIDIAN_VAULT in .env or use --vault <path>.");
    return 1;
  }
  let useModel = !args["no-model"];
  if (useModel && !process.env.ANTHROPIC_API_KEY?.trim()) {
    log.warn("digest: ANTHROPIC_API_KEY is not set; the run goes without the model parts");
    useModel = false;
  }
  try {
    const report = await runDigest({ root, date: args.date, dry: args.dry ?? false, model: useModel ? askClaude : null });
    process.stdout.write(reportText(report));
    return 0;
  } catch (error) {
    if (error instanceof VaultUnreachableError) {
      log.error(`digest: ${error.message}`);
      return 1;
    }
    // Any other failure is logged, and the nightly job does not count as failed.
    log.error("digest failed", { error: error instanceof Error ? error.message : String(error) });
    return 0;
  }
}

process.exitCode = await main();
