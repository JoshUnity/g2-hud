# Foundations: the Phosphor tokens

Every value on this page is in the code today. The table names the constant and the file. If a value changes, change it in that file and in this table, in the same commit.

The kit (`src/phosphor`, file `src/phosphor/tokens.ts`) exports these values. Where the kit has no token, the table says "no token" and gives the constant the apps use now.

## The medium

| Fact | Value | Source |
|---|---|---|
| Lens size, per eye | 576 x 288, monochrome green | `LENS` in `src/core/board.ts` |
| Grey levels sent to the glasses | 16 (0 to 15), each 17 apart in a byte | `lv()` in `src/core/pixels.ts` |
| Text light levels | 4 lit levels (1 to 4) and 0 | `LIGHT` in `src/core/hud.ts` |
| Image containers on a page | At most 4, each 20 x 20 to 288 x 144 | `test/pagelimits.test.ts` |
| Text containers on a page | At most 8 | `test/pagelimits.test.ts` |
| Container names | Unique, at most 16 characters | `test/pagelimits.test.ts` |
| Input | Exactly one container takes input (`isEventCapture: 1`) | `test/pagelimits.test.ts` |
| Text in one container | At most 960 bytes (the host cap is 999) | `MAX_TEXT_BYTES` in `src/core/text.ts` |
| Image sends | One at a time, about 100 ms each | `ImagePipe` in `src/core/imagepipe.ts` |
| A send that hangs | Counts as failed after 5000 ms | `SEND_TIMEOUT_MS` in `src/core/imagepipe.ts` |

## Lens and tiles

The lens is one 576 x 288 raster. It goes to the glasses as four 288 x 144 image tiles. The glasses font sits in text containers on top.

| Token | Value | Source |
|---|---|---|
| `LENS` | `{ width: 576, height: 288 }` | `src/core/board.ts:14` |
| `LENS_TILES` | id 1 `t00` (0, 0); id 2 `t10` (288, 0); id 3 `t01` (0, 144); id 4 `t11` (288, 144); each 288 x 144 | `src/core/board.ts:17` |
| `lensCanvas()` | A 576 x 288 `Canvas` that draws like the board: the last write wins, black included | `src/core/board.ts:25` |
| `lensTiles(render, fps)` | Slices one render per tick into the four tiles and applies the display curve | `src/core/board.ts:33` |
| z order | Tiles `zOrderIndex` 1 to 4, text 10 and up | `src/answers/pages.ts:36` |

Only a tile whose pixels changed is sent again (`sameFrame` in `ImagePipe`). A pulse in one corner costs one tile.

**Exception: Sight.** Sight uses two header images (`hdr-l`, `hdr-r`, 288 x 32 at y 0) and one 144 x 144 reticle at (216, 72). See `HEADER_TILES` and `RETICLE_BOX` in `src/sight/render.ts`. A new app uses `LENS_TILES` unless the brief says why not (see [gaps.md](gaps.md), G12).

## The line grid

The glasses font has a fixed line pitch of 27 px. Every text box is a whole number of lines. One line too many makes the firmware draw a 4 px scroll bar at the right edge.

| Token | Value | Source |
|---|---|---|
| `LINE` | 27 | `src/core/text.ts:31` |
| Ink width of a line | `textWidth(text) - 3` (the right side bearing) | Measured, DESIGN.md "Text" |
| Padding | 0 on every box | `textProp` in `src/core/hud.ts:46` |

### Layout slots

These are the places where the board puts glasses text. The kit exports them as `SLOTS` (the Answers widths; an app sets its own status width).

| Slot | x | y | Width | Height | Light | Notes |
|---|---|---|---|---|---|---|
| `SLOTS.status` | 32 | 0 | Up to the next raster element, less 8 px | 27 (1 line) | 3 | Sky: x 332 (its header starts at x 300) |
| `SLOTS.prompt` | 0 | 36 | 576, or less beside a picture | 54 (2 lines) or 27 | 2 | HackOS: 1 line |
| `SLOTS.body` | 0 | 72 | 576 | 216 (8 lines) | 4 | Takes the input. HackOS: 7 lines (189) |
| `SLOTS.hint` | 0 | 255 | 576 | 27 | 1 | Sight: y 261, light 2 (see gaps G11) |

