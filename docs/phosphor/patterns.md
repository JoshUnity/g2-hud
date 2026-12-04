# Patterns: how screens are built and how they behave

A Phosphor screen has one hero, one status and at most one action. It has one page for the whole life of the app, and a state changes only the text and the raster. This page gives the rules for states, notices, input, lists, numbers and copy, on the lens and on the phone.

Where the apps disagree today, this page states the rule for new apps and points to [gaps.md](gaps.md).

## The anatomy of a screen

| Layer | What | Rule |
|---|---|---|
| Frame | Header row, hint row, text slots | Shared; see [vocabulary.md](vocabulary.md), Part A |
| Hero | One picture or one dot-matrix value | Invented for this app; one per screen |
| Status | One word or phrase in the header | Always present, light 3 |
| Action | One thing a tap acts on | At most one; only it is outlined |
| Support | Micro labels, stats, rows, a footer at y 276 | Quieter than the hero (136 to 153, light 2 to 3) |

Check a screen with the glance test: cover it after one second. If you cannot say the state and the one thing it showed, cut until you can.

### One page

| Rule | Why |
|---|---|
| Build the page once, after the intro. Every container exists in every state; one with nothing to show holds `""` | A page rebuild flickers |
| Four lens tiles, ids 1 to 4, `zOrderIndex` 1 to 4; text containers from id 5, `zOrderIndex` 10 and up | Text must sit in front of pictures |
| At most 8 text containers. Names unique, 16 characters or fewer | Host limits (`test/pagelimits.test.ts`) |
| The body (or the one input container) takes the input | One event capture per page |
| No raster pixel is lit under a line of glasses text | `test/overlap.test.ts` fails otherwise |

## The state set

Every app designs all of these states, on the board and in its demo scenes. A state the app cannot reach is written in the brief as "not reachable" with the reason.

| State | Status | Lens copy pattern | Icon | Picture |
|---|---|---|---|---|
| Needs set-up (first run) | `<App>  ·  Setup` | Body: "Open <App> on your phone to finish set-up." (store, `setupMessage`, `src/store/settings.ts:199`). Sideload: what is missing and where to add it | Off (dim) | Header only |
| Connecting | `Connecting` | Nothing, or "Connecting…" in the first row of a list | Off (dim) | Header only, or the picture at rest |
| Opening | The live status | The live text | Live form | The `Opening`, once |
| Live | A state word, or a place | The app's content | Live forms | The hero |
| Quiet (empty) | The live status | One plain sentence that says all is well: "All quiet nearby.", "Nothing in range." | Rest | The picture at rest; moving layers stop |
| Stale | The live status | "No new data for N min." after 45 s (`feedNotice`, `src/around/render.ts:574`) | Rest | Moving layers stop; the last picture stays |
| Error | `Check` | Body at light 3: what failed, then what to do. "Claude key was refused. Check it on your phone." | Off, with a break (Answers) | Picture at rest or none |
| Offline | `Check` | "No connection. Check the phone's network." (recommended, see gaps G7) | Off | Moving layers stop |

Extra states an app may need:

| State | Copy in use |
|---|---|
| No position | "No position yet." (Sky list); raster caption "WAITING FOR A POSITION" (Around, 136) or "NO POSITION" (Sky, 153) |
| Waiting for data | "Looking for aircraft…" for up to 20 s after connect (`LOOKING_MS`) |
| Paused | Status "Paused"; body "Not listening." then "Tap to listen again." at light 2 |
| Cold start | Status "Waking the GPU"; one sentence on how long it takes |

The status words today differ per app ("Check setup" in Answers, "HackOS  ·  setup" in HackOS). New apps use the table above. See gaps G6.

## Notices and alerts

A notice is a message from the app itself. It goes in the slot that matches its weight and its life.

