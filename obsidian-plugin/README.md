# Answers for G2

An Obsidian plugin for **Answers**, the Even Realities G2 glasses app that answers questions on the lens during a conversation. With this plugin, Answers can:

- **recall your notes**: when someone you have a note about comes up, Answers shows what your notes say about them;
- **save each meeting into your vault**: when a conversation ends, Answers writes a meeting note, and this plugin puts it in your meetings folder.

Answers runs on your phone, not on your computer, so the two meet in a mailbox on a relay. Everything in the mailbox is end-to-end encrypted with your pairing code: the relay cannot read it.

Works on Obsidian desktop and mobile. Obsidian Sync, iCloud or any other sync app then carries the meeting notes to your other devices.

## What leaves your device

Only this, and only sealed (AES-256-GCM, key derived from the pairing code with HKDF-SHA-256, see `src/core/mailbox.ts`):

- For each Markdown note in the **shared folders**: its path, a version (`modified time-size`), its size, and the **first 64 KB of its text**. A note with `recall: false` in its frontmatter sends its frontmatter only (Answers needs its name and aliases to keep them out of recall), never its text.
- The vault name and the list of shared folders.

Nothing else: no other folders, no hidden folders (`.obsidian`, `.trash`, …), no attachments, no drawings (`.excalidraw.md`), no sync conflict copies.

The relay sees only a random room id, sizes and times. It cannot read note text, paths or names. The pairing code never leaves your devices: the relay gets a key derived from it, not the code.

What comes back: meeting notes Answers sends. The plugin writes one only inside the meetings folder or a shared folder, never outside them, and never over a file that exists (a second note with the same name becomes `… 2.md`). It refuses any other path and logs a warning.

### Network use

The plugin talks to one server, the relay (Advanced → Relay address). It uses no other service, has no account, no telemetry and no ads.

| When | Call |
|---|---|
| Obsidian starts | upload the index if it changed; look at the inbox |
| 30 s after you create, change, rename or delete a note in a shared folder | upload the index |
| Every 10 min | compare the shared folders with the last upload, on the device; upload only if something changed |
| Every 5 min while Obsidian is open, and when you come back to Obsidian (at most once a minute) | look at the inbox |
| **Sync now** | both |

An unchanged vault costs no upload. The relay is shared by every user, so the inbox is not checked more often than that.

## Requirements

- Obsidian **1.5.7** or later (desktop, iOS, iPadOS, Android).
- On iPhone and iPad: **iOS / iPadOS 16.4** or later. The plugin seals notes with the WebView's `CompressionStream`, which Safari has from 16.4 ([MDN compatibility data](https://raw.githubusercontent.com/mdn/browser-compat-data/main/api/CompressionStream.json)). Obsidian itself runs on iOS 15.6 ([App Store](https://apps.apple.com/app/obsidian-connected-notes/id1557175442)); on 15.6 to 16.3 the plugin loads and says the device is too old.
- On Android: an Android System WebView from Chrome 80 or later (any updated phone).
- Web Crypto (`HKDF`, `AES-GCM`): Safari 11+, Chrome 41+ (same MDN data). HTTP goes through Obsidian's `requestUrl`, which has no CORS limits on desktop or mobile ([requestUrl](https://docs.obsidian.md/Reference/TypeScript+API/requestUrl)). No Node or Electron API is used: the build fails if any Node module is imported, and it fails if the bundle holds a regular expression lookbehind (iOS before 16.4 cannot parse one, [Mobile development](https://docs.obsidian.md/Plugins/Getting+started/Mobile+development)).

## Install

**Now (beta), with BRAT.** Install the community plugin "BRAT", then *BRAT → Add beta plugin* with this plugin's GitHub repository. BRAT installs from the latest GitHub release (`main.js`, `manifest.json`, `styles.css`).

**Later**: *Settings → Community plugins → Browse → "Answers for G2"*, once it is in the community directory.

**By hand / for development**, from this repository:

```bash
npm run plugin:build                              # obsidian-plugin/dist/{main.js,manifest.json,styles.css}
G2_MAILBOX_URL=https://relay.example npm run plugin:build   # with a built-in relay address
npm run plugin:install -- "/path/to/your vault"   # copies dist/ to <vault>/.obsidian/plugins/answers-g2/
```

`plugin:install` refuses a folder with no `.obsidian` folder, and keeps the plugin's `data.json` (your pairing code). Then turn on **Answers for G2** under *Settings → Community plugins* (reload Obsidian if it was on).

## Pairing

