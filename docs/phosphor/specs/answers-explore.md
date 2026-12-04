# Spec: Answers, Recall · Explore

Explore shows one person's own graph: the person at the centre and the notes you have with them. You step through the links, open one, and read what it says about the person. This spec is for the build. The board is the reference: the Answers artboard, frames `answers/explore-enter`, `explore`, `explore-step`, `explore-detail`, `explore-one`, `explore-long` and `explore-empty`, drawn by `project/hud.js` on the design board.

Recall itself does not change. Its frame, its 10 s life and its pixels stay as signed off.

## 1. Where it fits

| From | Gesture | To |
|---|---|---|
| Recall (the graph view, listening) | Swipe down | Explore, top level |
| Explore, top level | Tap | Detail of the selected link |
| Explore, top level | Double tap | Listening (Explore closes; the cue is used up) |
| Detail | Tap or double tap | Explore, top level, same selection |

Rules:

1. A cue that brings the person's own graph takes the swipe while listening. That is the Recall graph view: the server sends a vault graph with a node for the person before the cue, in place of the weakest node when the graph holds 80. If the page has no vault graph at all, the cue stays in the prompt as before, and the swipe still opens Explore (the ego graph does not need the vault graph; the entrance's first phase then shows only the hub). A cue without the person's graph (a topic, a web profile) has no Explore.
2. Swipe up on Recall does nothing.
3. Explore has no time limit. The 10 s Recall timer stops when Explore opens.
4. Explore keeps listening. The meter stays. A new recall cue waits, as it waits today (up to 60 s). An answer that arrives is held and shows when Explore closes. (Open question for the owner: show a status toast "Answer ready" while it waits.)
5. Hold still saves the meeting, as everywhere in Answers.
6. On `SYSTEM_EXIT_EVENT` or `ABNORMAL_EXIT_EVENT`, Explore ends with the app.

### The exit rule

Explore is "something on show". So a double tap at the top level closes Explore first. The next double tap, at rest with nothing to clear, opens the exit dialog (`shutDownPageContainer(1)`), as today. Inside Detail, a double tap goes back one level and never exits. This is patterns.md, exit rule 2: undo first, then exit.

### The tap hazard

A tap opens Detail. The next tap undoes it at once, so the tap needs no 400 ms delay. If a double tap arrives, it wins (back one level).

## 2. States

| State | Status | Card and body | Hint (0, 255), light 1 | Picture | Moves |
|---|---|---|---|---|---|
| Entrance | `Explore` | The top-level card, at once | Empty until the entrance ends | See "Entrance" | 900 ms, once |
| Many links | `Explore` | Selected link | `Swipe next  ·  Tap open  ·  Double tap close` | Ego graph, selection outlined | Turns slowly |
| One link | `Explore` | That link | `Tap open  ·  Double tap close` | Hub and one node, selected | Turns slowly |
| No links | `Explore` | card1 `No notes link to <First> yet.` (light 3), card2 `Add a link to <First> in a note.` (light 2) | `Double tap close` | Hub and a dotted ring | Nothing moves |
| More than shown | `Explore` | As many links, plus `<n> OF <total> SHOWN` | As many links | The 12 shown | Turns slowly |
| Detail | `Explore` | Prompt: title. Body: 5 lines a page | `Swipe page  ·  Tap back` (one page: `Tap back`) | Still orb | Nothing moves |
| Loading (data not yet on the phone) | `Explore  ·  Loading…` | card1 holds `""` | Empty | Hub only | Nothing moves |
| Load failed | Back to Recall, toast `Links failed  ·  <Name>` (6 s) | | | | |

`<First>` is the first word of the person's name. The Loading and Load failed states are not on the board: the server should send the links with the recall cue, so Explore opens with no wait. Cap Loading at 5 s.

## 3. Layout

The lens is 576 x 288. Values are board alphas; port them with `lv()`. The page is the Answers page as it is (12 containers). Explore adds no container.