| Kind | Slot | Life | Example |
|---|---|---|---|
| Confirm | Status (toast) | 3 to 4 s | "Saved  ·  Pricing call", "Found  ·  Sarah Chen" |
| Info | Status (toast) | 5 s | A server status line |
| Problem the user can fix later | Status (toast) | 6 to 8 s | "Lookup failed  ·  Sarah", microphone off |
| Work in progress | Status | Until the result, with a cap | "Saving to Obsidian…" (cap 15 s), "Looking up  ·  <name>" (cap 120 s) |
| Problem that blocks the app | Body or first row, light 3 | Until it is solved | Set-up, error, stale, offline |
| Note on top of old content | Prompt slot, light 3 | Until the next action | "Recording stopped. Nothing was sent. Hold and speak again." |
| Hint | Hint row, light 1 | At rest | Gestures |

Rules:

1. If a notice blocks the app, put it in the body or the first row. Never in a toast alone.
2. If a toast ends, the status goes back to the state word. Use the lengths in foundations.md, "Notices and cues": confirm 3 to 4 s, info 5 s, problem 6 to 8 s.
3. If a notice is up, stop the moving layers. A notice never animates.
4. Say what happened, then what to do. Never show a key, a token or a stack trace.

### Severity and how urgent things break quiet

Phosphor is quiet by default. Only severity 3 may break it.

| Severity | Glyph | Light | List | Motion |
|---|---|---|---|---|
| 3 critical | `■` | 255 | Always listed, first | One moving element (Around: the ground ring, 30 to 74 m). Ends or skips the opening (Sky skips it on an emergency) |
| 2 warning | `●` | 204 to 255 | Listed after 3 | None |
| 1 notice | `○` | 204 | On the picture only | None |
| 0 information | `·` | 204 | On the picture only | None |

Rules:

1. If an item is critical, give it the `■` glyph, light 255, the first row and one ring. Sky uses a still ring and the label "EMERGENCY"; Around uses a moving ground ring.
2. If the critical item has a place on the ground, its ring may grow. Elsewhere the ring stays still.
3. Keep the moving ring at or under 2 frames a second over several tiles. Around runs it at 4 today (gaps G5).
4. Never pulse a whole screen, the status or the text. The icon does not change for severity.
5. A critical item ends an opening at once ("state wins").

## Input and gestures

The G2 sends tap, double tap, hold (press and release), swipe up and swipe down. The host owns the system menu and the exit dialog.

| Gesture | Event | Meaning in Phosphor |
|---|---|---|
| Tap | `CLICK_EVENT` (arrives with no `eventType`) | The app's main toggle or confirm: pause, allow, next light, back to the first item |
| Double tap | `DOUBLE_CLICK_EVENT` | Undo, clear, stop, deny, new; at rest with nothing to undo, the exit dialog |
| Hold | `LONG_PRESS_EVENT`, then `LONG_PRESS_RELEASE_EVENT` | A voice action: talk while held (Code, HackOS), or save (Answers) |
| Swipe down / up | `SCROLL_BOTTOM_EVENT` / `SCROLL_TOP_EVENT` | Next / previous page or item |

Read the type with `eventTypeOf` (`src/core/events.ts:10`); never test `eventType === 0` yourself.

| App | Tap | Double tap | Hold | Swipe |
|---|---|---|---|---|
| Answers | Pause or listen | Clear the answer; exit when nothing to clear | Save the meeting | Pages of the answer |
| Code | Allow (last page only) | Deny, stop, or new session; exit when fresh at rest | Talk | Pages of the call or result |
| HackOS | Nothing | Stop or new chat; exit when empty at rest | Talk | Pages of the answer |
| Around | Back to page 1 | Exit | Nothing | Pages of incidents |
| Sky | Back to the nearest | Exit | Nothing | Next aircraft out / in |
| Sight | Next light level | Exit | Nothing | Next / previous reticle |

### The exit rule (store review)

If a double tap on the root page has nothing to undo, it opens the system exit dialog: `bridge.shutDownPageContainer(1)`. Mode 0 is not accepted. Every Phosphor app has one page, so the root page is always on show.

1. If the app is at rest with nothing on show, a double tap exits (`atRestAndEmpty`, `src/hackos/view.ts:95`; `doubleTapExits`, `src/code/view.ts:323`; `somethingToClear`, `src/answers/main.ts`).
2. If something can be cleared, stopped or denied, the double tap does that first. The next double tap exits.
3. If an app has no undo at all, a double tap always exits (Around, Sky, Sight).

### Holds

