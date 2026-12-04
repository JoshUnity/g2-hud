import {
  ImageContainerProperty,
  OsEventTypeList,
  TextContainerUpgrade,
  waitForEvenAppBridge,
  type EvenAppBridge,
  type EvenHubEvent,
} from "@evenrealities/even_hub_sdk";
import type { Box } from "../core/box";
import { LENS } from "../core/board";
import { calibrate } from "../core/calibrate";
import { eventTypeOf, onExit } from "../core/events";
import { LIGHT, textProp } from "../core/hud";
import { ImagePipe } from "../core/imagepipe";
import { notePageFailure, openPage } from "../core/page";
import { playSplash } from "../core/splash";
import { LINE, clockText, fitBytes } from "../core/text";
import { tiled } from "../core/tiles";
import { ICON, ORDER } from "./icon";
import { mountPhone, type Phone } from "./phone";
import { HEADER_TILES, OPEN_MS, RETICLE_BOX, openingValue, renderLens } from "./render";
import { LEVELS, parseState, renderReticle, statusText, stepLevel, stepShape, type SightState } from "./reticles";

/**
 * Sight: a reflex sight on the lens. One reticle at the centre, in one of eight shapes and three light levels.
 * It needs no server and no network. Swipe for the shape, tap for the light; the phone page picks them too.
 */

const STATUS: Box = { id: 4, name: "status", x: 32, y: 0, width: 440, height: LINE };
const HINT: Box = { id: 5, name: "hint", x: 0, y: 288 - LINE, width: 576, height: LINE };
const HINT_TEXT = "Swipe shape  ·  Tap light  ·  Double tap exit";
/** The hint shows this long after the page opens, then the lens is clear apart from the header and the reticle. */
const HINT_MS = 6000;
/** The opening steps the light up 3 times in OPEN_MS: 5 frames a second for one 144 x 144 image. */
const OPEN_FPS = 5;
const STORE_KEY = "g2hud.sight";

const loadOff = new URLSearchParams(location.search).get("load") === "off";

function readSaved(): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(STORE_KEY);
  } catch {
    return null;
  }
}

function save(state: SightState): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch {
    // Private mode or a full store: the choice still works until the app closes.
  }
}

let state: SightState = parseState(readSaved());
let bridge: EvenAppBridge | null = null;
let pipe: ImagePipe | null = null;
let phone: Phone | null = null;
const shown = new Map<string, string>();
let hintUntil = 0;
let openAt: number | null = null;
let stopped = false;
let offExit: (() => void) | null = null;
let stopPage: (() => void) | null = null;

/** Opening progress, 0 to 1; 1 is the normal picture. */
function opening(): number {
  if (loadOff || openAt === null) return 1;
  return Math.min(1, (performance.now() - openAt) / OPEN_MS);
}

const reticleValue = (): number => openingValue(opening(), LEVELS[state.level]?.value ?? 255);

function texts(): [Box, string, number][] {
  return [
    [STATUS, statusText(state), LIGHT.near],
    [HINT, performance.now() < hintUntil ? HINT_TEXT : "", LIGHT.secondary],
  ];
}

async function renderText(): Promise<void> {
  if (!bridge) return;
  for (const [box, content, color] of texts()) {
    if (!bridge) return;
    const key = `${color}|${content}`;
    if (shown.get(box.name) === key) continue;
    shown.set(box.name, key);
    let ok = false;
    try {
      ok = await bridge.textContainerUpgrade(
        new TextContainerUpgrade({ containerID: box.id, containerName: box.name, content: fitBytes(content), textColor: color }),
      );
    } finally {
      if (!ok && shown.get(box.name) === key) shown.delete(box.name);
    }
  }
}

/** One path for every change, from the glasses or the phone. */
function setState(next: SightState): void {
  state = next;
  save(state);
  pipe?.poke(RETICLE_BOX.name);
  void renderText();
  phone?.update(state);
}

function shutdown(): void {
  if (stopped) return;
  stopped = true;
  bridge = null;
  offExit?.();
  offExit = null;
  stopPage?.();
  stopPage = null;
  phone?.setLink("closed");
}

function onEvent(event: EvenHubEvent): void {
  const type = eventTypeOf(event);
  if (type === OsEventTypeList.ABNORMAL_EXIT_EVENT || type === OsEventTypeList.SYSTEM_EXIT_EVENT) return shutdown();
  // Double tap: the system exit dialog (the root page must offer it).
  if (type === OsEventTypeList.DOUBLE_CLICK_EVENT) return void bridge?.shutDownPageContainer(1);
  if (type === OsEventTypeList.SCROLL_BOTTOM_EVENT) setState(stepShape(state, 1));
  else if (type === OsEventTypeList.SCROLL_TOP_EVENT) setState(stepShape(state, -1));
  else if (type === OsEventTypeList.CLICK_EVENT) setState(stepLevel(state));
}

async function start(): Promise<void> {
  const root = typeof document === "undefined" ? null : document.getElementById("app");
  if (root) {
    phone = mountPhone(root, {
      initial: state,
      pick: setState,
      lens: (s) => renderLens(clockText(new Date()), { shape: s.shape, value: LEVELS[s.level]?.value ?? 255 }),
    });
  }
  const host = await waitForEvenAppBridge();
  offExit = onExit(host, shutdown);
  if (stopped) return;
  phone?.setLink("connecting");
  const intro = await playSplash(host, { name: "Sight", icon: ICON, order: ORDER });
  if (intro.exited || stopped) return shutdown();
  hintUntil = performance.now() + HINT_MS;
  const initial = texts();
  const images = [...HEADER_TILES, RETICLE_BOX];
  const ok = await openPage(
    host,
    {
      containerTotalNum: images.length + initial.length,
      imageObject: images.map(
        (b, i) => new ImageContainerProperty({ xPosition: b.x, yPosition: b.y, width: b.width, height: b.height, containerID: b.id, containerName: b.name, zOrderIndex: i + 1 }),
      ),
      textObject: initial.map(([b, content, color], i) => textProp(b, { content, color }, { isEventCapture: b === HINT ? 1 : 0, zOrderIndex: 10 + i })),
    },
    intro.startedUp,
  );
  if (ok) for (const [b, content, color] of initial) shown.set(b.name, `${color}|${content}`);
  // The phone page says it in its status pill; without that page, the shared note does.
  else if (phone) phone.setLink("failed");
  else notePageFailure();
  if (stopped) return;
  bridge = host;
  if (ok) phone?.setLink("glasses");
  const unsubscribe = bridge.onEvenHubEvent(onEvent);
  const lensPipe = new ImagePipe(bridge);
  pipe = lensPipe;
  openAt = performance.now();
  lensPipe.set([
    // The header changes once a minute (the clock): a still picture asks for no frames.
    ...tiled(HEADER_TILES, LENS, () => calibrate(renderLens(clockText(new Date()))), () => 0),
    {
      box: RETICLE_BOX,
      fps: () => (opening() < 1 ? OPEN_FPS : 0),
      render: () => calibrate(renderReticle(state.shape, reticleValue())),
    },
  ]);
  void lensPipe.run();
  void renderText();
  // Clears the hint when its time is up.
  const tick = setInterval(() => void renderText(), 1000);
  stopPage = () => {
    unsubscribe();
    lensPipe.stop();
    clearInterval(tick);
  };
}

void start();
