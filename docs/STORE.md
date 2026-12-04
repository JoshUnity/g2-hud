# Publish to the Even Hub store

Run `npm run pack:store` to make one store package per app. Upload each package in the Even Hub developer portal.

## What the store build is

The store build has no server. Each app calls the services it needs, and the user types the keys on the phone.

| | Sideload (`npm run pack`) | Store (`npm run pack:store`) |
| --- | --- | --- |
| Server | Your computer runs the HUD server | None |
| Network whitelist | One entry: `HUD_ORIGIN` | The https origins of the services, from `STORE_APPS` in `scripts/pack.mjs` |
| Keys | In `.env` on your computer | Typed by the user on the phone, stored in the app |
| Package id | `dev.local.g2hud.<app>` | `<STORE_ID_PREFIX>.<app>` |
| Build folder | `dist/<app>` | `dist/store/<app>` |
| Output | `<app>.ehpk` in the repo root | `dist/store/<app>.ehpk` |
| Permission texts | From `apps/<app>/app.json` | From `STORE_APPS` in `scripts/pack.mjs` |
| Checks before packing | None | Manifest rules, secret scan, size, entrypoint |

## What you need

1. An Even Hub developer account at hub.evenrealities.com.
2. A reverse-domain id prefix on a domain you own, for example `com.example.g2hud`.
3. A privacy policy page on the web. Start from [PRIVACY.md](PRIVACY.md).

## Steps

1. Choose the id prefix. Each segment starts with a lowercase letter and holds only lowercase letters and digits. The id is permanent once published.
2. Add `STORE_ID_PREFIX=com.example.g2hud` to `.env`.
3. Add `MAILBOX_ORIGIN=https://<your-relay>` to `.env`. It is the notes mailbox that Answers uses for Obsidian. It must be https, with no path.
4. Run `npm run pack:store`.
5. If a check fails, read the message. It names the app and the rule.
6. Open the developer portal and create one app per `.ehpk` in `dist/store/`.
7. Upload each `.ehpk`. Add the icon, the screenshots and the link to your privacy policy.
8. Send beta invites. Test each app on real glasses with at least one tester.
9. Submit each app for review.
10. To release an update, raise `version` in `apps/<app>/app.json`, pack again and upload. The portal refuses a version it already has.

## Review checklist

| Rule | How this repo meets it | How to check |
| --- | --- | --- |
| Whitelist: one full https origin per entry, no wildcard | `STORE_APPS` holds origins only. `checkStoreManifest` rejects anything else. | `npx vitest run test/pack.test.ts` |
| `package_id` is reverse-domain, lowercase letters and digits | `checkStorePrefix` checks the prefix. The app name is added after it. | `npm run pack:store` |
| `name` has 20 characters or fewer and no "Even" | `checkStoreManifest` checks it. | `npm run pack:store` |
| `version` is `x.y.z`, `edition` is `202601` | `checkStoreManifest` checks both. | `npm run pack:store` |
| `min_sdk_version` is 0.0.14 or higher | Checked by `checkStoreManifest`. The tracked manifests use 0.0.16. | `npm run pack:store` |
| `entrypoint` exists in the build folder | `checkBundle` checks for it. | `npm run pack:store` |
| Only allowed permissions, each with a `desc` of 1 to 300 characters | `STORE_APPS` holds the texts. `checkStoreManifest` checks the length and the name. | `npm run pack:store` |
| Every declared permission is used by the code | Each app declares only what it uses. | Search `src/` for the permission's API before each release. |
| The privacy policy covers every permission | [PRIVACY.md](PRIVACY.md) lists each permission per app. | Compare the policy with the manifests in `dist/manifests/store/`. |
| No secrets or API keys in the package | `checkBundle` fails if a file holds the value of a `*_KEY`, `*_TOKEN`, `*_SECRET` or `HUD_TOKEN` variable. | `npm run pack:store`. Also search `dist/store` for `sk-`. |
| Package size about 10 MB or less | `checkBundle` fails above 10 MB. | `ls -l dist/store/*.ehpk` |
| Icons are monochrome or greyscale | Made with `npm run icons`. | Open each icon and confirm it has no colour. |
| Screenshots match what the app renders | Make them with `npm run shots`. | Compare each one with the simulator. |
| A double tap on the root page opens the system exit dialog | The apps call `shutDownPageContainer(1)`. | Double tap on the glasses. |
| First run shows a message, never a black screen | Each app shows what to do when no key is set. | Install fresh, open the app, do not set keys. |

## What only real hardware can show

The simulator cannot test these. Check them on glasses before you submit.

- Phone locked: the app keeps working, or stops with a clear message.
- Android: the WebView may suspend when the screen is off. Check that the app recovers.
- Microphone: the audio level, the start and stop of recording, and the speech result.
- Brightness: text stays readable in daylight and in the dark.
- Position: the phone gives a position indoors and outdoors, and the app handles a refusal.
- First run on a clean install, with no keys set.
