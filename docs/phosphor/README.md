# Phosphor

Phosphor is the design system of the G2 apps: Answers, Around, Sky, Code, HackOS and Sight. It treats green light on a clear lens as the only material, and black as the world behind the glass. Every app shares one frame and invents its own picture, so each new idea looks like it belongs to the family without copying it.

## The creative direction

| Idea | What it means on the lens |
|---|---|
| **Light is the only material** | No colour, no fill for its own sake. Shapes are drawn in light; the rest is the world |
| **A quiet instrument** | The app reads like a good instrument: still until something changes, then exact. It never performs |
| **The world is the background** | Most pixels stay off. Content sits at the lens edges; the centre stays clear unless the picture needs it |
| **Each app has one hero** | One picture or one dot-matrix value answers one question in one second. Everything else steps back |

## The nine principles

1. **Quiet by default.** Most pixels stay off. A still screen costs nothing and asks for nothing.
2. **Light is depth.** Brighter means nearer or more important. Use three flat levels for near, middle and far.
3. **Motion means state.** Nothing moves for decoration. Each app has one opening that shows its data arriving, and plays once.
4. **One hero, one glance.** One status line, one main thing, the rest on demand. Pass the one-second test.
5. **Text in the font, pictures in the raster.** Language goes in glasses text. The 5 x 7 font in the raster is only for labels and numbers.
6. **Pixel-perfect.** Every pixel is on or off at a flat level. A quiet thing uses coverage (stipple, dots, hatch), not only a dark grey.
7. **An outline means act.** Only a thing a tap acts on has a frame, and a screen has one at most.
8. **The frame is shared, the picture is invented.** Header, hint, text slots, intro and icon rules are the same in every app. The hero is new in each app.
9. **Mixed case, plain words.** "Listening", not "LISTENING". Short, active sentences that say what to do next.

## The docs

| Doc | Read it when | It holds |
|---|---|---|
| [foundations.md](foundations.md) | You need a value | Every token with its code constant: lens, tiles, slots, light, textures, type, glyphs, motion, timing, display curve, phone tokens |
| [vocabulary.md](vocabulary.md) | You design a screen | Part A: the shared frame. Part B: the thinking behind each app's picture. Part C: the named moves |
| [patterns.md](patterns.md) | You decide behaviour | The screen anatomy, the state set and its copy, notices, severity, gestures, lists, numbers, copy voice, demos, the phone set-up screen |
| [process.md](process.md) | You start an idea | The ten steps from brief to store, the creative method, the review rubric, the definition of done |
| [templates/brief.md](templates/brief.md) | You write a brief | The one-page brief |
| [gaps.md](gaps.md) | A rule seems missing or two apps disagree | Every open or inconsistent point, with the decision or a recommendation |

`DESIGN.md` in the repo root is the original language document. Where it and the code differ, these docs follow the code; gaps.md lists each case.

## How to start a new app

1. Copy [templates/brief.md](templates/brief.md) to `src/<app>/BRIEF.md` and answer the fit questions in [process.md](process.md), step A.
2. Find the hero with the creative method (process.md, step B): the data, the one-second question, a real instrument, three directions.
3. Draw the 12 x 12 icon and its `ORDER` in `src/<app>/icon.ts`, then run `npm run icons`.
4. Design every state on the design board and get it approved (process.md, step E).
5. Run `npm run new-app <name>` and build on the kit in `src/phosphor`, with the tokens in [foundations.md](foundations.md).
6. Pass the tests, the glasses checks and the review rubric, then pack it with `npm run pack:store`.
