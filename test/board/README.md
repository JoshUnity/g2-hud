`hud.cjs` is the approved board's drawing engine, copied verbatim on 2026-11-25 and again on 2026-12-04 (the Answers explore screens added, then the chat and note marks and `explore-kinds`; every older screen unchanged). Never edit it.
Tests compare the build with it, pixel for pixel (`reference.ts`, `compare.ts`).
To see a frame, call `writeDiffPng` from `compare.ts`; the glasses font is not the board's font, so text is compared as data. A black box the engine draws over a text line wipes that line from the recorded text.
