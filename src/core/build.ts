/**
 * True in the store build (`VITE_STORE=1`): no server and no computer. The page does the work itself, with the keys
 * the user typed on the phone.
 *
 * Vite replaces `import.meta.env.VITE_STORE` with a literal when it builds. To keep store code out of the sideload
 * bundle, the branch that imports it must test that expression itself, `import.meta.env.VITE_STORE === "1"`, in the
 * same file: the bundler does not fold a constant that crosses a module boundary before it plans its chunks.
 * `STORE` is for everything else (tests, run-time checks).
 */
export const STORE: boolean = import.meta.env.VITE_STORE === "1";