| Rule | Value |
|---|---|
| A hold ends by itself after 60 s and sends nothing | `MAX_HOLD_MS`. Lens: "Recording stopped after 60 seconds. Nothing was sent. Hold and speak again." |
| The server has its own, longer limit | 90 s (`MAX_RECORDING_MS`) |
| A hold ends without sending if the system menu opens or closes, the app exits, the socket drops or the page is hidden | `dropHold(HOLD_DROPPED_NOTE)` |
| A second press during an open hold starts the recording over | Only the new words go out |
| A hold during transcribing is refused | One instruction in flight |
| On release with nothing to send, send `discard: true` | The server drops the audio |

### The "tap, then hold" hazard

The firmware may send a tap just before the hold that opens the system menu, or before a double tap. So a tap must never do something that cannot be undone at once.

1. If a tap allows or sends something, wait 400 ms (`ALLOW_DELAY_MS`) before you act.
2. If a double tap, a hold or a `FOREGROUND_*` event comes in that time, cancel the tap.
3. If an approval page has not been on the lens for 700 ms (`MIN_SEEN_MS`), a tap does nothing.
4. A deny is never delayed.
5. A double tap starts "new" only 1.5 s after a run ended (`NEW_SESSION_GRACE_MS`).

### Exit and suspend

1. Call `onExit(bridge, shutdown)` right after the bridge exists (`src/core/events.ts:22`).
2. On `SYSTEM_EXIT_EVENT` or `ABNORMAL_EXIT_EVENT`, stop every loop and close the socket without reconnect.
3. On `FOREGROUND_ENTER_EVENT` or `FOREGROUND_EXIT_EVENT`, drop a hold and cancel a pending tap. Re-arm the microphone or location on return.

## Lists and paging

| Rule | Value |
|---|---|
| Rows on a screen | 2 to 3 |
| Order | Rank first (severity, nearest), then the rest |
| Swipe | Down: next page or the next item out. Up: previous or the next item in. The ends stay put |
| Tap | Back to the first page or the first item |
| Streaming text | Follow the newest page until the user swipes up (Answers `follow`) |
| Page size | `paginatePx(text, lines, width)`; pages also stay under 960 bytes |
| Page indicator | Page squares in the header right slot (`drawPages`: 6 x 6, pitch 10, y 10; current 255, others outlined 136; at most 6). See gaps G4 |
| Selection | The list follows the selection; no extra paging (Sky) |

## Numbers, units and time on the lens

| Kind | Format | Where | Source |
|---|---|---|---|
| Clock | `HH:MM`, 24 hour | Header | `clockText` |
| Elapsed, countdown | `m:ss`; minutes run past 59 | Code timer, approval bar | `clockMs`, `src/code/lens.ts:273` |
| Short duration in text | `4s`, `31s` (no space) | Status: "Thinking  ·  4s" | `src/hackos/view.ts:134` |
| Distance on the ground | `340M` under 1 km (rounded to 10 m), `1.2KM` from 1 km | Around rows | `distanceText`, `src/around/render.ts:280` |
| Distance in a panel | `0.8` with the unit in the label (`DIST KM`) | Sky | `src/sky/render.ts:326` |
| Altitude | `FL310` from 10,000 ft, `4.5K` below | Labels | `altitudeLabel`, `src/sky/render.ts:136` |
| Altitude in a panel | `1,800` (en-US thousands) with the unit in the label (`ALT FT`) | Sky | `thousands` |
| Speed | `150` with `SPD KT` | Sky | |
| Bearing | `NW 300°`, degrees padded to 3 | Sky | `degrees`, `compass` |
| Counts | `3 STEPS`, `1 STEP`, `3+ STEPS` (at least); plural always right | Micro text | `src/code/lens.ts:313` |
| Dates | `12 Nov` in glasses text; `12 NOV` in micro caps | Answers card | |
| Unknown value | `-` | Panels | Sky |

Rules:

1. In the raster, write the unit in micro caps right after the number, with no space: `340M`, `1.2KM`, `4.5K`.
2. In a panel, put the unit in the label and the bare number in the value: `ALT FT` over `1,800`.
3. Round to what a glance needs: 10 m, 0.1 km, 100 ft for flight levels, whole knots.
4. Never show `NaN`, `null` or an empty value. Show `-`.

