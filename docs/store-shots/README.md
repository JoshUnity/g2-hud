# Store listing screenshots

Three screenshots for each app, 576 x 288, taken with the Even simulator (`/api/screenshot/glasses`).
Each one shows what the **store build** puts on the glasses: no server, no shell, no local model.

The scenes are `store-*` demo scenes in `src/<app>/demo.ts`. Their data was recorded from the real store engine
(`src/store/*`) run against pretend services, so the texts are the ones the store build makes. Open a URL below on the
dev server (`npm run dev:web`) in the simulator to get the same screen. The simulator keys (`down`) were sent with
`POST /api/input`, as a swipe on the glasses would.

| App | File | What it shows | Demo URL (after `http://localhost:5173`) |
| --- | --- | --- | --- |
| Answers | `answers/1.png` | An answer to a question, in three short lines. | `/apps/answers/?demo=store-answer&intro=0&load=off` |
| Answers | `answers/2.png` | The recall card for a person from the notes (role, last meeting, open item). | `/apps/answers/?demo=store-recall&intro=0&load=off` |
| Answers | `answers/3.png` | An answer with the two notes it came from, lit in the notes graph. | `/apps/answers/?demo=store-notes&intro=0&load=off` |
| Around | `around/1.png` | The live map with four incidents. The list shows the two that matter most. | `/apps/around/?demo=store-live&intro=0&load=off` |
| Around | `around/2.png` | A quiet map: no incidents, four aircraft. | `/apps/around/?demo=store-quiet&intro=0&load=off` |
| Around | `around/3.png` | The map with traffic data only (no flight key): two road closures listed. | `/apps/around/?demo=store-traffic&intro=0&load=off` |
| Sky | `sky/1.png` | The live radar, nearest aircraft, the next three, and the provider in the footer. | `/apps/sky/?demo=store-live&intro=0&load=off` |
| Sky | `sky/2.png` | The same sky with one aircraft in an emergency (squawk 7700). | `/apps/sky/?demo=store-emergency&intro=0&load=off` |
| Sky | `sky/3.png` | A busy sky at cruise height: five aircraft, the nearest 11 km away. | `/apps/sky/?demo=store-cruise&intro=0&load=off` |
| Code | `code/1.png` | A task at work: reads, an edit and its approval in the log, and the files graph. | `/apps/code/?demo=store-working&intro=0&load=off` |
| Code | `code/2.png` | The approval for an `edit_file` change: the old and new line (page 3 of 3, after two swipes down). | `/apps/code/?demo=store-approval&intro=0&load=off`, then two `down` inputs |
| Code | `code/3.png` | The finished task: the summary and the link of the pull request. | `/apps/code/?demo=store-done&intro=0&load=off` |
| HackOS | `hackos/1.png` | An answer that is streaming in, with the hosted model named at the bottom. | `/apps/hackos/?demo=store-answering&intro=0&load=off` |
| HackOS | `hackos/2.png` | The finished answer with its time and token count. | `/apps/hackos/?demo=store-done&intro=0&load=off` |
| HackOS | `hackos/3.png` | The model is thinking about the question, with the timer. | `/apps/hackos/?demo=store-thinking&intro=0&load=off` |

## Notes

- The sample content is made up: the repository `acme/website`, the people and projects of the notes, the callsigns and
  the town (`Harbour Quarter`).
- Sky and Around show a frozen clock (18:16). HackOS shows the real time of the machine.
- HackOS shows `claude-sonnet-5-5`, the default model for Anthropic. There are no speed bars: Anthropic reports no token
  count while it streams.
- Around lists only incidents of severity 2 and 3 (the page's rule). The other incidents show on the map only.
- A hidden capture: `scripts/shots.mjs` has the same flow. The data files are not scripts: to record the scenes again,
  run the store engines with the fakes of `test/storekit.ts`, `test/codeworld.ts` and `test/answerskit.ts`.
