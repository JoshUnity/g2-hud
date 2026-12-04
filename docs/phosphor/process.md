# Process: from an idea to the store

Every new app goes through the same ten steps, in this order. The steps give each idea the same creative direction: a light-only picture that answers one question in one second, inside the shared frame.

| Step | Output | Gate |
|---|---|---|
| A. Brief | `src/<app>/BRIEF.md` from [templates/brief.md](templates/brief.md) | The fit questions all say yes |
| B. Creative method | Three directions, one chosen hero | The rubric, questions 1 to 4 |
| C. Hero and opening | One hero, one opening, written in the brief | Both come from the data |
| D. Icon | `ICON` and `ORDER` in `src/<app>/icon.ts` | `npm run icons` passes |
| E. Board | Approved artboards for every state | The owner approves |
| F. States | One demo scene per state | patterns.md, "The state set" |
| G. Build | The app on the kit | Pixel, text, live-path and overlap tests pass |
| H. Checks on glasses | Notes in the brief | Brightness, motion, gestures |
| I. Store | Package, icon, screenshots, listing, privacy | The review checklist |
| J. Launch note | A short post for the community | |

## A. The brief

Write the brief before you draw. Copy [templates/brief.md](templates/brief.md) to `src/<app>/BRIEF.md`.

### Does the idea fit the glasses?

Answer each question with yes or no. If one answer is no, change the idea or drop it.

1. Can a person get the main thing in one second, without reading a sentence?
2. Is it useful while the person does something else (walks, talks, works)?
3. Does it work with four gestures: tap, double tap, hold, swipe?
4. Does it work in green light only, with no colour?
5. Can the screen stay still most of the time? (A still screen costs nothing.)
6. Can it run with no server: the phone calls the services, and the user's keys stay on the phone?
7. Is the data fresh enough to trust at a glance, or can the app say when it is not?

## B. The creative method

The hero is invented, never borrowed. Use this method to find it. Do it before the board.

### 1. Start from the data and the one-second question

1. List the data the app really has: each field, how often it changes, how sure it is.
2. Write the one-second question the user asks: "Is anything near me?", "Is it awake yet?", "Does it need me?"
3. Cross out every field that does not help answer that question. What is left is the hero's material.

### 2. Find the instrument

Find a physical instrument or object that already answers that question in the real world. People trust instruments because they read them without thinking.

| Question | Instrument it borrowed | App |
|---|---|---|
| What is around me in the air? | Air traffic radar scope, cockpit panel | Sky |
| Where is the centre of my view? | Holographic reflex sight | Sight |
| Is anything near me, and which way? | A street seen from above, with flares on stalks | Around |
| Is the machine awake? | A reactor core powering up | HackOS |
| Where in the project is it working? | A site plan with lit rooms; a permission slip | Code |
| What do my notes know about this? | A constellation of memory; a seismograph | Answers |

Other instruments to try: a ledger, a tide clock, a compass, a level, a dial gauge, a sundial, a metronome, a train departure board, a barometer, a stopwatch, a star chart, a cardiogram, a sextant, a lighthouse.

### 3. Reduce it to light

1. Remove everything that needs colour, fill or texture to read.
2. Keep the one shape that carries the answer (the sweep, the cross, the stalk height).
3. Put rank into light: the important thing is 255, the context is 85 to 136, the far is dotted.
4. Decide what moves, and the state each motion means. Everything else is still.
5. Use 3D only if the data has a place, a height or a structure.

### 4. Sketch three directions

Sketch three different heroes on the board, each from a different instrument. Score each with rubric questions 1 to 4 (below). Pick one. Write all three in the brief, with the reason for the choice.

### Prompts

Use these when you are stuck:

- "If this were a dial on a ship's bridge, what would the needle point at?"
- "What would a pilot want on a head-up display for this?"
- "What is the one number? What is the one place?"
- "What would this look like drawn with a single laser beam?"
- "What changes when the answer changes? Draw only that."
- "What does quiet look like for this app, when all is well?"