## Copy

### On the lens

| Rule | Example |
|---|---|
| Mixed case. Capitals only in micro caps in the raster | "Listening", not "LISTENING" |
| The status is a state word or a place | "Working", "Allow?", "Harbour Quarter" |
| Join parts with two spaces, `·`, two spaces | "Code  ·  g2-hud", "Looking up  ·  Sarah Chen" |
| Cut whole parts from the end, not words in the middle | `fitParts`, `src/answers/view.ts:99` |
| Short, active, plain. One idea a sentence | "The GPU was asleep. The first answer takes about a minute." |
| Ongoing work ends with "…" (one glyph) | "Connecting…", "Speak…", "Saving to Obsidian…" |
| Say what to do next | "Hold and speak again." |
| The user's words in curly quotes | `“Add a dark mode toggle”` |
| No "Even" in an app name or in chrome | Store rule: the name has 20 characters or fewer and no "Even" |
| No exclamation marks, no emoji | |

### On the phone

| Rule | Example |
|---|---|
| Sentence case | "Needs set-up: flight data key" |
| Join parts with one space, `·`, one space | "Connected · 12 aircraft" |
| A status card: one word of state, one sentence | "Connected" over "12 aircraft" |
| Buttons are verbs | "Set up", "Test", "Save", "Remove <thing>", "Try again", "Done" |
| A toast for a change, with Undo when it can be reversed | "Saved." with "Undo"; "Restored." |
| Keys are never shown in full | `maskKey`: "•••• 1a2b" |
| Errors name the service and the fix | "GitHub refused the token. Check it on your phone." |

## Demo scenes and URL parameters

Every app takes the same parameters in its page URL. A demo needs no server and no pairing key.

| Parameter | Effect |
|---|---|
| `demo=<scene>` | Shows a fixed scene |
| `intro=0` | Skips the intro |
| `intro=<ms>` | Freezes the intro at that time |
| `load=<0..1>` | Freezes the opening at that progress, and sends one frame |
| `load=off` | Skips the opening |

**Demos supply input only.** A demo gives the app the same data the server or the store engine would give. It never draws and never chooses a state. The screen comes from the one live code path, so a demo cannot show what the live path cannot.

1. Write one demo scene for each state in the state set, with the state's name (`idle`, `error`, `setup`, `quiet`, `stale`, `nolink`).
2. Name store screenshot scenes `store-<name>`. Record their data from the real store engine run against fakes.
3. Write one live-path test: the real `main.ts`, no demo, fed real protocol messages (for example `test/around-live.test.ts`).
4. Add the scenes to `test/overlap.test.ts`.

## The phone set-up screen

The store build has no server. The user types keys on the phone, and they stay on the phone. The set-up screen looks like a settings screen of the Even app (tokens: foundations.md, "Phone-side tokens"). Code: `mountSetup`, `src/store/setup/mount.ts`.

| Part | What |
|---|---|
| Bar | The app name, centred, 60 px |
| Lens card | Black card: the app's mark (48 x 48) and one line on what it shows on the glasses |
| Status card | One word of state (Starting, Needs set-up, Connected, a problem) with a square dot, and one sentence. "Try again" on a problem |
| Groups | A small title, then a white card of rows, one row per connection. A row shows the title, a sub-line, and its value ("•••• 1a2b", "Not set") |
| Sheet | One per connection: the fields, a guide card ("where to get the key" with a link), then Test, Save and Remove |
| Next step | While something is missing, one black "Set up" button at the bottom opens the next sheet |
| Toasts | Yellow, at the bottom (at the top over a sheet), with Undo when the change can be reversed |

Behaviour:

1. Show a loading state only for work over 120 ms. Mask the real layout with a skeleton.
2. Test calls the service with the typed key and shows one plain line: testing (yellow), ok (green dot), failed (red dot).
3. Save writes to the storage the engine reads, then restarts the engine.
4. Remove asks nothing; it shows a toast with Undo.
5. Every control has rest, hover, pressed (`scale(0.97)`), focus-visible (2 px ring) and disabled states. Touch targets are 48 px.
6. With reduced motion, nothing animates.