The prompt and the body overlap on purpose. With a two-line prompt (y 36 to 90), the body keeps its box at y 72 and starts with one empty line. Use `bodyLinesFor(prompt)` and `bodyContent(prompt, page)` in `src/core/hud.ts`. Then the body holds 7 lines, not 8.

Status widths in use: Answers 478 (`src/answers/pages.ts:15`), Code 544 cut to the tab squares (`src/code/layout.ts:11`, `src/code/view.ts:171`), HackOS 340 (`src/hackos/view.ts:23`), Around 480 (`src/around/main.ts:29`), Sky 182 (`src/sky/main.ts:27`), Sight 440 (`src/sight/main.ts:28`).

Do not use `STATUS`, `PROMPT`, `BODY`, `CLOCK` and `ICON_BOX` from `src/core/hud.ts`. They hold an older layout (prompt y 30, body y 66) that no app uses. See gaps G1.

### The header row

| Part | Place | Light | Source |
|---|---|---|---|
| Icon | 12 x 12 cells of 2 px at (ox, 2): 24 x 24 | Lit 255, dim 102 (`lv(0.4)`) | `drawHeader`, `src/core/board.ts:44` |
| Status | Glasses text at (ox + 32, 0) | 3 | `STATUS_AT`, `src/core/board.ts:38` |
| Clock | Pixel digits, scale 2, right edge at x 576, y 7 | 204 (`lv(0.8)`) | `src/core/board.ts:46` |
| Hairline | 1 px at y 30, from ox to x 576 | 85 (`lv(0.3)`) | `src/core/board.ts:47` |

`ox` is 0 for every app except Sky (300).

## Text light: `LIGHT`

One scale for all apps. Brighter is nearer and more important.

| Token | Level | Board alpha | Use |
|---|---|---|---|
| `LIGHT.primary` | 4 | 1.0 | The body: the answer, the incident row in front, the approval call, the current step |
| `LIGHT.near` | 3 | 0.78 | The status line; notices and errors; the second incident row |
| `LIGHT.secondary` | 2 | 0.56 | The prompt (quoted question); earlier steps; the clock-like facts; the Sky list |
| `LIGHT.ambient` | 1 | 0.36 | Hints |

Source: `src/core/hud.ts:12`; board alphas `LV` in `test/board/hud.cjs:3`.

A finished Answers answer steps back: level 3 after 20 s, level 2 after 30 s (`FADE_STEPS`, `src/answers/view.ts:17`).

## Raster light

Renderers draw logical values with `lv(alpha)`: `Math.round(alpha * 15) * 17`. Port a board alpha with `lv()`; never type a raw grey.

| Token in `RASTER` (`src/phosphor/tokens.ts`) | Value | `lv()` | Use today |
|---|---|---|---|
| `hot`, `value` | 255 | `lv(1)` | Hero values, focus, lit nodes, new intro cells, the outline, active squares |
| (no token) | 238 | `lv(0.9)` | Countdown time, near diff bars, the ribbon baseline |
| (no token; `DEPTH.label`) | 221 | `lv(0.85)` | Level meter bars, graph labels |
| `clock` | 204 | `lv(0.8)` | Header clock, near nodes, aircraft labels |
| `settled` | 187 | `lv(0.72)` | Intro cells after their hot moment |
| `label` | 153 | `lv(0.6)` | Labels on a drawing and captions (`NOTES`, `SEC`, step and file counts) |
| `micro` | 136 | `lv(0.5)` | Micro labels (`ALT FT`, `ELAPSED`, `PERSON`); idle outlines (`lv(0.55)` is also 136) |
| `caption`, `iconDim` | 102 | `lv(0.4)` | Quiet captions and footers at y 276, dim icon cells, dotted remainders |
| `hairline` | 85 | `lv(0.3)` | Hairline, dividers, middle links. Sky footer is `lv(0.35)`, also 85 |
| (no token; `DEPTH.link.far`) | 51 | `lv(0.22)` | Far graph links only |

DESIGN.md gives "settled" as 184 and micro labels as "about 128". The code gives 187 and 136. The code wins (gaps G2).

### The dim range