### Containers

| Container | Top level | Detail |
|---|---|---|
| status (32, 0) | `Explore`, light 3 | `Explore`, light 3; width stops 8 px before the page squares |
| question (0, 36) | `""` | The link title, light 3, one line, cut with `fitPx` at 440 |
| body (0, 72) | `""` (still takes the input) | 5 lines, light 4, width 440 |
| hint (0, 255) | See states | See states |
| card1 (304, 82) | Link title, light 4, `fitPx` 272 | `""` |
| card2 (304, 109) | One line about the person, light 3, `fitPx` 272 | `""` |
| card3, card4 | `""` | `""` |

### Header

Icon in the Answer form (all lit, still), as in Recall. Status at (32, 0). Level meter at x 484. Clock as always. In Detail, page squares at x = 478 - 10 x pages, y 10 (`pagesX`, `drawPages`).

### The ego graph (top level)

| Part | Value |
|---|---|
| Centre (the person, the hub) | (144, 148) |
| Scale | 96 |
| Pitch | 0.36 |
| Projection | The board's `pr`: k = 3.4 / (3.4 + z) |
| Yaw | `face(sel) + 0.12 rad/s x t` |
| `face(i)` | `0.62 x PI - atan2(x_i, z_i)`: the selected node turns to the front right |
| Node position | Sort the shown links by kind (meeting, project, person, daily note), then by rank. The k-th of n: azimuth `k / n x 2 PI + 0.4`, elevation `[0, 0.72, -0.66][k mod 3]`, radius `0.62 + 0.38 x (1 - strength)`. So a stronger link sits closer to the person |
| Hub | Knockout r 7, filled disc r 4 at 1 |
| Spoke (hub to node) | z < -0.2: 0.45 solid; z < 0.35: 0.3 solid; else 0.22 dotted `[1, 2]` |
| Spoke to the selection | 1, solid |
| Cross link (two shown links that link each other) | Dotted `[1, 2]`: 0.3 if mean z < -0.2, else 0.22 |
| Node mark | 5 x 5 on a cleared 7 x 7. Light by depth: z < -0.3: 0.8; z < 0.4: 0.55; else 0.45. Draw far to near |
| Selected node | Knockout r 11, mark 7 x 7 at 1, ring r 9 at 1. Drawn last |
| Selection label | Micro caps of the title (upper case, 18 characters, trailing space cut), light 1, with the label clear box |
| Label place | Node right of the hub: at node x + 14, if it ends by x 284. Node left of the hub: ending at node x - 14, if it starts at x 1 or more. Else centred on the node, clamped to x 1 to 284: above (node y - 22) when the node is above the hub and that is y 36 or lower, else below (node y + 14); below past y 238 goes above |
| Bounds | Nothing lit above y 36, below y 248, or right of x 286 |

Marks by kind. Shape, not light, tells the kind.

| Kind | Mark (5 x 5; the selection draws it 7 x 7) |
|---|---|
| Meeting | Filled square |
| Project | Triangle: rows 1, 1, 3, 3, 5 px wide (7 x 7: 1, 1, 3, 3, 5, 5, 7) |
| Person | Diamond: rows 1, 3, 5, 3, 1 |
| Daily note | Cross: one 5 px row and one 5 px column, 1 px thick |
| Chat | Ring: the midpoint circle of radius 2 (7 x 7: radius 3), the one open mark, like a voice |
| Note | Three lines: rows 1, 3 and 5, 5 px, 5 px and 3 px wide (7 x 7: four rows, the last 4 px), like lines of text |

ALL LINKS lists the kinds in this order: meetings, projects, people, chats, daily notes, notes. The board shows all six in `answers/explore-kinds`.

The ring round the selection is the one outline on the screen. It is there because a tap opens that link.

### The card (top level)

