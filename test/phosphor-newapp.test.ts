import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { OsEventTypeList, StartUpPageCreateResult, type EvenHubEvent } from "@evenrealities/even_hub_sdk";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BRIEF_TEMPLATE, nameProblems, newApp, nextSteps } from "../scripts/new-app";
import { checkIconGrid } from "../src/core/icon";

/**
 * `npm run new-app`: one sample app is generated into a temp folder (never into the repo). The folder links to
 * the repo's src/phosphor, src/core, src/store, server and node_modules, so the sample typechecks and boots as it would here.
 */
const REPO = resolve(".");
const NAME = "tide";
let root = "";

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "phosphor-newapp-"));
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "apps"));
  for (const dir of ["phosphor", "core", "store"]) symlinkSync(join(REPO, "src", dir), join(root, "src", dir), "dir");
  symlinkSync(join(REPO, "src", "vite-env.d.ts"), join(root, "src", "vite-env.d.ts"));
  symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"), "dir");
  // The store engine imports some server modules (pure ones) through ../../server.
  symlinkSync(join(REPO, "server"), join(root, "server"), "dir");
  await newApp(NAME, root);
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("new-app: names", () => {
  it("takes lowercase letters and digits, and refuses a taken name, an Even name and a long one", () => {
    expect(nameProblems("tide2")).toEqual([]);
    expect(nameProblems("Tide")).not.toEqual([]);
    expect(nameProblems("2tide")).not.toEqual([]);
    expect(nameProblems("my-app")).not.toEqual([]);
    expect(nameProblems("")).not.toEqual([]);
    expect(nameProblems("sky")).not.toEqual([]);
    expect(nameProblems("phosphor")).not.toEqual([]);
    expect(nameProblems("eventide")).not.toEqual([]);
    expect(nameProblems("a".repeat(21))).not.toEqual([]);
    expect(nameProblems("a".repeat(20))).toEqual([]);
  });

  it("refuses to write over an app it already made", async () => {
    await expect(newApp(NAME, root)).rejects.toThrow(/already used/);
  });
});

