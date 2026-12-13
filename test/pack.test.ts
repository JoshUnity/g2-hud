import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

type Manifest = { package_id?: string; permissions?: { name: string; desc?: string; whitelist?: string[] }[]; [key: string]: unknown };
type PackModule = {
  APPS: string[];
  checkOrigin(value: string | undefined): string;
  stampManifest(manifest: Manifest, origin: string): Manifest;
  STORE_APPS: Record<string, { whitelist: string[]; mailbox?: boolean; desc: Record<string, string> }>;
  checkStorePrefix(value: string | undefined): string;
  checkStoreManifest(manifest: Manifest): void;
  storeManifest(manifest: Manifest, app: string, prefix: string, table?: unknown, mailboxOrigin?: string): Manifest;
  checkBundle(dir: string, env: Record<string, string | undefined>, entrypoint?: string): void;
};

// The script is plain JavaScript without type declarations, so it is imported through a URL.
const packUrl = new URL("../scripts/pack.mjs", import.meta.url).href;
const { APPS, checkOrigin, stampManifest, STORE_APPS, checkStorePrefix, checkStoreManifest, storeManifest, checkBundle } = (await import(packUrl)) as PackModule;
const read = (app: string): Manifest => JSON.parse(readFileSync(new URL(`../apps/${app}/app.json`, import.meta.url), "utf8"));
const whitelists = (m: Manifest) => (m.permissions ?? []).filter((p) => p.name === "network").map((p) => p.whitelist);

