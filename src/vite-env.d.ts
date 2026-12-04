/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" in the store build. The only variable the builds expose to the page. */
  readonly VITE_STORE?: string;
  /** The app a store build is made for ("sky"); unset in tests and the dev page. */
  readonly VITE_STORE_APP?: string;
  /** The vault mailbox relay of an app build (src/core/mailboxorigin.ts); unset in tests and the dev page. */
  readonly MAILBOX_ORIGIN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
