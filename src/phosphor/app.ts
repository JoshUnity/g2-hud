import {
  ImageContainerProperty,
  OsEventTypeList,
  TextContainerUpgrade,
  waitForEvenAppBridge,
  type EvenAppBridge,
  type EvenHubEvent,
} from "@evenrealities/even_hub_sdk";
import { LENS_TILES, lensCanvas, lensTiles } from "../core/board";
import type { Box } from "../core/box";
import { eventTypeOf, onExit } from "../core/events";
import { textProp, type Cell } from "../core/hud";
import type { IconGrid, IconOrder } from "../core/icon";
import { ImagePipe } from "../core/imagepipe";
import { connectServer, type Server } from "../core/net";
import { notePageFailure, openPage } from "../core/page";
import type { Canvas } from "../core/pixels";
import type { ClientMessage, ServerMessage } from "../core/protocol";
import { playSplash } from "../core/splash";
import { fitBytes } from "../core/text";
import { MAX_CONTAINERS, Z_TEXT } from "./tokens";

/**
 * The app shell: everything each `src/<app>/main.ts` repeats, in one call. It waits for the bridge, listens for
 * the exit from the start, plays the intro, opens one page (the 4 lens tiles and your text slots), sends the
 * raster through one image pipe, keeps the text slots current, routes gestures and shuts everything down on exit.
 * It draws nothing itself: your `render` draws the whole lens.
 */

/** The gestures of the glasses. A swipe down is `SCROLL_BOTTOM_EVENT`, a swipe up `SCROLL_TOP_EVENT`. */
export type Gesture = "tap" | "doubleTap" | "hold" | "release" | "swipeUp" | "swipeDown";

/**
 * What a gesture handler did. "handled": it changed something. "exit": open the system exit dialog.
 * Nothing (undefined): it had nothing to do. For a double tap, nothing also opens the exit dialog.
 */
export type GestureResult = "handled" | "exit" | void;

export type LensAppSpec<S extends string> = {
  /** The app's name in mixed case, for the intro. */
  name: string;
  /** The 12 x 12 icon grid and the intro's cell order (`ICON` and `ORDER` in src/<app>/icon.ts). */
  icon: IconGrid;
  order: IconOrder;
  /** The text slots, by name. Ids must be unique and above 4 (1 to 4 are the lens tiles). */
  slots: Record<S, Box>;
  /** The one slot that takes the input. Every page has exactly one. */
  capture: S;
  /** The text of every slot right now. Called on each refresh; only changed slots are sent. */
  texts: () => Record<S, Cell>;
  /** Draws the whole lens at time `t` (seconds) onto a fresh `lensCanvas()`. Draw the frame with `Header`. */
  render: (canvas: Canvas, t: number) => void;
  /** Frames a second the lens wants now. 0: only when the picture changes (it is checked every 2 s). */
  fps: () => number;
  /** Gesture handlers. Each one is followed by a refresh. */
  gestures?: Partial<Record<Gesture, () => GestureResult>>;
  /** The app came back to the foreground (re-arm the mic or the location here). */
  onForeground?: () => void;
  /** A system menu opened: drop a hold, cancel a pending action. It fires on menu open and close. */
  onBackground?: () => void;
  /** Every raw event, before the gestures: for audio frames and menu items. */
  onEvent?: (event: EvenHubEvent) => void;
  /** The server (sideload) or the in-page engine (store build), through `connectServer`. Leave it out for none. */
  server?: { app: string; onMessage: (message: ServerMessage) => void; onConnected?: (connected: boolean) => void };
  /** Called once when the app shuts down, after the shell has stopped. */
  onStop?: () => void;
  /** How often the text slots are checked again, in ms: a failed send is retried then. 1000 by default. */
  tickMs?: number;
  /** Gets the bridge. `waitForEvenAppBridge` by default. */
  bridge?: () => Promise<EvenAppBridge>;
};

export type LensApp = {
  /** Sends changed text and redraws the lens soon. Call it after every change of state. */
  refresh: () => void;
  /** Sends a message to the server or engine; dropped when there is none or it is not open. */
  send: (message: ClientMessage) => void;
  /** Shuts the app down, as a system exit does. Safe to call twice. */
  stop: () => void;
  /** True once the app has shut down. */
  stopped: () => boolean;
  /** Resolves true when the page is live, false when the app stopped first. */
  ready: Promise<boolean>;
};

const GESTURES: Partial<Record<OsEventTypeList, Gesture>> = {
  [OsEventTypeList.CLICK_EVENT]: "tap",
  [OsEventTypeList.DOUBLE_CLICK_EVENT]: "doubleTap",
  [OsEventTypeList.LONG_PRESS_EVENT]: "hold",
  [OsEventTypeList.LONG_PRESS_RELEASE_EVENT]: "release",
  [OsEventTypeList.SCROLL_TOP_EVENT]: "swipeUp",
  [OsEventTypeList.SCROLL_BOTTOM_EVENT]: "swipeDown",
};

/** Throws when the slots break a page rule: one capture slot, unique ids above the tiles, at most 12 containers. */
export function checkSlots<S extends string>(slots: Record<S, Box>, capture: S): void {
  const boxes = Object.values<Box>(slots);
  if (!(capture in slots)) throw new Error(`The capture slot "${capture}" is not one of the slots.`);
  const ids = boxes.map((b) => b.id);
  if (new Set(ids).size !== ids.length) throw new Error(`Text slot ids must be unique: ${ids.join(", ")}.`);
  const tile = boxes.find((b) => LENS_TILES.some((t) => t.id === b.id));
  if (tile) throw new Error(`Text slot "${tile.name}" uses id ${tile.id}; ids 1 to 4 are the lens tiles.`);
  if (LENS_TILES.length + boxes.length > MAX_CONTAINERS) throw new Error(`A page holds at most ${MAX_CONTAINERS} containers.`);
}

