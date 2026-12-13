// Packs the five glasses apps into .ehpk files.
// Run as: node --env-file-if-exists=.env scripts/pack.mjs (npm run pack builds first)
// The tracked apps/<app>/app.json files hold a placeholder network whitelist.
// This script copies each manifest to dist/manifests/<app>.json with the whitelist
// set to HUD_ORIGIN (the Mac server's origin, for example http://<mac-lan-ip>:5173),
// then runs "evenhub pack" on that copy. The tracked manifests are never changed.
//
// Store mode: node --env-file-if-exists=.env scripts/pack.mjs --store (npm run pack:store builds first)
// It reads STORE_ID_PREFIX, writes dist/manifests/store/<app>.json with the store whitelist and
// permission texts from STORE_APPS, checks the manifest and the built folder, then packs
// dist/store/<app> into dist/store/<app>.ehpk. The store build has no server and no secrets.
// It also reads MAILBOX_ORIGIN (the vault mailbox relay of Answers, https only), adds it to the
// whitelist of Answers, and checks that dist/store/answers was built with the same value.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const APPS = ["answers", "around", "sky", "code", "hackos"];

/** Returns HUD_ORIGIN when it is a plain http or https origin; throws a readable error if not. */
export function checkOrigin(value) {
  if (!value) {
    throw new Error("HUD_ORIGIN is not set. Add HUD_ORIGIN=http://<your-mac-lan-ip>:5173 to .env.");
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`HUD_ORIGIN "${value}" is not a URL. Use a value like http://<your-mac-lan-ip>:5173.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`HUD_ORIGIN "${value}" must start with http:// or https://.`);
  }
  if (url.origin !== value) {
    throw new Error(`HUD_ORIGIN "${value}" must be an origin only (scheme, host and port, no path). Use "${url.origin}".`);
  }
  return value;
}

/** Returns a copy of the manifest with every network whitelist set to [origin]. The input is not changed. */
export function stampManifest(manifest, origin) {
  const permissions = manifest.permissions ?? [];
  if (!permissions.some((p) => p.name === "network")) {
    throw new Error(`Manifest ${manifest.package_id ?? "(no package_id)"} has no network permission to stamp.`);
  }
  return {
    ...manifest,
    permissions: permissions.map((p) => (p.name === "network" ? { ...p, whitelist: [origin] } : p)),
  };
}

/**
 * Store data for each app: the network whitelist (full https origins, no path) and the permission texts.
 * Edit this table to change what a store package may reach or says to the user.
 */
const NETWORK_DESC =
  "Sends requests straight to the services you set up, using your own keys. The keys stay on your phone. We run no server.";
const POSITION_DESC =
  "Uses your phone's position to ask the flight-data, map and traffic services you set up for what is near you. It goes to no one else.";
