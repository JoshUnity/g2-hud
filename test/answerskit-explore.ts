import { expect } from "vitest";
import { boardVault, scene } from "../src/answers/demo";
import { acceptCue, exploreDetail, exploreGesture, initialState, stepCue, type ExploreResult, type HudState } from "../src/answers/view";

/** Recall · Explore's demo scenes replayed through the page's own reducers, for the board and overlap tests. */

export const NOW = 1_700_000_000_000;
const vault = boardVault();
/** The wall clock (ms) at board time `t` (seconds). */
export const wall = (t: number): number => NOW + Math.round(t * 1000);

/** The state after the scene's inputs up to board time `T`, fed the way main.ts feeds them. */
export function replay(name: string, T: number): HudState {
  const sc = scene(name, NOW);
  if (!sc.script) throw new Error(`${name} is not a scripted scene`);
  let state: HudState = { ...initialState(), ...sc.state, vault };
  // main.ts moves the cue on (draws it, drops it) every time it builds the text.
  const step = (t: number): void => {
    state = { ...state, cue: stepCue(state, wall(t)).cue };
  };
  const apply = (result: ExploreResult | null): void => {
    expect(result, `${name}: the input is Explore's`).not.toBeNull();
    state = { ...state, ...result!.state };
  };
  for (const input of sc.script.inputs(-Infinity, T)) {
    step(input.at);
    if (input.message?.type === "recall") state = { ...state, cue: acceptCue(state.cue, input.message, wall(input.at)) };
    else if (input.message?.type === "recall_detail") apply(exploreDetail(state, input.message, input.at));
    if (input.gesture) apply(exploreGesture(state, input.gesture, input.at, wall(input.at)));
    step(input.at);
  }
  step(T);
  return state;
}

