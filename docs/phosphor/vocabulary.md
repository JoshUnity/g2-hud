# Vocabulary: the frame is shared, the picture is invented

Phosphor gives every app the same frame and asks each app to invent its own picture. The frame is code you reuse as it is. The picture is a way of thinking you reuse, never a part you copy.

**Rule.** A new app invents its own hero picture, born from its own data. A hero that reuses another app's picture (a vault graph, a radar disc, a file map, a core, a depth city, a reticle) fails review.

- Part A is the shared frame: the only things every app reuses as is.
- Part B shows the design moves behind each existing picture, so you can see how the thinking went.
- Part C names the moves, so you can use them on a new idea.

Values are logical (see [foundations.md](foundations.md)). "Light 1 to 4" is glasses text (`LIGHT`); a number from 0 to 255 is a raster value.

---

## Part A. The shared frame

Every app uses these parts without change. They have code names in `src/phosphor`.

| Part | Code | What it is |
|---|---|---|
| Header row | `Header` | Icon mark, status, clock, hairline |
| Hint row | `HintRow` | The gestures that work now |
| Intro | `Intro` | The 1.6 s launch splash |
| Icon rules | `IconMark` | The 12 x 12 grid, `ORDER`, and its state forms |
| Text slots | `SLOTS` (tokens) | Status, prompt, body and hint places |
| The page | `createLensApp` | One fixed page: four lens tiles, the text slots, the exit rules |
| Tokens | `LIGHT`, `RASTER`, `DEPTH`, `STIPPLE`, `FPS`, `OPENING_MS`, `SEP`, `SEVERITY_GLYPHS`, `LENS`, `LINE`, `SLOTS` | foundations.md |

### Header

The top row of every screen, from y 0 to y 30. Do not move it or put content above y 31.

| Part | Anatomy | Light | Source |
|---|---|---|---|
| Icon mark | 24 x 24 at (ox, 2), 2 px cells | 255 lit, 102 dim | `drawHeader`, `src/core/board.ts:44` |
| Status | Glasses text at (ox + 32, 0), one line, mixed case | 3 | `STATUS_AT`, `src/core/board.ts:38` |
| Clock | `HH:MM`, pixel digits at scale 2, right edge x 576, y 7 | 204 | `src/core/board.ts:46` |
| Hairline | 1 px at y 30, from ox to x 576 | 85 | `src/core/board.ts:47` |
| Right slot | One small app element may sit left of the clock, with a gap of 8 px or more (the clock "18:16" starts at x 518): a meter (x 484 to 506), page squares, tab squares (end at x 494), a micro summary | app's own | `src/answers/lens.ts:170`, `src/code/lens.ts:281` |

`ox` is 0 in every app except Sky (300). The status reads `State` or `State  ·  detail` (two spaces, `·`, two spaces). Cut it with `fitPx` to the right slot, less 8 px. It is never empty.

Used in: `src/answers/lens.ts:168`, `src/code/lens.ts:280`, `src/hackos/render.ts:184`, `src/around/render.ts:376`, `src/sky/render.ts:306`, `src/sight/render.ts:33`.

### Hint row

| Anatomy | Value |
|---|---|
| Place | (0, 255), one line, 576 wide |
| Light | 1 |
| Pattern | `Gesture verb  ·  Gesture verb`, at most three pairs |
| When | At rest and on an approval. Empty while text fills the body |

Examples: "Tap pause  ·  Double tap clear  ·  Hold save" (`src/answers/view.ts:29`); "Hold talk  ·  Double tap new chat" (`src/hackos/view.ts:56`); "Tap allow  ·  Double tap deny" (`src/code/view.ts:38`). Sight differs (y 261, light 2, gone after 6 s): see gaps G11.

### Text slots

| Slot | Place | Lines | Light | Job |
|---|---|---|---|---|
| Status | (ox + 32, 0) | 1 | 3 | State in a word or phrase |
| Prompt | (0, 36) | 2 (HackOS 1) | 2 | The user's own words, in curly quotes `“…”` |
| Body | (0, 72), takes input | 8 (HackOS 7) | 4 | Reading text, paginated with `paginatePx` |
| Hint | (0, 255) | 1 | 1 | Gestures |

With a two-line prompt the body starts with one empty line and holds 7 (`bodyContent`, `src/core/hud.ts:43`). Reading text has no frame. A message or error in the body is light 3. Bullets `- ` become `• `. A streaming answer ends with the caret ` │`.

An app may place its own text containers beside its picture (Answers card lines, Code steps and call, HackOS sentence, Around rows, Sky list). Each one sits on the 27 px grid, at most 8 text containers in all.

### Intro

The same for every app; only the mark and the name change. Full beats in foundations.md, "Timing tokens".

| Anatomy | Value |
|---|---|
| Page | The start-up page: one 96 x 96 image at (240, 70), one name container at y 184 that takes input |
| Mark | Each lit cell a 6 x 6 square on an 8 px pitch, lit in `ORDER`, ease-out cubic, 0 to 900 ms |
| Name | Mixed case, typed in 500 to 1000 ms at light 4, centred by pixel width |
| Pulse and out | All cells 255 from 900 to 1250 ms; cells go dark in a scattered order from 1300 to 1600 ms; the name steps to light 3, 2, 1 |
| Rules | Once per launch, never on a reload; time-based; an exit ends it; `?intro=0` skips, `?intro=<ms>` freezes |

