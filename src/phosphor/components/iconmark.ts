/**
 * The app icon: one 12 x 12 grid used as the store icon, the animated header mark and the intro mark
 * (src/core/icon.ts, DESIGN.md "Icons"). `IconMark` animates a header icon in its own image container;
 * with `createLensApp` the icon is drawn by `Header` in the lens raster instead.
 */
export { ICON_CELLS, IconMark, checkIconGrid, drawIcon, renderIcon, type IconGrid, type IconOrder } from "../../core/icon";