| Part | Place | Font | Light |
|---|---|---|---|
| Divider | x 294, y 52 to 248, dotted `[1, 3]` | | 0.3 |
| `WITH <NAME>` | (304, 42) | Micro caps; cut with `...` so it ends 12 px before the counter | 0.5 |
| Counter `<i>/<n>` (no links: `0 LINKS`) | Right edge 576, y 42 | Micro caps | 0.5 |
| Kind mark | Centre (306, 67), 5 x 5 | | 1 |
| `<KIND>  ·  <DD MON>` | (314, 64) | Micro caps | 0.6 |
| Title | card1 | Glasses font | 4 |
| About line | card2 | Glasses font | 3 |
| `ALL LINKS` | (304, 146) | Micro caps | 0.5 |
| Kind rows | Mark centre (306, y + 3), text (314, y), y = 160, 172, 184, 196; `<count> <KINDS>` with the right plural; skip a kind with 0 | Micro caps | 0.85 for the selected link's kind, else 0.5 |
| `<shown> OF <total> SHOWN` | (304, last row y + 18) | Micro caps | 0.4; only when total > shown |

The counts in ALL LINKS are of all links, not only the shown ones.

### Detail

| Part | Value |
|---|---|
| Title | question container, light 3 |
| Lines | body, 5 lines a page, light 4, `• ` bullets with a 3-space hang, wrapped at 440 px |
| Page squares | Header, `pagesX(n)`, at most 6 |
| Orb | Centre (510, 112), scale 40, pitch 0.36, yaw frozen at the moment of the tap |
| Orb spokes | Depth light as the ego graph; the selection's spoke 1, solid |
| Orb nodes | As the source orb: 3 x 3 at 0.8, 2 x 2 at 0.55, 1 px at 0.45 |
| Orb hub | Knockout r 4, disc r 2 at 1 |
| Orb selection | Knockout r 5, mark 5 x 5 at 1; no ring (the tap acts on "back", not on the node) |
| Caption | `<KIND>  ·  <DD MON>` centred on x 510, y 170, 0.6; `WITH <NAME>` centred, y 184, 0.4, cut to 18 characters |

### No links

Hub at (144, 148). A dotted ellipse: 120 steps, every third lit, radius 72 x 26, light 0.3. It holds the place where the links would be. Card as in the table above. Nothing moves, so the lens sends nothing after the first frame.

## 4. Gestures

| Level | Tap | Double tap | Swipe down | Swipe up | Hold |
|---|---|---|---|---|---|
| Recall (graph) | As today | As today | Open Explore | Nothing | Save |
| Explore | Open Detail (nothing with no links) | Close Explore | Next link; stays on the last | Previous link; stays on the first | Save |
| Detail | Back | Back | Next page; stays on the last | Previous page; stays on the first | Save |

## 5. Timing and motion

| What | Value |
|---|---|
| Entrance | 900 ms (`ENTRANCE_MS`), time-based, once per open |
| 0 to 35 % | The rest of the vault goes, in the scattered order `((i x 7) mod 13) / 13 < a`, where a runs 0 to 1. The person's node moves to (144, 148), ease-out cubic |
| 35 to 90 % | Spokes grow from the hub in rank order. With b = (e - 0.35) / 0.55, link i (0 to n - 1) grows by `clamp((b - 0.45 x i / (n - 1)) / 0.55, 0, 1)`. A mark shows when its spoke is full. No cross links yet |
| 90 % | The selection (rank 1): ring, knockout, label |
| 100 % | The hint text shows. (Before this, the vault may be lit under y 255) |
| Card text | Changes at the start, in one send |
| State wins | Any gesture in the entrance ends it at once |
| Turn | 0.12 rad/s (Recall turns at 0.22). Proposal: stop the turn after 20 s with no gesture, so a still lens costs nothing |
| Step | The card changes at once. The yaw eases to `face(new)` over 600 ms, smoothstep, the short way round |
| Detail, No links | Still. Frame rate 0 |
| Frame rate | 2 a second while the graph turns or eases (the Recall rate, `lensFps`) |
| Reduced on the board | The board demo `explore-step` steps every 2.2 s through ranks 1 to 5 |