"Dim" means 51 to 136. On the simulator curve (below), every logical level from 1 to 6 (17 to 102) shows as one and the same grey. So in the simulator a footer (102), a hairline (85) and a far link (51) look alike. Make a quiet thing quiet with coverage (a texture), not only with a darker grey.

### Depth light

3D uses three flat levels by distance (`src/core/three.ts:123`).

| Depth | Link | Node | Node size | z rule (link / node) |
|---|---|---|---|---|
| Near | 119 (`lv(0.45)`), solid | 204 (`lv(0.8)`) | 3 x 3 | z < -0.2 / z < -0.3 |
| Middle | 85 (`lv(0.3)`), solid | 136 (`lv(0.55)`) | 2 x 2 | z < 0.35 / z < 0.4 |
| Far | 51 (`lv(0.22)`), dotted `[1, 2]` | 119 (`lv(0.45)`) | 1 px | the rest |
| Lit | 255, solid between two lit nodes | 255, 5 x 5 on a cleared 7 x 7 | 5 x 5 | any |
| Focus | 255 | Knockout r 9, 5 x 5 core, ring r 8, four 3 px ticks | 25 x 25 | any |

DESIGN.md gives 115, 77, 56 and 204, 140, 115. The code values above are what the board tests pass with (gaps G2).

## Textures

Each texture means one thing. Do not use a texture for decoration.