const FLIGHT_ORIGINS = [
  "https://fr24api.flightradar24.com",
  "https://adsbexchange-com1.p.rapidapi.com",
  "https://airlabs.co",
  "https://api.airplanes.live",
];
const CLAUDE_ORIGINS = ["https://api.anthropic.com", "https://api.groq.com", "https://api.openai.com", "https://api.github.com"];
export const STORE_APPS = {
  sky: {
    whitelist: FLIGHT_ORIGINS,
    desc: { network: NETWORK_DESC, location: POSITION_DESC },
  },
  around: {
    whitelist: [...FLIGHT_ORIGINS, "https://overpass-api.de", "https://maps.mail.ru", "https://api.tomtom.com"],
    desc: { network: NETWORK_DESC, location: POSITION_DESC },
  },
  answers: {
    whitelist: CLAUDE_ORIGINS,
    /** The vault mailbox relay (MAILBOX_ORIGIN) joins this whitelist when the package is made. */
    mailbox: true,
    desc: {
      network:
        "Sends text to Claude and audio to the speech service you chose (Groq or OpenAI), with your own keys. Notes go to your GitHub repo, or through an encrypted mailbox that passes notes between Answers and the Answers for G2 plugin in your Obsidian; it cannot read them.",
      "g2-microphone":
        "Listens through the glasses while listening is on. The audio goes to the speech-to-text service you chose (Groq or OpenAI), with your own key. We never receive it.",
    },
  },
  hackos: {
    whitelist: ["https://api.anthropic.com", "https://openrouter.ai", "https://api.openai.com", "https://api.groq.com"],
    desc: {
      network:
        "Sends your messages to the model service you set up (Anthropic, OpenRouter, OpenAI or Groq), with your own key. The key stays on your phone. We run no server.",
      "g2-microphone":
        "Records your voice only while you hold the touchpad. The audio goes to the speech service you set up, with your own key. We never receive it.",
    },
  },
  code: {
    whitelist: CLAUDE_ORIGINS,
    desc: {
      network:
        "Sends your instructions to Claude with your own key, and to your own GitHub repo if you connect one. Keys stay on your phone. We run no server.",
      "g2-microphone":
        "Records your voice only while you hold the touchpad. The audio goes to the speech-to-text service you set up, with your own key. We never receive it.",
    },
  },
};

const STORE_PERMISSIONS = ["network", "location", "g2-microphone", "phone-microphone", "album", "camera"];
const MAX_PACKAGE_BYTES = 10 * 1024 * 1024;
const SECRET_NAME = /(_KEY|_TOKEN|_SECRET)$/;

/** Returns MAILBOX_ORIGIN when it is an https origin; throws a readable error if not. */
export function checkMailboxOrigin(value) {
  if (!value) {
    throw new Error(
      "MAILBOX_ORIGIN is not set. Answers needs the vault mailbox relay for Obsidian. Add MAILBOX_ORIGIN=https://<your-relay> to .env, then run npm run pack:store again.",
    );
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`MAILBOX_ORIGIN "${value}" is not a URL. Use a value like https://mailbox.example.com.`);
  }
  if (url.protocol !== "https:") throw new Error(`MAILBOX_ORIGIN "${value}" must start with https://. The store allows only https.`);
  if (url.origin !== value) throw new Error(`MAILBOX_ORIGIN "${value}" must be an origin only (no path). Use "${url.origin}".`);
  if (url.hostname.endsWith(".invalid")) throw new Error(`MAILBOX_ORIGIN "${value}" is the placeholder. Set the real relay.`);
  return value;
}

/** Throws when the built app does not hold the mailbox origin: it was built without MAILBOX_ORIGIN or with another one. */
export function checkBundleOrigin(dir, origin) {
  const found = listFiles(dir).some((file) => /\.(js|html)$/.test(file) && readFileSync(file, "utf8").includes(origin));
  if (!found) {
    throw new Error(`Bundle ${dir} was not built with MAILBOX_ORIGIN=${origin}. Run npm run build:store with the same MAILBOX_ORIGIN.`);
  }
}

/** Returns STORE_ID_PREFIX when it is a valid reverse-domain prefix; throws a readable error if not. */
export function checkStorePrefix(value) {
  if (!value) {
    throw new Error("STORE_ID_PREFIX is not set. Add STORE_ID_PREFIX=com.example.g2hud to .env.");
  }
  const bad = checkPackageId(value);
  if (bad) throw new Error(`STORE_ID_PREFIX "${value}" is not valid: ${bad}`);
  return value;
}

/** Returns a problem text for a bad package_id, or "" when it follows the store rule. */
function checkPackageId(id) {
  if (typeof id !== "string" || !id) return "package_id is empty.";
  const parts = id.split(".");
  if (parts.length < 2) return "use at least two segments separated by dots, like com.example.";
  const bad = parts.find((p) => !/^[a-z][a-z0-9]*$/.test(p));
  return bad === undefined ? "" : `segment "${bad}" must start with a lowercase letter and hold only lowercase letters and digits.`;
}