Code: `playSplash`, `src/core/splash.ts:134`.

### Icon rules

| Use | Cell | Size | Dim cells (`+`) |
|---|---|---|---|
| Store icon | 2 x 2 px | 24 x 24, `#F4F4F4` on transparent | Not allowed (`buildPixels`, `scripts/icons.ts`) |
| Header | 2 x 2 px | 24 x 24 | 102 |
| Intro | 6 x 6 on an 8 px pitch | 96 x 96 | Not drawn |

A grid is 12 rows of 12 characters: `#` lit, `+` dim, `.` off (`checkIconGrid`, `src/core/icon.ts:20`). `ORDER(row, col)` gives 0 to 1, the time a cell lights in the intro. Make `ORDER` tell the mark's story: Sky builds tail to nose, Around grows from the centre, Answers draws the ring and lights the core last.

The state lives in one region of the mark; the rest stays still. The forms in use:

| Form | Rule | Examples |
|---|---|---|
| Rest | The grid as drawn | All apps |
| Off (connecting, set-up, error) | Every `#` becomes `+` | Code, HackOS, Answers |
| Busy | One element runs through the region | Code bar, 6 steps a second; HackOS dashes march; Answers 8-cell arc |
| Voice | The region grows with the level | Code block rises; HackOS dashes grow in 3 steps; Answers core lights outward |
| Needs you | The region is hollow and blinks dim twice a second | Code approval |
| Confirm | Off 0.12 s, lit to 0.5 s, then rest | Answers saved |

Sources: `src/answers/header.ts:34`, `src/code/glyph.ts:31`, `src/hackos/render.ts:129`. Around, Sky and Sight have one form.

---

## Part B. Behind each picture

Each picture below answers one question in one second. Read them to learn how the answer was found, not to borrow the drawing.

### Answers: the vault graph and the voice ribbon

