/**
 * Phosphor, the kit for a new G2 app: one import, `import { … } from "../phosphor"`.
 * The frame is shared, the picture is invented. The kit gives you the materials (tokens), the frame every app
 * wears (the header, the hint row, the intro, the icon) and the plumbing (`createLensApp`). The picture in the
 * lens is yours to invent: start from your BRIEF.md, not from another app's parts. See docs/phosphor/.
 */
export * from "./tokens";
export { Header, headerStatus, type HeaderProps } from "./components/header";
export { HintRow, joinParts, type Hint } from "./components/hintrow";
export { Intro, introParam, playSplash, renderSplash, splashFrame, splashName, type SplashResult, type SplashSpec } from "./components/intro";
export { IconMark, checkIconGrid, drawIcon, renderIcon, type IconGrid, type IconOrder } from "./components/iconmark";
export { checkSlots, createLensApp, type Gesture, type GestureResult, type LensApp, type LensAppSpec } from "./app";

/** The raster and the text tools an app draws and measures with. */
export { Canvas, lv, type Texture } from "../core/pixels";
export { lensCanvas } from "../core/board";
export { clipPx, clockText, fitPx, paginatePx, textWidth, wrapPx } from "../core/text";
export type { Cell } from "../core/hud";
export type { Box } from "../core/box";
/** True in the store build (no server; the page does the work). */
export { STORE } from "../core/build";
