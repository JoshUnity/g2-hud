// Builds the Obsidian plugin into obsidian-plugin/dist: main.js (one CommonJS bundle), manifest.json, styles.css.
// G2_MAILBOX_URL=https://… sets the relay built into the release (users can change it under Advanced).
import { build } from "esbuild";
import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "dist");
const relay = (process.env.G2_MAILBOX_URL ?? "").trim();
if (relay && !/^https:\/\/[^/]+\/?$/.test(relay)) {
  console.error(`G2_MAILBOX_URL must be an https origin with no path, not "${relay}".`);
  process.exit(1);
}

// zod's "locales" namespace holds error messages in about 50 languages (most of the bundle). The plugin shows its own
// messages, so only English is bundled; nothing reads z.locales.
const zodEnglish = join(dirname(createRequire(import.meta.url).resolve("zod/v4/locales")), "en.js");
const zodEnglishOnly = {
  name: "zod-english-only",
  setup(b) {
    b.onResolve({ filter: /^\.\.\/locales\/index\.js$/ }, (args) => (args.importer.includes(`${sep}zod${sep}`) ? { path: "zod-locales", namespace: "zod-english" } : undefined));
    b.onLoad({ filter: /.*/, namespace: "zod-english" }, () => ({ contents: `export { default as en } from "./en.js";`, resolveDir: dirname(zodEnglish), loader: "js" }));
  },
};

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: [join(here, "src/main.ts")],
  outfile: join(out, "main.js"),
  bundle: true,
  format: "cjs",
  // Obsidian mobile runs in the system WebView: iOS 16.4+ Safari, Android System WebView.
  target: "es2020",
  // The browser platform makes any Node import a build error: the plugin must run on Obsidian mobile.
  platform: "browser",
  external: ["obsidian", "electron", "@codemirror/*", "@lezer/*"],
  define: { __RELAY_URL__: JSON.stringify(relay.replace(/\/$/, "")) },
  sourcemap: false,
  minify: false,
  legalComments: "inline",
  logLevel: "warning",
  plugins: [zodEnglishOnly],
});

// A lookbehind in a regular expression stops the whole file from loading on iOS before 16.4.
const js = await readFile(join(out, "main.js"), "utf8");
if (/\(\?<[=!]/.test(js)) {
  console.error("dist/main.js holds a lookbehind regular expression; Obsidian on older iOS cannot load it.");
  process.exit(1);
}
await copyFile(join(here, "manifest.json"), join(out, "manifest.json"));
await copyFile(join(here, "styles.css"), join(out, "styles.css"));
console.log(`Built ${join("obsidian-plugin", "dist")} (main.js ${Math.round(js.length / 1024)} KB)${relay ? ` with relay ${relay}` : " with no built-in relay"}.`);