const versionParts = (v) => v.split(".").map(Number);
function versionAtLeast(v, min) {
  const a = versionParts(v);
  const b = versionParts(min);
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

/** Throws a readable error naming the app and the rule when a store manifest breaks an Even Hub rule. */
export function checkStoreManifest(manifest) {
  const label = manifest?.package_id ?? manifest?.name ?? "(unnamed app)";
  const fail = (rule) => {
    throw new Error(`Store manifest for ${label}: ${rule}`);
  };
  const idProblem = checkPackageId(manifest.package_id);
  if (idProblem) fail(`package_id "${manifest.package_id}": ${idProblem}`);
  if (typeof manifest.name !== "string" || !manifest.name) fail("name is required.");
  if (manifest.name.length > 20) fail(`name "${manifest.name}" must be 20 characters or fewer.`);
  if (/even/i.test(manifest.name)) fail(`name "${manifest.name}" must not contain "Even".`);
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version ?? "")) fail(`version "${manifest.version}" must be x.y.z only.`);
  if (manifest.edition !== "202601") fail(`edition "${manifest.edition}" must be exactly "202601".`);
  if (!/^\d+\.\d+\.\d+$/.test(manifest.min_sdk_version ?? "")) fail("min_sdk_version is required and must be x.y.z.");
  if (!versionAtLeast(manifest.min_sdk_version, "0.0.14")) fail(`min_sdk_version "${manifest.min_sdk_version}" must be 0.0.14 or higher.`);
  if (!manifest.entrypoint) fail("entrypoint is required.");
  const seen = new Set();
  for (const p of manifest.permissions ?? []) {
    if (!STORE_PERMISSIONS.includes(p.name)) fail(`permission "${p.name}" is not allowed. Use one of: ${STORE_PERMISSIONS.join(", ")}.`);
    if (seen.has(p.name)) fail(`permission "${p.name}" is declared twice.`);
    seen.add(p.name);
    if (typeof p.desc !== "string" || p.desc.length < 1 || p.desc.length > 300) {
      fail(`permission "${p.name}" needs a desc of 1 to 300 characters.`);
    }
    if (p.name !== "network") continue;
    if (!Array.isArray(p.whitelist) || p.whitelist.length === 0) fail("the network permission needs a whitelist.");
    for (const entry of p.whitelist) {
      if (typeof entry !== "string" || entry.includes("*")) fail(`whitelist entry "${entry}" must not use a wildcard.`);
      let url;
      try {
        url = new URL(entry);
      } catch {
        fail(`whitelist entry "${entry}" must be a full origin like https://api.example.com.`);
      }
      if (url.protocol !== "https:") fail(`whitelist entry "${entry}" must use https.`);
      if (url.origin !== entry) fail(`whitelist entry "${entry}" must be an origin only. Use "${url.origin}".`);
    }
    if (new Set(p.whitelist).size !== p.whitelist.length) fail("the whitelist has a duplicate entry.");
  }
}

/**
 * Returns the store manifest for an app: the tracked manifest with the store id, whitelist and permission texts.
 * An app with `mailbox: true` also gets `mailboxOrigin` (checked by checkMailboxOrigin) in its whitelist.
 */
export function storeManifest(manifest, app, prefix, table = STORE_APPS, mailboxOrigin = undefined) {
  const entry = table[app];
  if (!entry) throw new Error(`No store data for app "${app}". Add it to STORE_APPS in scripts/pack.mjs.`);
  const whitelist = entry.mailbox ? [...entry.whitelist, checkMailboxOrigin(mailboxOrigin)] : [...entry.whitelist];
  const declared = (manifest.permissions ?? []).map((p) => p.name);
  const permissions = declared.map((name) => {
    if (name === "network") return { name, desc: entry.desc.network, whitelist };
    if (!entry.desc[name]) throw new Error(`No store text for the "${name}" permission of ${app}. Add it to STORE_APPS.`);
    return { name, desc: entry.desc[name] };
  });
  return { ...manifest, package_id: `${prefix}.${app}`, permissions };
}

