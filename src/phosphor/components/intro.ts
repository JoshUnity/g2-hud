import { introParam, playSplash, renderSplash, splashFrame, splashName, type SplashResult, type SplashSpec } from "../../core/splash";

export { introParam, playSplash, renderSplash, splashFrame, splashName };
export type { SplashResult, SplashSpec };

/**
 * The launch intro every app shares (src/core/splash.ts): the icon draws on as a dot-matrix mark, the name types
 * in under it, the mark pulses and goes dark, 1600 ms. `?intro=0` skips it, `?intro=<ms>` freezes it.
 * `createLensApp` plays it for you; `Intro.render` draws one 96 x 96 frame for a test or a contact sheet.
 */
export const Intro = { play: playSplash, render: renderSplash, frame: splashFrame, name: splashName, param: introParam } as const;