describe("pack manifests", () => {
  it("keeps only the documentation address in the tracked manifests", () => {
    for (const app of APPS) expect(whitelists(read(app))).toEqual([["http://192.0.2.1:5173"]]);
  });

  it("lets the store packages of Sky and Around call airplanes.live, by its https origin only", () => {
    for (const app of ["sky", "around"]) expect(STORE_APPS[app]?.whitelist).toContain("https://api.airplanes.live");
  });

  it("sets every network whitelist to HUD_ORIGIN and leaves the rest alone", () => {
    for (const app of APPS) {
      const manifest = read(app);
      const before = JSON.stringify(manifest);
      const stamped = stampManifest(manifest, "http://10.0.0.5:5173");
      expect(whitelists(stamped)).toEqual([["http://10.0.0.5:5173"]]);
      expect(stamped.permissions?.filter((p) => p.name !== "network")).toEqual(
        manifest.permissions?.filter((p) => p.name !== "network"),
      );
      expect({ ...stamped, permissions: undefined }).toEqual({ ...manifest, permissions: undefined });
      expect(JSON.stringify(manifest)).toBe(before);
    }
  });

  it("refuses a manifest with no network permission", () => {
    expect(() => stampManifest({ package_id: "x", permissions: [] }, "http://10.0.0.5:5173")).toThrow(/no network permission/);
  });

  it("accepts http and https origins", () => {
    expect(checkOrigin("http://10.0.0.5:5173")).toBe("http://10.0.0.5:5173");
    expect(checkOrigin("https://hud.example.com")).toBe("https://hud.example.com");
  });

  it("stops on a missing or malformed HUD_ORIGIN", () => {
    expect(() => checkOrigin(undefined)).toThrow(/HUD_ORIGIN is not set/);
    expect(() => checkOrigin("")).toThrow(/HUD_ORIGIN is not set/);
    expect(() => checkOrigin("10.0.0.5:5173")).toThrow(/not a URL/);
    expect(() => checkOrigin("ftp://10.0.0.5")).toThrow(/http:\/\/ or https:\/\//);
    expect(() => checkOrigin("not a url")).toThrow(/not a URL/);
    expect(() => checkOrigin("ws://10.0.0.5:5173")).toThrow(/http:\/\/ or https:\/\//);
    expect(() => checkOrigin("http://10.0.0.5:5173/apps/answers/")).toThrow(/origin only.*"http:\/\/10\.0\.0\.5:5173"/);
    expect(() => checkOrigin("http://10.0.0.5:5173/")).toThrow(/origin only/);
  });
});

describe("store manifests", () => {
  const MAILBOX = "https://mailbox.example.workers.dev";
  const build = (app: string) => storeManifest(read(app), app, "com.example.g2hud", STORE_APPS, MAILBOX);

  it("keeps the store table in step with the apps and uses only https origins", () => {
    expect(Object.keys(STORE_APPS).sort()).toEqual([...APPS].sort());
    for (const app of APPS) {
      expect(STORE_APPS[app]!.whitelist.length).toBeGreaterThan(0);
      for (const entry of STORE_APPS[app]!.whitelist) {
        const url = new URL(entry);
        expect(url.protocol).toBe("https:");
        expect(url.origin).toBe(entry);
      }
    }
  });

  it("builds a valid store manifest for every app and keeps the declared permission set", () => {
    for (const app of APPS) {
      const manifest = build(app);
      expect(manifest.package_id).toBe(`com.example.g2hud.${app}`);
      expect(manifest.permissions?.map((p) => p.name)).toEqual(read(app).permissions?.map((p) => p.name));
      expect(whitelists(manifest)).toEqual([[...STORE_APPS[app]!.whitelist, ...(STORE_APPS[app]!.mailbox ? [MAILBOX] : [])]]);
      expect(() => checkStoreManifest(manifest)).not.toThrow();
    }
  });

  it("does not change the tracked manifest", () => {
    const manifest = read("answers");
    const before = JSON.stringify(manifest);
    build("answers");
    expect(JSON.stringify(manifest)).toBe(before);
  });

  it("checks the id prefix", () => {
    expect(checkStorePrefix("com.example.g2hud")).toBe("com.example.g2hud");
    expect(() => checkStorePrefix(undefined)).toThrow(/not set/);
    expect(() => checkStorePrefix("example")).toThrow(/two segments/);
    expect(() => checkStorePrefix("com.my-app")).toThrow(/lowercase/);
    expect(() => checkStorePrefix("com.example.1app")).toThrow(/lowercase/);
    expect(() => checkStorePrefix("com.Example")).toThrow(/lowercase/);
  });

  it("names the app and the rule when a manifest breaks one", () => {
    const good = build("sky");
    const bad = (patch: Partial<Manifest>, rule: RegExp) =>
      expect(() => checkStoreManifest({ ...good, ...patch })).toThrow(new RegExp(`sky.*${rule.source}`));
    bad({ package_id: "com.my_app.sky" }, /package_id/);
    bad({ name: "A name that is far too long" }, /20 characters/);
    bad({ name: "Sky Evenings" }, /Even/);
    bad({ version: "1.0" }, /x\.y\.z/);
    bad({ edition: "202501" }, /202601/);
    bad({ min_sdk_version: "0.0.13" }, /0\.0\.14/);
    bad({ min_sdk_version: undefined }, /min_sdk_version/);
    bad({ entrypoint: "" }, /entrypoint/);
    bad({ permissions: [{ name: "bluetooth", desc: "x" }] }, /not allowed/);
    bad({ permissions: [{ name: "location", desc: "" }] }, /1 to 300/);
    bad({ permissions: [{ name: "location", desc: "x".repeat(301) }] }, /1 to 300/);
    bad({ permissions: [{ name: "network", desc: "x", whitelist: ["http://api.example.com"] }] }, /https/);
    bad({ permissions: [{ name: "network", desc: "x", whitelist: ["https://*.example.com"] }] }, /wildcard/);
    bad({ permissions: [{ name: "network", desc: "x", whitelist: ["api.example.com"] }] }, /full origin/);
    bad({ permissions: [{ name: "network", desc: "x", whitelist: ["https://api.example.com/v1"] }] }, /origin only/);
    bad({ permissions: [{ name: "network", desc: "x", whitelist: [] }] }, /whitelist/);
  });

  it("keeps every store permission text within the limit", () => {
    for (const app of APPS) {
      for (const text of Object.values(STORE_APPS[app]!.desc)) {
        expect(text.length).toBeGreaterThan(0);
        expect(text.length).toBeLessThanOrEqual(300);
      }
    }
  });
});

describe("store bundle check", () => {
  const folder = (files: Record<string, string | Buffer>) => {
    const dir = mkdtempSync(join(tmpdir(), "bundle-"));
    for (const [name, data] of Object.entries(files)) {
      mkdirSync(join(dir, name, ".."), { recursive: true });
      writeFileSync(join(dir, name), data);
    }
    return dir;
  };

  it("accepts a clean folder", () => {
    const dir = folder({ "index.html": "<html></html>", "assets/app.js": "console.info(1)" });
    expect(() => checkBundle(dir, { ANTHROPIC_API_KEY: "sk-ant-secret-value", HUD_TOKEN: "abcdef0123456789" })).not.toThrow();
  });

  it("fails when a file holds a secret and names the variable, not the value", () => {
    const dir = folder({ "index.html": "x", "assets/app.js": 'fetch("k=sk-ant-secret-value")' });
    const run = () => checkBundle(dir, { ANTHROPIC_API_KEY: "sk-ant-secret-value" });
    expect(run).toThrow(/ANTHROPIC_API_KEY/);
    expect(run).toThrow(/assets.app\.js/);
    try {
      run();
    } catch (error) {
      expect((error as Error).message).not.toContain("sk-ant-secret-value");
    }
    expect(() => checkBundle(dir, { HUD_TOKEN: "sk-ant-secret-value" })).toThrow(/HUD_TOKEN/);
    expect(() => checkBundle(dir, { GITHUB_TOKEN: "sk-ant-secret-value" })).toThrow(/GITHUB_TOKEN/);
    expect(() => checkBundle(dir, { APP_SECRET: "sk-ant-secret-value" })).toThrow(/APP_SECRET/);
  });

  it("ignores short values and other variable names", () => {
    const dir = folder({ "index.html": "short1 and plainvalue123" });
    expect(() => checkBundle(dir, { SOME_KEY: "short1", HOME_DIR: "plainvalue123" })).not.toThrow();
  });

  it("fails when the entrypoint is missing", () => {
    expect(() => checkBundle(folder({ "other.html": "x" }), {})).toThrow(/no index\.html/);
  });

  it("fails when the folder is over 10 MB", () => {
    const dir = folder({ "index.html": "x", "big.bin": Buffer.alloc(10 * 1024 * 1024 + 1) });
    expect(() => checkBundle(dir, {})).toThrow(/10 MB/);
  });
});
