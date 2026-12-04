// Copies obsidian-plugin/dist into <vault>/.obsidian/plugins/answers-g2/. Keeps the plugin's data.json (the pairing code).
// Usage: npm run plugin:install -- "/path/to/vault"
import { copyFile, mkdir, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const vault = process.argv[2];
if (!vault) {
  console.error('Give the vault folder: npm run plugin:install -- "/path/to/vault"');
  process.exit(1);
}
const isDir = async (path) => (await stat(path).catch(() => null))?.isDirectory() ?? false;
const root = resolve(vault);
if (!(await isDir(join(root, ".obsidian")))) {
  console.error(`${root} has no .obsidian folder, so it is not an Obsidian vault. Open it in Obsidian once, then try again.`);
  process.exit(1);
}
const dist = join(here, "dist");
for (const name of ["main.js", "manifest.json"]) {
  if (!(await stat(join(dist, name)).catch(() => null))) {
    console.error("No build found. Run npm run plugin:build first.");
    process.exit(1);
  }
}
const target = join(root, ".obsidian", "plugins", "answers-g2");
await mkdir(target, { recursive: true });
for (const name of ["main.js", "manifest.json", "styles.css"]) await copyFile(join(dist, name), join(target, name));
console.log(`Installed to ${target}. In Obsidian: Settings → Community plugins → turn on "Answers for G2" (reload Obsidian if it was on).`);
