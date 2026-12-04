# Gaps: where the rules were open or the apps disagree

This is the gap analysis behind the Phosphor docs. Each row says what was open or inconsistent, what the code does, and the decision. "Decided" means the rule is now in the other docs. "Open: needs the owner" means a person must choose; the row gives a recommended answer.

No decision here changes code. Where a decision differs from an app, the app keeps working as it is until someone migrates it.

## Summary

| Id | Gap | Result |
|---|---|---|
| G1 | Dead layout constants in `src/core/hud.ts` | Decided |
| G2 | DESIGN.md light values differ from the code | Decided: the code wins |
| G3 | Around opening is 2400 ms; the board engine uses 2600 ms | Open |
| G4 | Three page indicators | Open |
| G5 | Frame rates above the motion budget | Open |
| G6 | Status words for set-up and error differ | Decided for new apps |
| G7 | No offline state | Decided for new apps |
| G8 | Notice lengths vary from 3 to 120 s | Decided |
| G9 | Glyphs in use that were never measured | Open |
| G10 | Number and unit formats | Decided |
| G11 | Sight's hint row differs | Open |
| G12 | Sight's container layout differs | Decided |
| G13 | Sight is outside the board, the store and some tests | Open |
| G14 | DESIGN.md is out of date in several places | Decided: the docs follow the code |
| G15 | `IconMark` class is unused | Decided |
| G16 | Hold means talk in two apps and save in one | Decided |
| G17 | Separator differs on lens and phone | Decided |
| G18 | No brightness accessibility rule | Open |
| G19 | No path for a new app onto the frozen board | Open |
| G20 | Severity and motion map differently in Around and Sky | Decided |
| G21 | Empty and quiet copy had no pattern | Decided |
| G22 | Hints: persistent in five apps, timed in Sight | Covered by G11 |
| G23 | The kit and `new-app` do not exist yet | Open (in progress) |

## Details

### G1. Dead layout constants

`src/core/hud.ts` exports `ICON_BOX`, `CLOCK`, `STATUS`, `PROMPT` (y 30) and `BODY` (y 66). No app imports them. Every app uses the board's places: prompt y 36, body y 72 (`src/answers/pages.ts`, `src/code/layout.ts`, `src/hackos/view.ts`).

**Decided.** The slots in foundations.md are the board's places. The kit's `SLOTS` token replaces the old constants. Recommend that the kit owner deletes them from `src/core/hud.ts` once nothing imports them.

### G2. Light values in DESIGN.md

| Value | DESIGN.md | Code |
|---|---|---|
| Intro "settled" | 184 | 187 (`lv(0.72)`, `src/core/splash.ts:42`) |
| Graph links near, mid, far | 115, 77, 56 | 119, 85, 51 (`src/core/three.ts:123`) |
| Graph nodes near, mid, far | 204, 140, 115 | 204, 136, 119 |
| Micro labels | "about 128" | 136 (`lv(0.5)`) |

**Decided.** The code wins, because the board tests pass with it. foundations.md lists the code values. Recommend one line fix in DESIGN.md by its owner.

### G3. Around opening length

`LOAD_MS` is 2400 (`src/around/main.ts:61`). The board engine's `OPEN.around` is 2600 (`test/board/hud.cjs:42`, `BOARD_OPEN` in `test/board/reference.ts`). The board test compares by progress, so it passes either way.

**Open: needs the owner.** Recommended: keep 2400 and note that the board's 2600 is only the length of its loop.

### G4. Three page indicators

| App | Indicator |
|---|---|
| Answers | Page squares in the header (`drawPages`, `src/answers/lens.ts:169`) |
| Code, HackOS | Status tail `  ·  2/3` (`src/code/view.ts:171`, `src/hackos/view.ts:140`) |
| Around | Micro "1/2" right-aligned at (570, 229) (`src/around/render.ts:391`) |

DESIGN.md still says Answers uses the status tail.

**Open: needs the owner.** Recommended: page squares in the header right slot for every app with 6 pages or fewer, and the status tail only past 6 pages. Squares cost no status width and come from the board's own `pages` helper. Code puts its tab squares in the same slot, so Code keeps the status tail. patterns.md uses this recommendation for new apps.

### G5. Frame rates above the motion budget

DESIGN.md: a scene over two or more containers runs at 1 to 2 frames a second.