### Anti-patterns

| Anti-pattern | Why it fails |
|---|---|
| A dashboard of numbers | Several equal numbers have no hero; nothing reads in one second |
| Cards everywhere | Frames say "act on me"; only one thing may be outlined |
| Decoration motion | Motion means state; a spinner or drift with no state is noise and costs image sends |
| Another app's hero | A radar for tasks or a graph for a list borrows trust it has not earned. A review fail |
| Colour thinking | "Make the alert red" does not exist. Rank with light, shape, position and motion |
| Text in the raster | Sentences belong in the glasses font; the raster takes labels and numbers |
| A loading spinner | Use the one opening: show the data arriving |

## C. Pick the hero and the one opening

1. Write the hero in one line: "A radar disc tilted into a volume; aircraft stand at their real height."
2. Write the one-second answer it gives.
3. Design the opening as the hero's own data arriving: the radar finds its targets, the city scans in, the vault counts its notes. Length 700 to 3000 ms, time-based, 2 to 5 fps, in the containers the page already has.
4. Write when the opening plays and what ends it ("state wins").

## D. Draw the icon

1. Draw a 12 x 12 grid in `src/<app>/icon.ts`: `#` lit, `.` off. Use `+` (dim) only in the header state forms, never in the stored `ICON`; the store icon rejects it.
2. Draw the instrument, not a letter or a logo. Make it read at 24 x 24.
3. Keep lit cells in 2 x 2 pairs where you can; the shape reads better at both sizes.
4. Write `ORDER(row, col)`: values 0 to 1 that tell the mark's story in the intro (the ring draws, then the core lights).
5. Choose one region of the mark to carry state. Write the state forms (vocabulary.md, Part A).
6. Run `npm run icons`. It writes `apps/<app>/icon.png` and checks the portal rules. Commit the PNG.
7. Run `npm run frames -- <app> /tmp/<app>-intro.png` and look at the intro at each 100 ms.

## E. Design on the board first

The approved design board is the reference for every screen. The build must match it one to one. "Close" does not pass.

1. Draw every state of the app on the board, with the shared frame from vocabulary.md, Part A.
2. Use only the board's drawing calls (`p`, `ln`, `ci`, `kod`, `box`, `rr`, `pf`, `tx`), so every pixel can be reproduced.
3. Get the owner's approval for each artboard.
4. When the board is approved, copy its engine again, verbatim, over `test/board/hud.cjs`, in its own commit. Never edit that file by hand (see gaps G19).
5. Add `test/board-<app>.test.ts`. It draws each screen with the app's renderer on `lensCanvas()` and compares it with `boardFrame(app, screen, t)` from `test/board/reference.ts`.
6. The pixel test passes only when `diffFrames(...).different` is 0. The text test compares each glasses-text line (words, x, y, light) as data.
7. If a test fails, open the diff picture that `writeDiffPng` writes, and fix the build, not the board.

## F. Write the states

1. Copy the state set from patterns.md into the brief.
2. For each state, write the status, the lens copy, the icon form and the picture.
3. Mark a state "not reachable" only with a reason.
4. Add one demo scene per state, named after the state. Demos supply input only: they feed the same data as the live path and never draw.

## G. Build with the kit

1. Run `npm run new-app <name>`. It makes the app folder, the page, the icon file and the tests from the kit.
2. Build the page with `createLensApp`: four lens tiles, the text slots, the exit rules, the intro and the opening clock.
3. Draw the hero with `Canvas` on `lensCanvas()`, using `lv()` for every board alpha and the tokens in foundations.md.
4. Put all language in the glasses text slots. Measure with `textWidth`, `wrapPx`, `paginatePx`; never count characters.
5. Write the gestures from patterns.md, including the exit rule and the hold limits.

### Checks before the glasses

Run `npm test`. These must pass:

| Check | Test |
|---|---|
| Pixel test against the board, `different` is 0 | `test/board-<app>.test.ts` |
| Text test against the board | same |
| Live-path test: the real `main.ts`, no demo, real protocol messages | `test/<app>-live.test.ts` |
| No lit raster pixel under a text line, for every demo scene | `test/overlap.test.ts` |
| Page limits: 4 images, 8 texts, one input, unique names, z order | `test/pagelimits.test.ts` |
| Intro and icon | `test/splash.test.ts`, `test/icons.test.ts` |
| Types | `npm run typecheck` |

Then check the motion budget by hand: list every producer and its fps in each state. The changing containers times their fps stay under about 8 sends a second; a scene over two or more tiles runs at 1 to 2 fps.

## H. Check on real glasses

The simulator is not the device. Write the result of each check in the brief.

1. Brightness: read every text level and every raster value from 85 up, in daylight and in the dark.
2. Motion: count the frames of the opening and of every moving part over a real link.
3. Gestures: tap, double tap, hold, "tap, then hold" (the system menu), swipe both ways.
4. Exit: a double tap at rest opens the exit dialog.
5. Suspend: lock the phone, turn off the screen, come back. The app recovers or says what is wrong.
6. First run: a clean install with no keys shows the set-up notice, never a black lens.

## I. Store

Follow [docs/STORE.md](../STORE.md). In short:

1. Icon: `npm run icons` (step D).
2. Screenshots: three per app, 576 x 288, of `store-*` demo scenes recorded from the real store engine. Follow the method in `docs/store-shots/README.md`.
3. Listing text: `docs/listing/<app>.md`. One sentence on what the lens shows; "What it does" (3 lines); "What you need"; the privacy paragraph; "Controls".
4. Privacy: add the app and each permission to `docs/PRIVACY.md`.
5. Pack: add the app to `APPS` and `STORE_APPS` in `scripts/pack.mjs`, then run `npm run pack:store`. Fix each failed check it names.
6. Walk the review checklist in `docs/STORE.md`, row by row.

## J. Launch note

Write a short post for the community: what the app shows in one sentence, one screenshot, the controls, what keys it needs, and that the keys stay on the phone. Use the listing text; do not add claims.

---

## Review rubric

A design passes only with ten yes answers.

| # | Question |
|---|---|
| 1 | Is the hero new, and born from this app's own data? |
| 2 | Does it answer the one-second question? (Cover the screen after one second: can you say the answer?) |
| 3 | Does it borrow from a real instrument, reduced to light? |
| 4 | Does it feel like the same family: light only, quiet by default, one hero, motion means state? |
| 5 | Is there exactly one hero, and at most one outlined element, and is that element something a tap acts on? |
| 6 | Does every moving thing mean a state, and stop when the state ends? |
| 7 | Is 3D used only where the data has a place, a height or a structure? |
| 8 | Does the screen use the shared frame unchanged (header, hint, text slots, intro, icon rules)? |
| 9 | Is every state in the state set designed, with copy that says what to do next? |
| 10 | Is the language in the glasses font and only labels and numbers in the raster? |

## Definition of done

An app is done when every line is true.

- [ ] The brief is complete, with three directions and the reason for the choice.
- [ ] The rubric has ten yes answers, signed off by the owner.
- [ ] Every state is on the approved board, and `test/board/hud.cjs` is a verbatim copy of it.
- [ ] `test/board-<app>.test.ts` passes with 0 different pixels and matching text.
- [ ] The live-path test, the overlap test, the page-limits test and `npm run typecheck` pass.
- [ ] One demo scene per state; `intro` and `load` freeze and skip as documented.
- [ ] The icon passes `npm run icons`; the PNG is committed.
- [ ] The glasses checks in step H are written in the brief.
- [ ] The store package passes `npm run pack:store`; the listing, three screenshots and the privacy entry exist.
- [ ] DESIGN.md or `docs/phosphor/` describes the app's picture (vocabulary.md, Part B).
