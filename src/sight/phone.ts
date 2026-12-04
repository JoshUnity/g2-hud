import { LENS } from "../core/board";
import { ICON } from "./icon";
import { LEVELS, RETICLES, RETICLE_SIZE, renderReticle, statusText, type SightState } from "./reticles";

/**
 * The phone page of Sight, built like the set-up screens of the other apps (src/store/setup): a centred title,
 * the black lens card, a status card, then groups. A pick here goes through the same path as a swipe on the
 * glasses. Styles are in sight.css.
 */

export type Link = "connecting" | "glasses" | "failed" | "closed";

export type Phone = {
  /** Shows a state that changed (from the glasses or the phone). */
  update(state: SightState): void;
  setLink(link: Link): void;
};

type Options = {
  initial: SightState;
  /** Applies a state the user picked on the phone. */
  pick: (state: SightState) => void;
  /** The full 576 x 288 lens for a state, as logical grey levels. */
  lens: (state: SightState) => Uint8Array;
};

/** The lens ink: the G2's green. Matches --lens-ink in sight.css. */
const INK = [92, 255, 128] as const;
const TOAST_MS = 4000;
/** The clock in the lens picture is redrawn this often. */
const CLOCK_MS = 15_000;

type Kind = "idle" | "starting" | "live" | "problem";

/** The status card for each link: one word of state and one sentence. */
function stateFor(link: Link | null, s: SightState): { kind: Kind; word: string; head: string } {
  if (link === "glasses") return { kind: "live", word: "Live", head: `${label(s)} on the lens` };
  if (link === "connecting") return { kind: "starting", word: "Starting", head: "Opening on the glasses…" };
  if (link === "failed") return { kind: "problem", word: "Problem", head: "The glasses page did not open. Close Sight on the glasses and open it again." };
  if (link === "closed") return { kind: "idle", word: "Closed", head: "Sight is closed on the glasses." };
  return { kind: "idle", word: "Not on the glasses", head: "Open Sight from the Even app to see it on your lens." };
}

const label = (s: SightState): string => `${RETICLES[s.shape]?.name ?? ""}, ${LEVELS[s.level]?.name.toLowerCase() ?? ""} light`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** A canvas that is only a picture: screen readers skip it, the words next to it say the same. */
function picture(cls: string, width: number, height: number): HTMLCanvasElement {
  const canvas = el("canvas", cls);
  canvas.width = width;
  canvas.height = height;
  canvas.setAttribute("aria-hidden", "true");
  return canvas;
}

/** Paints grey levels as green light with that alpha, on a transparent canvas. */
function paint(canvas: HTMLCanvasElement, pixels: Uint8Array, width: number, height: number): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const image = ctx.createImageData(width, height);
  for (let i = 0; i < pixels.length; i++) {
    image.data[i * 4] = INK[0];
    image.data[i * 4 + 1] = INK[1];
    image.data[i * 4 + 2] = INK[2];
    image.data[i * 4 + 3] = pixels[i] ?? 0;
  }
  ctx.putImageData(image, 0, 0);
}

/** The 12 x 12 logo, each cell a 2 x 2 block. */
function logo(): HTMLCanvasElement {
  const canvas = picture("mark", 24, 24);
  const pixels = new Uint8Array(24 * 24);
  ICON.forEach((row, y) =>
    [...row].forEach((c, x) => {
      if (c !== "#") return;
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) pixels[(y * 2 + dy) * 24 + x * 2 + dx] = 255;
    }),
  );
  paint(canvas, pixels, 24, 24);
  return canvas;
}

/** A group: a small title, then its content. */
function group(title: string, id: string, content: HTMLElement): HTMLElement {
  const section = el("section", "group rise");
  const head = el("h2", "group-title", title);
  head.id = id;
  content.setAttribute("aria-labelledby", id);
  section.append(head, content);
  return section;
}