| Where | DESIGN.md | Code |
|---|---|---|
| Around critical ring | 1 fps, "every 4 s" | Lens at 4 fps (`src/around/main.ts:223`); the ring repeats every 2 s (`pulseRadius`: 44 m at 22 m/s) |
| Sky sweep | 1 fps | 4 fps (`SWEEP_FPS`, `src/sky/main.ts:67`), over the two left tiles |
| Answers opening | 5 fps | 2 fps (`lensFps`) |
| Code opening | 5 fps | 4 fps |
| HackOS opening | 5 fps | 4 fps |
| Icon forms | 4 to 8 fps | The icon is in the lens raster, so it moves at the lens rate (Answers 4, Code 4) |

**Open: needs the owner.** Recommended: a moving element over 2 or more tiles runs at 2 fps; a moving element in one tile may run at 4. Measure on glasses first (DESIGN.md lists frame rates as unchecked). foundations.md lists the real rates; patterns.md caps a critical ring at 2 fps for new apps.

### G6. Status words for set-up and error

| App | Set-up | Error |
|---|---|---|
| Answers | (none; errors say "Check setup") | "Check setup" |
| Code | "Code  ·  Setup" | "Check" |
| HackOS | "HackOS  ·  setup" (lower case) | "Check" |
| Around, Sky | Status stays the app name; the reason goes in the row or list | same |

**Decided for new apps:** `<App>  ·  Setup` and `Check` (patterns.md, "The state set"). Recommend that HackOS changes "setup" to "Setup" and Answers changes "Check setup" to "Check".

### G7. No offline state

No app has an offline state. The sideload build shows "HUD server is not reachable." (`feedNotice`) or "The data feed is not reachable." The store build shows a service error from `src/store/errors.ts`.

**Decided for new apps:** status `Check`, body "No connection. Check the phone's network.", moving layers stop. This copy is new; no app shows it yet.

### G8. How long notices stay

Answers toasts last 3000 ("Found"), 4000 ("Saved"), 5000 (default), 6000 (lookup failed), 8000 (microphone off), 15000 ("Saving to Obsidian…") and 120000 ("Looking up"). Code and HackOS notes stay until the next action.

**Decided:** four kinds (confirm 3 to 4 s, info 5 s, problem 6 to 8 s, in progress until the result with a cap) and one rule: a blocking problem never lives only in a toast. See patterns.md, "Notices and alerts", and "Notices and cues" in foundations.md. Recommended: add a `NOTICE_MS` token to the kit with these four values.

### G9. Glyphs never measured

The Code demo stats use `−` (U+2212) in glasses text: "+42 −7  ·  31s" (`src/code/demo.ts:86`). `°` is drawn only in the micro font. Neither is on the measured list in DESIGN.md.

**Open: needs the owner.** Recommended: measure `−` and `°` in the simulator and on glasses. Until then, new apps use `-` in glasses text.

### G10. Number and unit formats

The apps agree on most formats but differ in small ways:

- Raster distance: Around "1.2KM" (no space); the Sky opening label "12 KM" (space).
- Durations in glasses text: "31s" (Code), "4s" (HackOS status), "2.1 s" (HackOS demo stats).
- Thousands: "1,800" in the Sky panel; "FL310" and "4.5K" in labels.

**Decided:** patterns.md, "Numbers, units and time". Units follow the number with no space in the raster; panels put the unit in the label; unknown is `-`. The Sky opening label and the HackOS stats string are the two exceptions to migrate.

### G11. Sight's hint row

Sight's hint sits at y 261 (288 - 27), at light 2, and leaves after 6 s (`src/sight/main.ts:29`, `:78`). The other apps put the hint at y 255, light 1, and keep it at rest.

**Open: needs the owner.** Recommended: y 255 and light 1 for every app, so the frame is the same. Keep the 6 s timeout as an allowed option for an app whose picture is the clear lens.

### G12. Sight's container layout

Sight uses two 288 x 32 header images and one 144 x 144 reticle, not the four lens tiles (`HEADER_TILES`, `RETICLE_BOX`, `src/sight/render.ts`). This sends one small image per change, not up to four tiles.

**Decided:** a new app uses `LENS_TILES` by default. A brief may choose a smaller layout when the picture is small and changes often; it must say why. foundations.md states this.

### G13. Sight outside the shared checks

Sight has no board artboard and no `test/board-sight.test.ts`. It is not in `APPS` in `scripts/pack.mjs` (so not in `pack:store`), not in `NAMES` in `scripts/frames.ts`, and not in the scene list of `test/overlap.test.ts`. It does have `test/sight.test.ts` and `npm run pack:sight`.