| | |
|---|---|
| Data | Your Obsidian notes and the links between them; a person named in the room; the notes an answer came from; your voice level |
| One-second question | "Is it listening, and what do my notes know about this?" |
| Metaphor | A constellation of your own memory, turning slowly; under it, a seismograph line for sound |
| Why this one | A note count is abstract. A cloud of points that lights up the three notes about Sarah shows "your memory has this" without a word |
| Moves | Light is depth (three node levels); one hero (the person's name in dots, or the note count); knock out to stand in front (the focused person); motion = state (the ribbon moves only with sound, goes to a dim baseline when paused); step back over time (the answer goes to light 3, then 2); opening = data arriving (the vault builds back to front and counts its notes) |
| A copy gets wrong | A graph means nothing without real links. A "network" for data that has no edges is decoration, and the move "3D only for meaning" fails |

Source: `src/answers/lens.ts`, `src/answers/view.ts`.

### Code: the file map and the approval card

| | |
|---|---|
| Data | The project tree (folders, file counts), the files a task read or edited, the step log, elapsed time, a tool call that needs your yes |
| One-second question | "Where in my project is it working, and does it need me?" |
| Metaphor | A site plan of the project with lit rooms where work happened; a terminal's step log; a permission slip you sign |
| Why this one | A file list scrolls. A map shows spread at a glance: one folder lit means a small change, four means a wide one. The card is the only outlined thing in Phosphor, so "it needs me" cannot be missed |
| Moves | One hero (the elapsed timer in dots); light is depth (touched files bright, the rest dotted); outline = action (the approval card, the one outline); motion = state (the current file's ring pulses; the icon blinks hollow on an approval); opening = data arriving (root, then folders, then files) |
| A copy gets wrong | An outline on anything else breaks the one signal that means "act". A map of things that have no place (a list of chats, say) is a list drawn badly |

Source: `src/code/lens.ts`, `src/code/view.ts`, `src/code/layout.ts`.

### HackOS: the core

| | |
|---|---|
| Data | The state of one remote model: cold, waking, thinking, streaming; tokens a second; seconds since the GPU started |
| One-second question | "Is the machine awake, and how long until it answers?" |
| Metaphor | A reactor core: a wireframe solid that lights edge by edge as it powers up |
| Why this one | A spinner says "wait" but not "how long". A core whose 30 edges light over 60 s, beside a dot-matrix second count, shows the progress of a cold start without a bar |
| Moves | One hero (the seconds in dots); motion = state (fast turn and an orbit while working, slow turn at rest, broken and dim when off); coverage for quiet (unlit edges dotted); opening = data arriving (12 points, then 30 links, "CORE ONLINE") |
| A copy gets wrong | A turning solid with no state behind it is a screensaver. The core earns its motion only because each speed and each lit edge means a state |

Source: `src/hackos/render.ts`, `src/hackos/view.ts`.

### Around: the depth city and the beacons

| | |
|---|---|
| Data | Your position and heading, local roads, water and parks, buildings, incidents with severity, vehicles, aircraft |
| One-second question | "Is anything near me that I should care about, and which way?" |
| Metaphor | The street seen from 167 m up and 220 m behind you, with beacons on stalks like flares over the problem |
| Why this one | A top-down map needs a mental turn. A perspective view that faces where you face puts "ahead" at the top. Stalk height and badge shape rank an incident before you read it |
| Moves | Light is depth (major roads solid in front, minor roads stippled, far grid faint); coverage for quiet (hatched water, dotted parks); knock out to stand in front (each beacon and you); rank before you draw (only severity 2 and 3 get a row; most severe, then nearest); motion = state (only a critical incident has a moving ground ring); the world is the background (cleared bands so text sits on black); opening = data arriving (a scan front sweeps out from your feet) |
| A copy gets wrong | Perspective helps only for things on the ground near you. Beacons on a chart of abstract values would claim a place that does not exist |

Source: `src/around/render.ts`, `src/around/main.ts`.

### Sky: the radar volume and the panel

| | |
|---|---|
| Data | Aircraft in range: bearing, distance, altitude, track, speed, climb, emergency squawk |
| One-second question | "What is that aircraft, how high, how far?" |
| Metaphor | An air traffic radar scope tilted into a volume, with an altitude ladder; beside it a cockpit instrument panel |
| Why this one | A radar is the instrument people already trust for "what is around me in the air". Tilting it lets each aircraft stand on a stalk at its real height. A square-root range scale gives near aircraft room |
| Moves | One hero (the callsign in dots); rank before you draw (nearest first; swipe steps out and in); light is depth (far aircraft drawn first, the selected one on top); knock out to stand in front; motion = state (the sweep turns only while aircraft are in range); opening = data arriving (rings, ladder, then one sweep that finds each aircraft) |
| A copy gets wrong | A radar disc for things without a bearing (messages, tasks) is a pie chart in disguise. The sweep is honest here because a real sweep finds real targets |

Source: `src/sky/render.ts`, `src/sky/main.ts`.

### Sight: the reticle

| | |
|---|---|
| Data | Almost none: one chosen shape and one light level |
| One-second question | "Where is the centre of my view?" |
| Metaphor | A holographic reflex sight |
| Why this one | The best picture for "the centre" is one mark at the centre and nothing else. The lens stays clear so the world is the picture |
| Moves | The world is the background (only the header and a 144 x 144 reticle are lit); quiet by default (the hint leaves after 6 s); motion = state (a change sends one image; the opening steps the light up in 3 steps) |
| A copy gets wrong | An empty lens is right only when the world is the content. For an app with data, "empty" is a missing hero |

Source: `src/sight/render.ts`, `src/sight/reticles.ts`, `src/sight/main.ts`.

---

## Part C. The moves

These are the named moves of Phosphor. A new picture uses several of them. A picture that uses none of them is not Phosphor.

| Move | Rule | Examples |
|---|---|---|
| **Light is the only material** | Draw with light on black. Black is the world behind the glass, not a colour | Every app; Sight most of all |
| **Light is depth** | Brighter means nearer or more important. Use three flat levels for near, middle, far | Graph links 119, 85, 51; major roads in front; the first incident row at light 4, the second at 3 |
| **One hero** | One thing per screen is big and bright: a name or number in dots, or one picture | Code timer, HackOS seconds, Sky callsign, Answers name |
| **Coverage for quiet** | Make a thing quiet with stipple, dots or hatch, not only with a dark grey. The display lifts dark greys | Minor roads `[1, 2]`, water hatch, far links dotted |
| **Outline means act** | Only a thing a tap acts on has a frame. One per screen at most | The Code approval card |
| **3D only for meaning** | Use depth only where the data has depth: a place, a height, a structure | The city, altitude, the vault, the file tree. Never for a list |
| **Motion means state** | Nothing moves for decoration. A thing moves only while the state it shows is true | The sweep only with aircraft; the critical ring only for severity 3; the icon forms |
| **Opening is data arriving** | The one opening shows the data being found, then stops | The scan front, the sweep that finds aircraft, the vault counting its notes |
| **Knock out to stand in front** | Clear a halo under a marker, so it never fights the map | Beacons, aircraft, you, the focused node |
| **Rank before you draw** | Decide the order before the picture: most severe, then nearest | Around rows, Sky list |
| **Step back over time** | Old information dims, so the eye goes to the new | Answers: light 4, then 3 after 20 s, then 2 after 30 s |
| **The world is the background** | Leave the lens clear where nothing needs to be said | Sight; Around's cleared bands |
| **Text in the font, pictures in the raster** | Language goes in glasses text. The 5 x 7 font in the raster is only for labels and numbers | Micro caps `ALT FT`; the answer in the body |
| **Borrow an instrument** | Start from a real object that already answers the question, then reduce it to light | Radar, reflex sight, site plan, reactor core, flare |

### What a review fails

1. The hero is another app's picture, or a picture that does not come from this app's data.
2. Two heroes on one screen.
3. An outline on something that a tap does not act on.
4. Motion that runs when no state is changing.
5. 3D for data that has no depth.
6. Colour thinking: a "red" alert drawn as a different grey with no change in shape, rank or motion.