## 6. Data per link

The server builds this from the vault graph when it sends the recall cue, and sends it with the cue (or as one `explore` message right after).

| Field | Type | Use |
|---|---|---|
| `id` | Note path | Opens the right note for Detail |
| `kind` | `meeting`, `project`, `person`, `daily` | Mark and micro caps. Kind comes from the folder, tag or file name (a daily note is a dated file name) |
| `date` | ISO date | `12 NOV` in micro caps. The newest date the note touches the person (meeting date, daily note date, last edit) |
| `title` | Text | card1, the label, the Detail title |
| `about` | Text, one line | card2. What this note says about the person, in a short sentence. The lens cuts it at 272 px; aim for 40 characters |
| `detail` | Lines | Detail pages. Lines of the note that are about the person. At most 6 pages of 5 lines at 440 px; each page under 960 bytes |
| `strength` | 0 to 1 | Rank and distance from the hub. Suggestion: 0.6 x recency + 0.4 x how often the note names the person, both scaled to 0 to 1 |
| `links` | Ids | Cross links between the shown links |

Per person: `name`, the node id, and the total count of links by kind (`meeting`, `project`, `person`, `daily`).

### Privacy

A daily note reaches the lens only through its sentences that name the person (and its open tasks); the rest of the diary never leaves the vault. Those sentences go from your own server (or the in-page engine) to the glasses and nowhere else: they are never sent to Anthropic, and never put in a prompt.

## 7. Limits

| Item | Limit |
|---|---|
| Links shown | 12, ranked by strength, then by date |
| Title on the card | `fitPx` 272 with `…` |
| About line | One line, `fitPx` 272 with `…` |
| Label | 18 characters, micro caps |
| Name after WITH | Cut with `...` to fit before the counter |
| Counts | Up to 999; above, `999+` |
| Detail | 6 pages (the page squares hold 6) |
| Text containers | None added; the page keeps 12 containers, 8 of them text |
| Overlap | No raster pixel under glasses text. The board frames pass this (checked) |

## 8. Copy

| Where | Text |
|---|---|
| Status | `Explore` |
| Hint, many | `Swipe next  ·  Tap open  ·  Double tap close` |
| Hint, one | `Tap open  ·  Double tap close` |
| Hint, none | `Double tap close` |
| Hint, Detail | `Swipe page  ·  Tap back`; one page: `Tap back` |
| Card head | `WITH SARAH CHEN` |
| Kind line | `MEETING  ·  12 NOV`, `PROJECT  ·  10 NOV`, `PERSON  ·  21 OCT`, `DAILY NOTE  ·  15 OCT` |
| Totals | `ALL LINKS`; `4 MEETINGS`, `1 MEETING`, `3 PROJECTS`, `5 PEOPLE`, `1 PERSON`, `7 DAILY NOTES` |
| More | `12 OF 19 SHOWN` |
| None | `No notes link to Sarah yet.` / `Add a link to Sarah in a note.` / `0 LINKS` |
| Loading | Status `Explore  ·  Loading…` |
| Failed | Toast `Links failed  ·  Sarah Chen` |

## 9. Open questions

1. Recall shows no hint, and its graph is lit under the hint row, so a hint there would break the overlap rule. The board shows one option as a proposal on the entrance frame: the Recall status reads `Recall  ·  Swipe to explore`. That changes Recall's status text only, not its picture. It needs the owner's yes, because Recall is signed off.
2. Answers that arrive during Explore: hold them (this spec) or show a toast.
3. Stop the turn after 20 s idle (this spec proposes yes).

## 10. Board sample data

All names on the board are made up: Sarah Chen, Tom Baker, Priya Shah, Lena Ortiz, Alexandra Konstantinidou, Northwind, Atlas. Never put names from a real vault on the board; it is shared by link.