**Open: needs the owner.** Recommended: add Sight to the board, then to the board test, `frames`, and the overlap test. Decide whether it goes to the store.

### G14. DESIGN.md out of date

| DESIGN.md says | Code does |
|---|---|
| Answer status "Answer" with "  ·  2/3" | Page squares in the header (`src/answers/lens.ts:169`) |
| The voice ribbon spans y 206 to 246 | Baseline at y 176, up to 5 rows of 4 px each side (`src/answers/lens.ts:108`) |
| Around critical ring "every 4 s", 1 fps | Every 2 s, lens at 4 fps (see G5) |
| Sky sweep at 1 fps | 4 fps (see G5) |
| Openings at 5 fps | 2 to 4 fps (see G5) |

**Decided:** the Phosphor docs follow the code. Recommend that the owner of DESIGN.md updates these rows or points to `docs/phosphor/`.

### G15. The `IconMark` class

`IconMark` in `src/core/icon.ts:54` is an image producer for a separate 24 x 24 icon container. No app uses it: every app draws the icon in the lens raster with `drawHeader` and its own frame function (`src/answers/header.ts`, `src/code/glyph.ts`, `src/hackos/render.ts`).

**Decided:** the frame's `IconMark` is the grid, `ORDER` and a frame function `(state, t, level) => grid`, drawn through `Header`. vocabulary.md, Part A, lists the state forms.

### G16. What a hold means

Code and HackOS: hold to talk. Answers: hold to save the meeting (Answers is always listening, so it needs no push to talk).

**Decided:** a hold is the app's one voice action. If the app has push to talk, a hold talks. If the app always listens, a hold may close the session (save). patterns.md, "Input and gestures".

### G17. The separator

Lens text joins parts with `  ·  ` (two spaces each side). The phone status joins with ` · ` (one space each side, `src/store/status.ts`).

**Decided:** both are right for their medium: the glasses font needs the wider gap. patterns.md, "Copy", states both.

### G18. Brightness accessibility

Text light is fixed at four levels. Only Sight lets the user pick a light level (High 255, Mid 187, Low 119). The display curve is unverified on glasses (`DISPLAY_CURVE = "simulator"`). Hints are at light 1, the dimmest.

**Open: needs the owner.** Recommended:

1. Nothing a user needs to act on is at light 1 or below raster value 136.
2. Check every new screen on glasses in daylight and in the dark (process.md, step G).
3. Decide after a test on glasses whether to set `DISPLAY_CURVE = "linear"`.

### G19. A new app on a frozen board

`test/board/hud.cjs` is a verbatim copy of the approved board and must never be edited. A new app needs new artboards, but the docs had no path for them.

**Open: needs the owner.** Recommended process (written into process.md, step D): design the new app on the design board; when the owner approves it, copy the board's engine again, verbatim, over `test/board/hud.cjs` in its own commit; then add `test/board-<app>.test.ts`. Until then, the app's demo scenes and pixel tests against its own approved PNGs stand in.

### G20. Severity and motion

Around: a critical incident has a moving ground ring. Sky: an emergency has a still ring, a `■` prefix in the list, the label "EMERGENCY", and the opening is skipped.

**Decided:** both follow one rule: a critical item gets `■`, light 255, the first row and one ring; the ring may grow only when the item has a place on the ground. patterns.md, "Severity".

### G21. Empty copy

Around: "All quiet nearby." Sky: "Nothing in range." Code: the map at rest with the hint. Answers: the ribbon and the hint.

**Decided:** one plain sentence that says all is well, in the slot the content would use. patterns.md, "The state set".

### G23. The kit and the scaffolder

`src/phosphor` and `npm run new-app` are being built at the same time as these docs. The docs name the exports (`Header`, `HintRow`, `Intro`, `IconMark`, `createLensApp`, `SLOTS`, `LIGHT`, `RASTER`, `DEPTH`, `STIPPLE`, `FPS`, `OPENING_MS`, `SEP`, `SEVERITY_GLYPHS`). On 4 December the kit's `src/phosphor/tokens.ts` already had these names; the docs were aligned to it. Still missing in the kit: a notice-length token (G8).

**Open (in progress).** When the kit lands, check that each name in foundations.md and vocabulary.md exists, and fix whichever side is wrong.