1. In Obsidian, open *Settings → Answers for G2*. The plugin made a **pairing code** when it first loaded: `XXXXX-XXXXX-XXXXX-XXXXX`.
2. Select **Copy**, or read it out, and type it in Answers on your phone, where it asks for the Obsidian pairing code.
3. Answers shows the vault name when it finds your notes.

**New code** makes a new code and empties the old mailbox. Then pair Answers again. Do this if the code got out, or to move to another vault.

## Settings

- **Pairing code**, **Copy**, **New code**.
- **Share the whole vault**, or **shared folders** (default: those of `People`, `Projects`, `Daily` and `Meetings` that exist, else the whole vault). Add a folder from the list, remove one with ×.
- **Meetings folder** (default `Meetings`): where Answers saves meetings. If no shared folder holds it, it is shared too, so the glasses can read past meetings.
- **Status**: notes shared, size, last upload, last meeting saved, and the last problem in plain words. **Sync now**.
- **Advanced → Relay address**.

Commands: *Answers for G2: Sync now* (also on the ribbon). On desktop, the status bar shows `G2 ✓ 2 min ago` (the check is an Obsidian icon) or `G2 !` when something is wrong; click it to sync.

## Publishing to the community plugin directory

Sources: [Submit your plugin](https://docs.obsidian.md/Plugins/Releasing/Submit+your+plugin), [Manifest](https://docs.obsidian.md/Reference/Manifest), [Versions](https://docs.obsidian.md/Reference/Versions), [Plugin guidelines](https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines), [Release with GitHub Actions](https://docs.obsidian.md/Plugins/Releasing/Release+your+plugin+with+GitHub+Actions), [obsidian-releases](https://github.com/obsidianmd/obsidian-releases). Checked 2026-12-04. The "Developer policies" and "Submission requirements" pages that the guidelines link to did not load then: read them before you submit.

1. **Own repository.** The directory reads `manifest.json` and `README.md` from the root of the default branch. Publish this folder as its own repository (with `src/core/mailbox.ts` and the two `server/vaultparse.ts` helpers vendored or bundled from a pinned copy) with `README.md`, `LICENSE` and `manifest.json` at the root.
2. **Manifest** (`manifest.json`): `id` `answers-g2` (lowercase and hyphens, no "obsidian", does not end in "plugin", unique), `name` "Answers for G2" (no "Obsidian", no "Plugin", Basic Latin), `version` in `x.y.z`, `minAppVersion` `1.5.7`, `description`, `author`, `isDesktopOnly` `false` (no Node or Electron API). Optional: `authorUrl`, `fundingUrl`.
3. **`versions.json`** at the root: plugin version → `minAppVersion`. Update it when `minAppVersion` changes.
4. **Release**: a GitHub release whose tag is exactly the manifest `version` (`0.1.0`, no `v`), with `main.js`, `manifest.json` and `styles.css` attached as files. The Actions workflow in the docs builds them and makes a draft release on a tag push.
5. **Guidelines** this plugin follows: no default hotkeys; command names without the plugin name; settings headings with `setHeading()`, sentence case, no "settings" in headings; no `innerHTML`; `this.app`, not the global `app`; `registerEvent` / `registerInterval` / `registerDomEvent` for clean-up; the Vault API, not the Adapter; `normalizePath` for paths; `requestUrl` for HTTP; CSS classes with Obsidian variables, no inline styles; little console logging (warnings only).
6. **Disclose network use** in the README (done above): the relay, what is sent, that it is encrypted, and that there is no account or telemetry. Say who runs the relay and link its privacy policy (`docs/PRIVACY.md`).
7. **Submit** at community.obsidian.md (sign in, link GitHub, add the plugin). Review is automatic; fix problems with a new release and a higher version.

## Code

| File | What it does |
|---|---|
| `src/main.ts` | The plugin: settings, ribbon, command, status bar, timers and vault events |
| `src/sync.ts` | The sync engine: upload, inbox, new code, status, `requestUrl` adapter, timings |
| `src/vaultindex.ts` | Which files are shared, the index, the hash that skips an unchanged upload |
| `src/inbox.ts` | Writing meeting notes into the vault without replacing anything |
| `src/paths.ts` | Path rules: shared folders, refused paths, the UTF-8 head cut |
| `src/settings.ts` | The settings tab |
| `build.mjs`, `install.mjs` | Build to `dist/`; copy into a vault |

Tests: `test/obsidian-plugin.test.ts` (with a fake `obsidian` module, `test/obsidian-fake.ts`) and `test/obsidian-plugin-e2e.test.ts` (against the relay in `mailbox/`).