/** Starts the app. Returns at once; the page opens in the background (see `ready`). */
export function createLensApp<S extends string>(spec: LensAppSpec<S>): LensApp {
  checkSlots(spec.slots, spec.capture);
  const names = Object.keys(spec.slots) as S[];
  const shown = new Map<string, string>();
  let bridge: EvenAppBridge | null = null;
  let pipe: ImagePipe | null = null;
  let server: Server | null = null;
  let stopped = false;
  let offExit: (() => void) | null = null;
  let stopPage: (() => void) | null = null;

  /** Sends each slot whose text or light changed; a failed send is forgotten, so the next check sends it again. */
  async function renderText(): Promise<void> {
    if (!bridge) return;
    const texts = spec.texts();
    for (const name of names) {
      // A system exit clears `bridge` while an earlier slot is in flight: send nothing more.
      if (!bridge) return;
      const box = spec.slots[name];
      const cell = texts[name];
      const key = `${cell.color}|${cell.content}`;
      if (shown.get(box.name) === key) continue;
      // Marked before the send, so overlapping refreshes do not send it twice.
      shown.set(box.name, key);
      let ok = false;
      try {
        ok = await bridge.textContainerUpgrade(
          new TextContainerUpgrade({ containerID: box.id, containerName: box.name, content: fitBytes(cell.content), textColor: cell.color }),
        );
      } catch {
        ok = false;
      } finally {
        if (!ok && shown.get(box.name) === key) shown.delete(box.name);
      }
    }
  }

  const refresh = (): void => {
    pipe?.poke();
    void renderText();
  };

  /** The app is closing. The WebView can outlive this, so release everything here. Safe before the page exists. */
  function shutdown(): void {
    if (stopped) return;
    stopped = true;
    bridge = null;
    offExit?.();
    offExit = null;
    stopPage?.();
    stopPage = null;
    server?.close();
    server = null;
    spec.onStop?.();
  }

  function onEvent(event: EvenHubEvent): void {
    spec.onEvent?.(event);
    const type = eventTypeOf(event);
    if (type === OsEventTypeList.ABNORMAL_EXIT_EVENT || type === OsEventTypeList.SYSTEM_EXIT_EVENT) return shutdown();
    if (type === OsEventTypeList.FOREGROUND_ENTER_EVENT) return void spec.onForeground?.();
    if (type === OsEventTypeList.FOREGROUND_EXIT_EVENT) return void spec.onBackground?.();
    const gesture = type === undefined ? undefined : GESTURES[type];
    if (!gesture) return;
    const result = spec.gestures?.[gesture]?.();
    // The store rule: the root page offers the system exit dialog. A double tap with nothing to undo opens it
    // (mode 1; mode 0 is not accepted), and so does any handler that asks for it.
    if (result === "exit" || (gesture === "doubleTap" && result !== "handled")) return void bridge?.shutDownPageContainer(1);
    refresh();
  }

  async function start(): Promise<boolean> {
    if (spec.server) {
      const { app, onMessage, onConnected } = spec.server;
      server = connectServer(onMessage, (connected) => onConnected?.(connected), app);
    }
    const host = await (spec.bridge ?? waitForEvenAppBridge)();
    // From now on, so an exit during the intro or while the page is built is not lost.
    offExit = onExit(host, shutdown);
    if (stopped) return false;
    // The intro owns the lens first. Nothing else is sent to the glasses until it returns.
    const intro = await playSplash(host, { name: spec.name, icon: spec.icon, order: spec.order });
    if (intro.exited || stopped) {
      shutdown();
      return false;
    }
    // After the intro, so data that arrived during it is on the first page.
    const initial = spec.texts();
    const ok = await openPage(
      host,
      {
        containerTotalNum: LENS_TILES.length + names.length,
        // Images behind, text in front: every container sets zOrderIndex.
        imageObject: LENS_TILES.map(
          (b, i) => new ImageContainerProperty({ xPosition: b.x, yPosition: b.y, width: b.width, height: b.height, containerID: b.id, containerName: b.name, zOrderIndex: i + 1 }),
        ),
        textObject: names.map((name, i) =>
          textProp(spec.slots[name], initial[name], { isEventCapture: name === spec.capture ? 1 : 0, zOrderIndex: Z_TEXT + i }),
        ),
      },
      intro.startedUp,
    );
    // On failure, carry on: after a reload the host still holds the old page (with unknown text).
    if (ok) for (const name of names) shown.set(spec.slots[name].name, `${initial[name].color}|${initial[name].content}`);
    else if (typeof document !== "undefined") notePageFailure();
    // The host closed the app while the page was being built.
    if (stopped) return false;
    bridge = host;
    const unsubscribe = host.onEvenHubEvent(onEvent);
    const images = new ImagePipe(host);
    pipe = images;
    images.set(
      lensTiles((t) => {
        const canvas = lensCanvas();
        spec.render(canvas, t);
        return canvas.pixels;
      }, spec.fps),
    );
    void images.run();
    void renderText();
    const tick = setInterval(() => void renderText(), spec.tickMs ?? 1000);
    stopPage = () => {
      unsubscribe();
      images.stop();
      clearInterval(tick);
    };
    return true;
  }

  const ready = start().catch((error: unknown) => {
    shutdown();
    throw error;
  });

  return {
    refresh,
    send: (message) => server?.send(message),
    stop: shutdown,
    stopped: () => stopped,
    ready,
  };
}