describe("new-app: the sample", () => {
  it("writes the manifest, the page, the source, the brief and a valid store icon", () => {
    for (const file of ["apps/tide/app.json", "apps/tide/index.html", "apps/tide/icon.png", "src/tide/main.ts", "src/tide/icon.ts", "src/tide/view.ts", "src/tide/demo.ts", "src/tide/BRIEF.md"])
      expect(existsSync(join(root, file)), file).toBe(true);
    const manifest = JSON.parse(readFileSync(join(root, "apps/tide/app.json"), "utf8")) as { package_id: string; name: string };
    expect(manifest.package_id).toBe("dev.local.g2hud.tide");
    expect(manifest.name).toBe("Tide");
    expect(readFileSync(join(root, "apps/tide/index.html"), "utf8")).toContain('src="../../src/tide/main.ts"');
    for (const file of ["main.ts", "view.ts", "icon.ts", "demo.ts", "BRIEF.md"]) expect(readFileSync(join(root, "src/tide", file), "utf8")).not.toMatch(/\{\{/);
    expect(readFileSync(join(root, "src/tide/view.ts"), "utf8")).toContain("// TODO: your hero");
    const brief = readFileSync(join(root, "src/tide/BRIEF.md"), "utf8");
    if (existsSync(BRIEF_TEMPLATE)) expect(brief).not.toMatch(/<App name>|\{\{/);
    else expect(brief).toContain("# Tide: brief");
    expect(nextSteps(NAME)).toContain("scripts/pack.mjs");
  });

  it("its icon is a valid grid and a valid portal PNG", async () => {
    const { ICON } = (await import(join(root, "src/tide/icon.ts"))) as { ICON: string[] };
    expect(() => checkIconGrid(ICON)).not.toThrow();
    const png = readFileSync(join(root, "apps/tide/icon.png"));
    expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
    expect(png.length).toBeLessThan(1024 * 1024);
  });

  it("typechecks (strict, as the repo)", () => {
    const config = JSON.parse(readFileSync(join(REPO, "tsconfig.json"), "utf8")) as { compilerOptions: object };
    writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: config.compilerOptions, include: ["src/tide", "src/vite-env.d.ts"] }));
    const tsc = join(REPO, "node_modules", ".bin", "tsc");
    let output = "";
    try {
      execFileSync(tsc, ["--noEmit", "-p", join(root, "tsconfig.json")], { encoding: "utf8", stdio: "pipe" });
    } catch (error) {
      output = String((error as { stdout?: string }).stdout ?? error);
    }
    expect(output).toBe("");
  }, 60_000);
});

describe("new-app: the sample boots", () => {
  afterEach(() => {
    vi.doUnmock("@evenrealities/even_hub_sdk");
    vi.doUnmock("../src/core/net");
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function boot(search: string) {
    vi.resetModules();
    vi.stubGlobal("location", { search, protocol: "http:", host: "localhost" });
    const close = vi.fn();
    let connected: string | null = null;
    let deliver: (message: unknown) => void = () => {};
    vi.doMock("../src/core/net", () => ({
      connectServer: (onMessage: (message: unknown) => void, _c: unknown, app: string) => (
        (connected = app), (deliver = onMessage), { send: () => {}, sendBinary: () => {}, isOpen: () => false, close }
      ),
      MISSING_KEY_MESSAGE: "No pairing key.",
    }));
    const sends: { kind: string; arg: unknown }[] = [];
    const listeners = new Set<(e: EvenHubEvent) => void>();
    const bridge = {
      createStartUpPageContainer: async (arg: unknown) => (sends.push({ kind: "create", arg }), StartUpPageCreateResult.success),
      rebuildPageContainer: async (arg: unknown) => (sends.push({ kind: "rebuild", arg }), true),
      textContainerUpgrade: async (arg: unknown) => (sends.push({ kind: "text", arg }), true),
      updateImageRawData: async (arg: unknown) => (sends.push({ kind: "image", arg }), 0),
      shutDownPageContainer: vi.fn(async () => true),
      onEvenHubEvent: (fn: (e: EvenHubEvent) => void) => (listeners.add(fn), () => listeners.delete(fn)),
    };
    vi.doMock("@evenrealities/even_hub_sdk", async (importOriginal) => ({
      ...(await importOriginal<typeof import("@evenrealities/even_hub_sdk")>()),
      waitForEvenAppBridge: async () => bridge,
    }));
    await import(join(root, "src/tide/main.ts"));
    await vi.waitFor(() => expect(sends.some((s) => s.kind === "create")).toBe(true));
    const emit = (eventType: OsEventTypeList) => {
      for (const l of [...listeners]) l({ sysEvent: { eventType } } as EvenHubEvent);
    };
    const texts = () => sends.filter((s) => s.kind === "text").map((s) => s.arg as { containerName: string; content: string });
    return { sends, listeners, bridge, close, emit, texts, connected: () => connected, deliver: (m: unknown) => deliver(m) };
  }

  it("with ?demo=1 it opens the frame page, takes demo input on the live path, and exits on a double tap", async () => {
    const t = await boot("?demo=1&intro=0&load=off");
    const page = t.sends.find((s) => s.kind === "create")?.arg as { containerTotalNum: number; textObject: { containerName: string; isEventCapture: number }[] };
    expect(page.containerTotalNum).toBe(7);
    expect(page.textObject.map((o) => [o.containerName, o.isEventCapture])).toEqual([["status", 0], ["body", 1], ["hint", 0]]);
    expect(t.connected()).toBe(null);
    await vi.waitFor(() => expect(t.texts().some((x) => x.containerName === "status" && x.content.startsWith("Tide  ·  Demo"))).toBe(true));
    await vi.waitFor(() => expect(t.sends.some((s) => s.kind === "image")).toBe(true));
    t.emit(OsEventTypeList.DOUBLE_CLICK_EVENT);
    expect(t.bridge.shutDownPageContainer).toHaveBeenCalledWith(1);
    t.emit(OsEventTypeList.SYSTEM_EXIT_EVENT);
    expect(t.listeners.size).toBe(0);
  });

  it("live (no demo) it connects as its own app and shows a server error as a notice", async () => {
    const t = await boot("?k=key&intro=0&load=0.5");
    expect(t.connected()).toBe("tide");
    t.deliver({ type: "error", message: "No pairing key." });
    await vi.waitFor(() => expect(t.texts()).toContainEqual(expect.objectContaining({ containerName: "body", content: "No pairing key." })));
    t.deliver({ type: "status", text: "High tide 14:02" });
    await vi.waitFor(() => expect(t.texts()).toContainEqual(expect.objectContaining({ containerName: "status", content: "Tide  ·  High tide 14:02" })));
    t.emit(OsEventTypeList.SYSTEM_EXIT_EVENT);
    expect(t.close).toHaveBeenCalledTimes(1);
  });

  it("the store build shows the first-run notice and connects to nothing", async () => {
    vi.stubEnv("VITE_STORE", "1");
    const t = await boot("?intro=0");
    const page = t.sends.find((s) => s.kind === "create")?.arg as { textObject: { containerName: string; content: string }[] };
    expect(page.textObject.find((o) => o.containerName === "body")?.content).toBe("Open Tide on your phone to finish set-up.");
    expect(t.connected()).toBe(null);
    t.emit(OsEventTypeList.SYSTEM_EXIT_EVENT);
  });
});