function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? listFiles(join(dir, e.name)) : [join(dir, e.name)],
  );
}

/**
 * Throws when the built folder is not safe to ship: entrypoint missing, folder over 10 MB, or a file
 * holds the value of a secret environment variable (name ends in _KEY, _TOKEN or _SECRET, or is HUD_TOKEN).
 * The error names the variable and the file, never the value.
 */
export function checkBundle(dir, env, entrypoint = "index.html") {
  if (!existsSync(join(dir, entrypoint))) throw new Error(`Bundle ${dir} has no ${entrypoint}.`);
  const files = listFiles(dir);
  const total = files.reduce((sum, f) => sum + statSync(f).size, 0);
  if (total > MAX_PACKAGE_BYTES) {
    throw new Error(`Bundle ${dir} is ${(total / 1048576).toFixed(1)} MB. The store allows about 10 MB.`);
  }
  const secrets = Object.entries(env).filter(([name, value]) => (SECRET_NAME.test(name) || name === "HUD_TOKEN") && (value ?? "").length >= 8);
  for (const file of files) {
    const data = readFileSync(file);
    for (const [name, value] of secrets) {
      if (data.includes(value)) {
        throw new Error(`Bundle file ${relative(dir, file)} contains the value of ${name}. Never bundle secrets. Remove it from the build.`);
      }
    }
  }
}

function packStore(root, evenhub) {
  let prefix;
  try {
    prefix = checkStorePrefix(process.env.STORE_ID_PREFIX);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  let mailboxOrigin;
  try {
    mailboxOrigin = checkMailboxOrigin(process.env.MAILBOX_ORIGIN);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  const outDir = join(root, "dist/manifests/store");
  mkdirSync(outDir, { recursive: true });
  for (const app of APPS) {
    const dir = join(root, "dist/store", app);
    if (!existsSync(dir)) {
      console.error(`dist/store/${app} does not exist. Run "npm run build:store" first.`);
      process.exit(1);
    }
    const tracked = JSON.parse(readFileSync(join(root, "apps", app, "app.json"), "utf8"));
    let manifest;
    try {
      manifest = storeManifest(tracked, app, prefix, STORE_APPS, mailboxOrigin);
      checkStoreManifest(manifest);
      checkBundle(dir, process.env, manifest.entrypoint);
      if (STORE_APPS[app].mailbox) checkBundleOrigin(dir, mailboxOrigin);
    } catch (error) {
      console.error(error.message);
      process.exit(1);
    }
    const file = join(outDir, `${app}.json`);
    writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
    run(evenhub, ["pack", file, dir, "-o", join(root, "dist/store", `${app}.ehpk`)], root);
  }
}

function run(evenhub, args, cwd) {
  const result = spawnSync(evenhub, args, { stdio: "inherit", cwd });
  if (result.error) {
    console.error(`Could not start evenhub: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  if (process.argv.includes("--store")) {
    packStore(root, join(root, "node_modules/.bin/evenhub"));
    return;
  }
  let origin;
  try {
    origin = checkOrigin(process.env.HUD_ORIGIN);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  const outDir = join(root, "dist/manifests");
  mkdirSync(outDir, { recursive: true });
  for (const app of APPS) {
    const manifest = JSON.parse(readFileSync(join(root, "apps", app, "app.json"), "utf8"));
    const stamped = join(outDir, `${app}.json`);
    writeFileSync(stamped, `${JSON.stringify(stampManifest(manifest, origin), null, 2)}\n`);
    const result = spawnSync(
      join(root, "node_modules/.bin/evenhub"),
      ["pack", stamped, join(root, "dist", app), "-o", `${app}.ehpk`],
      { stdio: "inherit", cwd: root },
    );
    if (result.error) {
      console.error(`Could not start evenhub: ${result.error.message}`);
      process.exit(1);
    }
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
