// Makes a new Phosphor app from scripts/templates/app/.
// Run as: npm run new-app <name>
// It writes apps/<name>/{app.json,index.html,icon.png} and src/<name>/{main.ts,icon.ts,view.ts,demo.ts,BRIEF.md}.
// It adds the app to no list: it prints the next steps instead.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { IconGrid } from "../src/core/icon";
import { buildPng } from "./icons";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATES = join(ROOT, "scripts", "templates", "app");
/** The brief every new app starts from (written by the Phosphor docs). */
export const BRIEF_TEMPLATE = join(ROOT, "docs", "phosphor", "templates", "brief.md");
/** Even Hub store rule: a name is at most 20 characters and does not use the word "Even". */
export const MAX_TITLE = 20;

/** Where each template goes, relative to the root. */
const FILES: [template: string, out: (name: string) => string][] = [
  ["app.json.tmpl", (n) => join("apps", n, "app.json")],
  ["index.html.tmpl", (n) => join("apps", n, "index.html")],
  ["main.ts.tmpl", (n) => join("src", n, "main.ts")],
  ["icon.ts.tmpl", (n) => join("src", n, "icon.ts")],
  ["view.ts.tmpl", (n) => join("src", n, "view.ts")],
  ["demo.ts.tmpl", (n) => join("src", n, "demo.ts")],
];

const PLACEHOLDER_BRIEF = `# {{Title}}: brief

Write the brief before you draw. What is the one thing {{Title}} shows, glanceable in one second?
What is its hero, what is its opening, and which state does each gesture change?
Read DESIGN.md and docs/phosphor/ first. The frame is shared; the picture is yours to invent.
`;

/** "sky" -> "Sky". */
export const titleOf = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);

/** The problems with a name, empty when it can be used. `root` is the repo to check for an app of that name. */
export function nameProblems(name: string, root = ROOT): string[] {
  const problems: string[] = [];
  if (!/^[a-z][a-z0-9]*$/.test(name)) problems.push(`"${name}" must be lowercase letters and digits, starting with a letter.`);
  if (titleOf(name).length > MAX_TITLE) problems.push(`"${name}" is longer than ${MAX_TITLE} characters.`);
  if (/even/i.test(name)) problems.push(`"${name}" uses the word "Even", which the store does not allow.`);
  const taken = (dir: string): boolean => existsSync(join(root, dir)) && readdirSync(join(root, dir)).includes(name);
  if (taken("apps") || taken("src")) problems.push(`"${name}" is already used in apps/ or src/.`);
  return problems;
}

/** Fills the template placeholders: `{{name}}` and `{{Title}}`, and the brief's `<app>` and `<App name>`. */
const fill = (text: string, name: string): string =>
  text.replaceAll("{{name}}", name).replaceAll("{{Title}}", titleOf(name)).replaceAll("<App name>", titleOf(name)).replaceAll("<app>", name);

/** Writes the app and builds its icon. Returns the written paths, relative to `root`. Throws on a bad name. */
export async function newApp(name: string, root = ROOT): Promise<string[]> {
  const problems = nameProblems(name, root);
  if (problems.length > 0) throw new Error(problems.join(" "));
  const written: string[] = [];
  const write = (path: string, content: string | Buffer): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content, { flag: "wx" });
    written.push(path);
  };
  for (const [template, out] of FILES) write(out(name), fill(readFileSync(join(TEMPLATES, template), "utf8"), name));
  const brief = existsSync(BRIEF_TEMPLATE) ? readFileSync(BRIEF_TEMPLATE, "utf8") : PLACEHOLDER_BRIEF;
  write(join("src", name, "BRIEF.md"), fill(brief, name));
  const { ICON } = (await import(pathToFileURL(join(root, "src", name, "icon.ts")).href)) as { ICON: IconGrid };
  write(join("apps", name, "icon.png"), buildPng(ICON));
  return written;
}

/** What to do by hand after `newApp`. */
export function nextSteps(name: string): string {
  return [
    `Made ${titleOf(name)} (dev.local.g2hud.${name}). Next:`,
    `  1. Write src/${name}/BRIEF.md, then draw your hero in src/${name}/view.ts (render).`,
    `  2. Try it: npm run dev, then open /apps/${name}/?demo=1 (add &intro=0 or &load=0.5 as you need).`,
    `  3. Build it: APP=${name} npx vite build. Add it to the "build" script in package.json when it is ready.`,
    `  4. Add "${name}" to ICON_APPS in scripts/icons.ts and to APPS (and STORE_APPS) in scripts/pack.mjs.`,
    `  5. For the store build: add it to APP_NAMES in src/store/settings.ts and give it an engine in src/store/engines.ts.`,
    `  6. Add sim:${name} and qr:${name} scripts like the others, and a live-path test.`,
  ].join("\n");
}

async function main(): Promise<void> {
  const name = process.argv[2] ?? "";
  try {
    const written = await newApp(name);
    for (const path of written) console.log(path);
    console.log(`\n${nextSteps(name)}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error("Usage: npm run new-app <name>   (lowercase letters and digits, for example: npm run new-app tide)");
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