export function mountPhone(root: HTMLElement, options: Options): Phone {
  let state = options.initial;
  let link: Link | null = null;
  root.replaceChildren();

  const bar = el("header", "bar");
  bar.append(el("h1", undefined, "Sight"));

  // The lens card: the mark, what the glasses show, and a picture of the lens.
  const lens = el("section", "lens rise");
  lens.setAttribute("aria-label", "Your lens");
  const lensTop = el("div", "lens-top");
  const lensText = el("div", "lens-text");
  const lensLine = el("p", "lens-line");
  lensText.append(el("p", "lens-over", "On your lens"), lensLine);
  lensTop.append(logo(), lensText);
  const glass = el("div", "glass");
  const lensPixels = picture("glass-pixels", LENS.width, LENS.height);
  const glassStatus = el("span", "glass-status");
  glassStatus.setAttribute("aria-hidden", "true");
  glass.append(lensPixels, glassStatus);
  lens.append(lensTop, glass);

  // The status card.
  const card = el("section", "state rise");
  card.setAttribute("aria-live", "polite");
  const kind = el("p", "state-kind");
  const kindWord = el("span");
  kind.append(el("span", "dot"), kindWord);
  const head = el("p", "state-head");
  card.append(kind, head);

  // Reticle: tiles, the chosen one black.
  const tiles = el("div", "opts");
  tiles.setAttribute("role", "group");
  const shapeButtons = RETICLES.map((r, i) => {
    const button = el("button", "opt");
    button.type = "button";
    const thumb = picture("thumb", RETICLE_SIZE, RETICLE_SIZE);
    paint(thumb, renderReticle(i, 255), RETICLE_SIZE, RETICLE_SIZE);
    button.append(thumb, el("span", "opt-name", r.name));
    button.addEventListener("click", () => choose({ ...state, shape: i }));
    tiles.append(button);
    return button;
  });

  // Light: a segmented control with a sliding thumb.
  const seg = el("div", "seg");
  seg.setAttribute("role", "group");
  seg.style.setProperty("--count", String(LEVELS.length));
  const thumb = el("span", "seg-thumb");
  thumb.setAttribute("aria-hidden", "true");
  seg.append(thumb);
  const levelButtons = LEVELS.map((level, i) => {
    const button = el("button", "seg-btn", level.name);
    button.type = "button";
    button.addEventListener("click", () => choose({ ...state, level: i }));
    seg.append(button);
    return button;
  });

  // The gestures on the glasses: a white list of rows.
  const list = el("div", "list");
  list.setAttribute("role", "list");
  for (const [gesture, action] of [
    ["Swipe", "Next or previous reticle"],
    ["Tap", "Change the light"],
    ["Double tap", "Close Sight"],
  ] as const) {
    const row = el("div", "row");
    row.setAttribute("role", "listitem");
    row.append(el("span", "row-title", gesture), el("span", "row-value", action));
    list.append(row);
  }

  const groups = el("div", "groups");
  groups.append(group("Reticle", "reticle-title", tiles), group("Light", "light-title", seg), group("On the glasses", "gesture-title", list));

  // A toast confirms a pick made here, with Undo.
  const toasts = el("div", "toasts");
  toasts.setAttribute("aria-live", "polite");
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  function hideToast(): void {
    clearTimeout(toastTimer);
    toasts.replaceChildren();
  }
  function showToast(text: string, undoTo: SightState): void {
    hideToast();
    const toast = el("div", "toast");
    toast.setAttribute("role", "status");
    const undo = el("button", "btn-text", "Undo");
    undo.type = "button";
    undo.addEventListener("click", () => {
      options.pick(undoTo);
      hideToast();
    });
    toast.append(el("span", "toast-text", text), undo);
    toasts.append(toast);
    toastTimer = setTimeout(hideToast, TOAST_MS);
  }

  const page = el("div", "setup");
  page.append(bar, lens, card, groups);
  root.append(page, toasts);
  // The entrance: each block rises in turn.
  root.querySelectorAll<HTMLElement>(".rise").forEach((node, i) => node.style.setProperty("--i", String(i)));

  function choose(next: SightState): void {
    if (next.shape === state.shape && next.level === state.level) return;
    const before = state;
    options.pick(next);
    const name = next.shape !== before.shape ? RETICLES[next.shape]?.name ?? "" : `${LEVELS[next.level]?.name ?? ""} light`;
    showToast(link === "glasses" ? `${name} on the lens` : `${name} set`, before);
  }

  function render(): void {
    paint(lensPixels, options.lens(state), LENS.width, LENS.height);
    glassStatus.textContent = statusText(state);
    lensLine.textContent = `${RETICLES[state.shape]?.name ?? ""}  ·  ${LEVELS[state.level]?.name ?? ""} light`;
    const s = stateFor(link, state);
    card.dataset.kind = s.kind;
    kindWord.textContent = s.word;
    head.textContent = s.head;
    card.classList.toggle("is-long", s.head.length > 48);
    shapeButtons.forEach((b, i) => b.setAttribute("aria-pressed", String(i === state.shape)));
    levelButtons.forEach((b, i) => b.setAttribute("aria-pressed", String(i === state.level)));
    seg.style.setProperty("--at", String(state.level));
  }

  render();
  // The clock in the lens picture.
  setInterval(render, CLOCK_MS);

  return {
    update(next) {
      state = next;
      render();
    },
    setLink(next) {
      link = next;
      render();
    },
  };
}
