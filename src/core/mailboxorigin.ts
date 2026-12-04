/**
 * Where the vault mailbox relay runs (see src/core/mailbox.ts). One value per build:
 *  - Store build: `MAILBOX_ORIGIN` from the shell or .env, fixed into the bundle by vite.config.ts. Unset, the
 *    bundle holds `MAILBOX_ORIGIN_UNSET`, and `scripts/pack.mjs --store` refuses to pack it.
 *  - Dev page and tests: the local relay of `npm run mailbox:dev`.
 */
export const DEV_MAILBOX_ORIGIN = "http://127.0.0.1:8790";
/** What a store build holds when it was built without MAILBOX_ORIGIN. It never resolves (.invalid). */
export const MAILBOX_ORIGIN_UNSET = "https://mailbox-origin-not-set.invalid";

/** The build replaces this expression with a literal. Under vitest with no `process` (the WebView test) there is no `import.meta.env`. */
function fromBuild(): string | undefined {
  try {
    return import.meta.env.MAILBOX_ORIGIN;
  } catch {
    return undefined;
  }
}

export const MAILBOX_ORIGIN: string = fromBuild() || DEV_MAILBOX_ORIGIN;
