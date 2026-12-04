import { defineConfig, loadEnv } from "vite";

const app = process.env.APP;
/** VITE_STORE=1 selects the store build (no server, the page does the work): see src/core/build.ts. */
const store = process.env.VITE_STORE === "1";

/**
 * Dev: one server for all five apps, at /apps/<name>/. Build: APP=<name> builds
 * one app into dist/<name> for packing. VITE_STORE=1 APP=<name> builds the store version into dist/store/<name>.
 * /ws goes to the HUD server, so each app talks to one origin only.
 */
export default defineConfig(({ mode }) => {
  // The server reads PORT from .env (tsx --env-file-if-exists); read the same value here.
  // The "PORT" prefix keeps every other .env value out of the Vite process.
  const serverPort = Number(loadEnv(mode, process.cwd(), "PORT").PORT ?? 8787);
  // The vault mailbox relay of the store build of Answers (src/core/mailboxorigin.ts), from the shell or .env.
  // The prefix lets only MAILBOX_ORIGIN* through, and `define` below passes exactly this one value to the page.
  const mailboxOrigin = loadEnv(mode, process.cwd(), "MAILBOX_ORIGIN").MAILBOX_ORIGIN?.trim() ?? "";
  return app
    ? {
        root: `apps/${app}`,
        base: "./",
        // No .env file is read for a build, and only VITE_STORE (and the one MAILBOX_ORIGIN value) can reach the code:
        // a key can never end up in a bundle.
        envDir: false,
        envPrefix: "VITE_STORE",
        // Fixed at build time. A branch on this value drops its imports from the sideload bundle (see src/core/build.ts).
        define: {
          "import.meta.env.VITE_STORE": JSON.stringify(store ? "1" : ""),
          "import.meta.env.VITE_STORE_APP": JSON.stringify(app),
          // Store build: the relay, or a placeholder that never resolves (pack --store refuses it). Sideload: the dev relay.
          "import.meta.env.MAILBOX_ORIGIN": JSON.stringify(store ? mailboxOrigin || "https://mailbox-origin-not-set.invalid" : ""),
        },
        build: { outDir: store ? `../../dist/store/${app}` : `../../dist/${app}`, emptyOutDir: true },
      }
    : {
        server: {
          host: true,
          port: 5173,
          strictPort: true,
          // The HUD server listens on loopback only.
          proxy: { "/ws": { target: `ws://127.0.0.1:${serverPort}`, ws: true } },
          // The LAN may load the apps and their client code, not context.md, server/ or test/.
          fs: { allow: ["apps", "src"] },
        },
      };
});