| Texture | How (code) | Means | Used in |
|---|---|---|---|
| Solid | `Canvas.line`, `rect`, `disc` at one value | A real, present thing | Everywhere |
| Stipple `[on, off]` | `Canvas.dashed`, `polyline(points, v, [on, off])`; the pattern counts whole pixels | Lower rank of the same kind | Around roads: minor `[1, 2]`, path `[1, 3]`, rail `[3, 2]` (`ROAD_STYLE`, `src/around/render.ts:165`) |
| Dotted `[1, 2]` or `[1, 3]` | `dashed(..., 1, 2)` | Far, not yet, or a guide | Far links, unlit core edges, the step rail, dividers `[1, 3]`, leaders |
| Ordered dither | `fill(rings, v, "dither", density)`, 4 x 4 Bayer | A fade or a soft area | Available; no app uses it now |
| Hatch | `(x + y) % 5 === 0` at 119 (`lv(0.45)`), on a cleared area | Water | Around water (`src/around/render.ts:411`) |
| Dot grid | One dot per 20 m lattice point at 136 (`lv(0.55)`) | Parks, green land | Around green (`src/around/render.ts:413`) |
| Knockout halo | `Canvas.knockout(cx, cy, r)` (the board's `kod`) | "This marker stands in front" | Beacons, aircraft, you, the focused node (vocabulary.md, "Knock out to stand in front") |
| Label clear box | `Canvas.label` clears 2 px round the text | A label stays legible over a drawing | Graph labels, map labels |
| Cleared band | `Canvas.clearRect` over a full-width band | Glasses text sits on black | Around: header 0 to 43, rows from y 226 (`src/around/render.ts:375`, `:384`) |

The kit names the patterns in `STIPPLE`: `far` `[1, 2]`, `divider` `[1, 3]`, `dash` `[2, 2]`, `rail` `[3, 2]`, `path` `[1, 3]`, `closure` `[3, 2]`. Severity glyphs are `SEVERITY_GLYPHS`; the lens separator is `SEP` (`"  ·  "`).

## Type

Three voices. Each has one job.

| Voice | What it is | Job | Code |
|---|---|---|---|
| Glasses font | The firmware font in text containers | Language: status, prompt, answers, rows, hints | `textProp` in `src/core/hud.ts` |
| Dot-matrix | The 5 x 7 font in the raster, each font pixel a (scale - 1) square on a pitch of `scale` | One hero number or name per screen | `Canvas.text(x, y, s, v, scale, true)` |
| Micro caps | The 5 x 7 font at scale 1 | Labels, units, captions, footers | `Canvas.text(x, y, s, v)`, `Canvas.label` |

| Size (no token; pass the scale to `Canvas.text`) | Scale | Look | Advance per character | Use |
|---|---|---|---|---|
| `micro` | 1 | Solid | 6 px | Labels and units, light 102 to 153 |
| `value` | 2 | Solid | 12 px | Supporting numbers, the clock, distances |
| `hero3` | 3 | 2 x 2 dots | 18 px | A name (Answers person, 264 px max) |
| `hero4` | 4 | 3 x 3 dots | 24 px | A short value (Code timer, Sky callsign) |
| `hero6` | 6 | 5 x 5 dots | 36 px | A big count (Answers notes, HackOS seconds) |

Width of a raster string: `Canvas.textWidth(text, scale)` = `length * 6 * scale - scale`. Width of glasses text: `textWidth(text)` from `@evenrealities/pretext`. Never count characters for glasses text.

### Text tools (`src/core/text.ts`)

| Tool | Use |
|---|---|
| `textWidth(text)` | Width of one line |
| `fitPx(text, maxPx)` | One line, cut with "…" (one glyph) |
| `wrapPx(text, maxPx)` | Word wrap that the firmware never wraps again; bullets hang |
| `clipPx(text, maxPx, lines)` | At most `lines` lines, "…" when cut |
| `paginatePx(text, lines, maxPx)` | Pages that also stay under 960 bytes |
| `fitBytes(text)` | Byte cap for one container |
| `clockText(date)` | `HH:MM`, 24 hour |

### Glyphs

| Set | Glyphs | Source |
|---|---|---|
| Glasses font, safe | `• · › » ● ○ ─ │ ▶ ■ … ♪ ← →` and curly quotes `“ ”` | DESIGN.md "Glyphs", measured in the simulator |
| Glasses font, never | `◦ ▸ ⏸ ✓ ✗ ⋯` | DESIGN.md "Glyphs" |
| Glasses font, untested | `−` (minus sign, in Code demo stats), `°` | See gaps G9 |
| Micro font | `0-9 A-Z - + . : / , · ° ! > " ? ↑ ↓` and space; lower case is drawn as upper case | `GLYPHS` in `src/core/font5x7.ts` |

A character the micro font does not have draws as `?`. Filter raster text with `GLYPHS` first, as `mapLabel` (`src/code/lens.ts:75`) and `footerOf` (`src/hackos/view.ts:63`) do. In the raster, cut with `...` (three dots); the micro font has no `…`.

Severity glyphs, critical to information: `■ ● ○ ·`.

## Motion

Motion means state. A still screen costs nothing.

| Fact or rule | Value | Source |
|---|---|---|
| One send | About 100 ms; one at a time | `ImagePipe` |
| Ceiling for the whole page | About 10 image sends a second, shared by all containers | Derived from the 100 ms send |
| One 288 x 144 image | About 5 frames a second | DESIGN.md "Motion budget" |
| A scene over two or more containers | 1 to 2 frames a second, or only on a data change | DESIGN.md "Motion budget" |
| fps 0 | "Send only when the picture changes" (re-checked every 2 s) | `Producer.fps`, `src/core/imagepipe.ts:13` |
| Time-based | Every animation reads the clock, never a frame count. A slow link shows fewer frames, never a longer animation | `splash.ts`, every opening |
| Back-off | After more than 5 failed sends in a row, wait 2 s | `src/core/imagepipe.ts:127` |

### Frame rates in use

| App | Rate | When | Source |
|---|---|---|---|
| All | 8 | The intro mark (one 96 x 96 image) | `FPS`, `src/core/splash.ts:43` |
| Answers | 2 | Opening, recall, sources, live ribbon | `lensFps`, `src/answers/lens.ts:184` |
| Answers | 4 | Only the icon or meter moves | same |
| Code | 4 | Icon moves, working, approval, or mounting | `lensFps`, `src/code/main.ts:362` |
| HackOS | 4 | Opening, recording, working | `hackFps`, `src/hackos/render.ts:215` |
| HackOS | 2 | Waking, answering, a turning core at rest | same |
| Around | 2 | Opening | `LOAD_FPS`, `src/around/main.ts:63` |
| Around | 4 | A critical incident is on the map | `src/around/main.ts:223` |
| Sky | 2 | Opening | `OPEN_FPS`, `src/sky/main.ts:65` |
| Sky | 4 | The sweep | `SWEEP_FPS`, `src/sky/main.ts:67` |
| Sight | 5 | Opening (one 144 x 144 image) | `OPEN_FPS`, `src/sight/main.ts:34` |
| Any | 0 | Nothing moves | |

Around at 4 and Sky at 4 are above the 1 to 2 budget for a multi-container scene. See gaps G5.

### Easing

| Curve | Formula | Use |
|---|---|---|
| Ease-out cubic | `1 - (1 - p) ** 3` | Intro draw (`splashFrame`, `src/core/splash.ts:62`) |
| Smoothstep | `r * r * (3 - 2 * r)` | Around scan front (`easeLoad`) |
| Linear | `r` | Every other opening |

## Timing tokens

Values in ms unless stated. The kit exports `INTRO_MS`, `OPENING_MS`, `MAX_HOLD_MS`, `MIN_SEEN_MS`, `ALLOW_DELAY_MS`, `NEW_SESSION_GRACE_MS`, `SEND_TIMEOUT_MS`, `HINT_MS` and `STALE_S`; `FPS` holds the frame rates.

### Intro (`src/core/splash.ts`)

| Token | Value | Constant |
|---|---|---|
| Length | 1600 | `SPLASH_MS` |
| Draw | 0 to 900, ease-out cubic | `DRAW_END` |
| Name types in | 500 to 1000 | `NAME_START`, `NAME_END` |
| Pulse | 900 to 1250 | `PULSE_END` |
| Out | 1300 to 1600 | `OUT_START` |
| Hot share of a new cell | 0.07 of the draw | `HOT_SPAN` |
| Create cap | 3000 | `CREATE_TIMEOUT_MS` |
| Cap past the end | 1500 (so at most 3100 in all) | `CAP_SLACK_MS` |
| Mark | 96 x 96 at (240, 70); cells 6 x 6 on an 8 px pitch | `SPLASH_MARK`, `DOT`, `PITCH` |
| Name | y 184, x = (576 - width) / 2, light 4, then 3, 2, 1 in the out beat | `SPLASH_NAME_Y`, `nameBox` |

### Openings

| App | Length | Constant |
|---|---|---|
| Answers | 3000 | `OPEN_MS`, `src/answers/view.ts` |
| Code | 2400 | `MOUNT_MS`, `src/code/lens.ts:234` |
| HackOS | 2000 | `BOOT_MS`, `src/hackos/render.ts:105` |
| Around | 2400 (the board engine uses 2600) | `LOAD_MS`, `src/around/main.ts:61` |
| Sky | 3000; 1320 with nothing in range | `OPEN_MS`, `src/sky/render.ts:30` |
| Sight | 700 | `OPEN_MS`, `src/sight/render.ts:22` |

Range for a new app: 700 to 3000 ms.

### Holds, approvals and grace times

| Token | Value | Constant |
|---|---|---|
| Hold limit on the page | 60000 | `MAX_HOLD_MS`, `src/code/view.ts` |
| Recording limit on the server | 90000 | `MAX_RECORDING_MS`, `server/codesession.ts`, `server/hackos.ts` |
| Approval: last page on the lens before a tap may allow | 700 | `MIN_SEEN_MS`, `src/code/view.ts` |
| Approval: delay before an allow is sent | 400 | `ALLOW_DELAY_MS`, `src/code/view.ts` |
| Approval countdown | 120 s | `src/code/lens.ts:289` |
| Double tap means "new" only after a run ended this long ago | 1500 | `NEW_SESSION_GRACE_MS`, `NEW_CHAT_GRACE_MS` |

### Notices and cues

| Kind (no kit token yet, except `HINT_MS` and `STALE_S`) | Value | Use today |
|---|---|---|
| `confirm` | 3000 to 4000 | "Found" 3000, "Saved" 4000 (`src/answers/main.ts:226`, `:281`) |
| `notice` | 5000 | Answers status toast default (`toast`, `src/answers/main.ts:209`) |
| `problem` | 6000 to 8000 | Lookup failed 6000, microphone off 8000 |
| `hint` | 6000 | Sight hint (`HINT_MS`, `src/sight/main.ts:32`) |
| `cue` | 10000 on the lens; seen after 3000; dropped after 60000 waiting | `CUE_MS`, `CUE_SEEN_MS`, `CUE_WAIT_MS`, `src/answers/view.ts` |
| `stale` | 45 s without new data | `STALE_S`, `src/around/render.ts:565` |
| `looking` | 20000 before "no aircraft" counts as an answer | `LOOKING_MS`, `src/sky/main.ts:104` |
| `loadingDelay` (phone) | 120 | `LOADING_DELAY_MS`, `src/store/setup/mount.ts` |

The rule for new apps is in [patterns.md](patterns.md), "Notices".

## Display calibration

The board draws 16 linear levels. The Even Hub simulator shows them through a strong brightening curve. `calibrate()` in `src/core/calibrate.ts` maps each logical level to the device level whose shown light is nearest. `lensTiles` applies it; renderers always draw logical levels.

| Device level | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 to 15 |
|---|---|---|---|---|---|---|---|---|---|
| Shown alpha in the simulator | 96 | 131 | 157 | 179 | 197 | 214 | 230 | 244 | 255 |

| Logical level | 0 | 1 to 6 | 7, 8 | 9 | 10, 11 | 12 | 13 | 14 | 15 |
|---|---|---|---|---|---|---|---|---|---|
| Device level sent (`SIMULATOR_LEVELS`) | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 8 | 15 |

| Token | Value | Meaning |
|---|---|---|
| `DISPLAY_CURVE` | `"simulator"` | The curve in use |
| `"linear"` | Sends logical levels unchanged | Set this if real glasses show the 16 levels linearly |

Only real glasses can say which curve is right. Until then, check every new screen on glasses (process.md, step G).

## Phone-side tokens (the set-up screen)

The store build's set-up screen follows the Even app's light settings screen. The tokens are CSS custom properties in `src/store/setup/setup.css:8`. Light mode only.

| Group | Token | Value |
|---|---|---|
| Text | `--tc-1st` / `--tc-2nd` / `--tc-highlight` | `#232323` / `#7b7b7b` / `#ffffff` |
| Status text | `--tc-red` / `--tc-green` | `#ff453a` / `#4bb956` |
| Backgrounds | `--bc-1st` / `--bc-2nd` / `--bc-3rd` / `--bc-4th` | `#ffffff` / `#f6f6f6` / `#eeeeee` (page) / `#e4e4e4` |
| Primary | `--bc-highlight` | `#232323` (the black button, the lens card) |
| Accent | `--bc-accent` | `#fef991` (an action in progress, toasts) |
| Scrim | `--sc-1st` | `rgba(0, 0, 0, 0.5)` |
| States | `--hover-white`, `--hover-black`, `--hover-input`, `--hover-text`, `--hover-accent`, `--focus`, `--skeleton`, `--skeleton-sweep` | See the file |
| Shape | `--radius` 6px, `--radius-inner` 4px | |
| Space | `--margin` 12px, `--inset` 16px, `--gap-item` 6px, `--gap-card` 12px, `--gap-section` 24px | |
| Size | `--target` 48px, `--bar` 60px, `--row` 64px, `--icon` 24px | |
| Type | `--font` "FK Grotesk Neue"; body 15px/300; titles 17px/400; small 13px/400; over-line 11px/400 | |
| Motion | `--ease-out` `cubic-bezier(0.2, 0.8, 0.2, 1)`; `--ease-pop` `cubic-bezier(0.3, 0.9, 0.3, 1)` | |

| Phone motion | Value |
|---|---|
| Entrance | `rise`: opacity 0 to 1, `translateY(10px)` to 0, 0.45 s `--ease-out`, 42 ms between items |
| Refresh | `fade` 0.3 s |
| Press | `scale(0.97)`, 0.12 s |
| Hover | background 0.15 s |
| Sheet | in 0.36 s `--ease-pop`; out 0.2 s |
| Segmented thumb | `transform` and `width`, 0.28 s `--ease-pop` |
| Skeleton | shimmer 1.5 s ease-in-out, looped |
| Reduced motion | No animation and no transition |

Rules from the file header: near-monochrome; yellow only for an ongoing action and toasts; red and green only for status; no shadows; no gradients (the skeleton sweep is the one exception).
