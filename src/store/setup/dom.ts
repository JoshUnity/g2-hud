/**
 * Small DOM parts for the set-up screen: plain TypeScript, no framework. Every pressable part has the five
 * states (rest, hover, pressed, focus-visible, disabled) in setup.css; the code here sets the classes and ARIA.
 */

import { icon, type IconName } from "./icons";

type Child = Node | string | null | undefined | false;
type Attrs = Record<string, string | boolean | number | undefined> & { class?: string };

/** `h("div", { class: "card" }, child, "text")`. Attributes set to false or undefined are left off. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    node.setAttribute(name, value === true ? "" : String(value));
  }
  for (const child of children) if (child) node.append(child);
  return node;
}

/** An element to put behind or beside a thing; hidden from screen readers. */
export const decor = (cls: string): HTMLSpanElement => h("span", { class: cls, "aria-hidden": "true" });

export type Btn = { el: HTMLButtonElement; label(text: string): void; busy(on: boolean): void; disable(on: boolean): void };

/**
 * A button with a centred label. "primary" is black, "quiet" is white, "danger" is a plain red text action and
 * "text" a plain text action. Busy shows a spinner inside, disables the button and keeps its width: the label
 * stays in place (hidden), so the button does not shrink.
 */
export function button(label: string, kind: "primary" | "quiet" | "danger" | "text", onClick: () => void, extra: Attrs = {}): Btn {
  const labelEl = h("span", { class: "btn-label" }, label);
  const el = h("button", { type: "button", class: `btn btn-${kind}`, ...extra }, labelEl, decor("btn-spin"));
  let busy = false;
  let off = false;
  const sync = (): void => {
    el.disabled = busy || off;
    el.classList.toggle("is-busy", busy);
    if (busy) el.setAttribute("aria-busy", "true");
    else el.removeAttribute("aria-busy");
  };
  el.addEventListener("click", () => {
    if (!el.disabled) onClick();
  });
  return {
    el,
    label(text) {
      labelEl.textContent = text;
    },
    busy(on) {
      busy = on;
      sync();
    },
    disable(on) {
      off = on;
      sync();
    },
  };
}

/** A square button that holds only an icon (the eye). It needs a name for screen readers. */
export function iconButton(name: IconName, label: string, onClick: () => void, extra: Attrs = {}): HTMLButtonElement {
  const el = h("button", { type: "button", class: "icon-btn", "aria-label": label, ...extra }, icon(name));
  el.addEventListener("click", onClick);
  return el;
}

export type Segmented = { el: HTMLElement; set(value: string): void };

/**
 * A segmented control with a thumb that slides to the chosen option (transform and width). Each option is a
 * button with aria-pressed, inside a labelled group.
 */
export function segmented(label: string, options: readonly { value: string; label: string }[], value: string, onChange: (value: string) => void): Segmented {
  const thumb = decor("seg-thumb");
  const buttons = options.map((o) => h("button", { type: "button", class: "seg-btn", "data-value": o.value, "aria-pressed": "false" }, o.label));
  const el = h("div", { class: "seg", role: "group", "aria-label": label }, thumb, ...buttons);
  let current = value;
  const place = (): void => {
    const active = buttons.find((b) => b.dataset.value === current);
    for (const b of buttons) b.setAttribute("aria-pressed", String(b === active));
    if (!active || active.offsetWidth === 0) return;
    thumb.style.width = `${active.offsetWidth}px`;
    thumb.style.transform = `translateX(${active.offsetLeft}px)`;
    thumb.classList.add("is-placed");
  };
  for (const b of buttons) {
    b.addEventListener("click", () => {
      if (b.dataset.value === current) return;
      current = b.dataset.value!;
      place();
      onChange(current);
    });
  }
  // Placed again once the control is in the page and its width is known, and when the page is resized.
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(place).observe(el);
  requestAnimationFrame(place);
  return {
    el,
    set(next) {
      current = next;
      place();
    },
  };
}

export type Option = { value: string; label: string };

/** A choice as tiles: the chosen one is black. Two columns for short names, one for long. Used when the options are many or long. */
export function optionList(label: string, options: readonly Option[], value: string, onChange: (value: string) => void): Segmented {
  const rows = options.map((o) => h("button", { type: "button", class: "opt", "data-value": o.value, "aria-pressed": "false" }, o.label));
  const wide = options.some((o) => o.label.length > 14);
  const el = h("div", { class: wide ? "opts is-wide" : "opts", role: "group", "aria-label": label }, ...rows);
  let current = value;
  const paint = (): void => {
    for (const r of rows) r.setAttribute("aria-pressed", String(r.dataset.value === current));
  };
  for (const r of rows) {
    r.addEventListener("click", () => {
      if (r.dataset.value === current) return;
      current = r.dataset.value!;
      paint();
      onChange(current);
    });
  }
  paint();
  return {
    el,
    set(next) {
      current = next;
      paint();
    },
  };
}

/** The picker for a choice: sliding segments for up to three short options, a list of rows otherwise (so nothing overflows at 375px). */
export function choice(label: string, options: readonly Option[], value: string, onChange: (value: string) => void): Segmented {
  const short = options.length <= 3 && options.every((o) => o.label.length <= 14);
  return (short ? segmented : optionList)(label, options, value, onChange);
}

export type Toasts = { show(text: string, action?: { label: string; run: () => void }): void };

/** Toasts in one polite live region. A toast with an action (Undo, Try again) stays a little longer. */
export function toasts(host: HTMLElement): Toasts {
  const region = h("div", { class: "toasts", role: "status", "aria-live": "polite" });
  host.append(region);
  return {
    show(text, action) {
      const item = h("div", { class: "toast" }, h("span", { class: "toast-text" }, text));
      let timer: ReturnType<typeof setTimeout>;
      const close = (): void => {
        clearTimeout(timer);
        item.remove();
      };
      if (action) {
        const act = button(action.label, "text", () => {
          close();
          action.run();
        });
        act.el.classList.add("toast-action");
        item.append(act.el);
      }
      region.replaceChildren(item);
      timer = setTimeout(close, action ? 7000 : 3500);
    },
  };
}

const reducedMotion = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
/** How long the sheet takes to leave (setup.css, `.sheet-layer.is-closing`). */
const SHEET_OUT_MS = 200;
let sheetCount = 0;

export type Sheet = { el: HTMLElement; body: HTMLElement; foot: HTMLElement; close(): void };

/**
 * A modal sheet: at the bottom of a phone, a centred dialog on a wide screen. Focus moves into it and stays in
 * it; Escape, the Back button, the cross and a tap on the dimmed page close it, and focus goes back to the
 * control that opened it. `behind` are the parts of the page that must not be reached while it is open.
 * It follows the visual viewport, so it stays above the on-screen keyboard.
 */
export function openSheet(host: HTMLElement, title: string, behind: readonly HTMLElement[], onClosed?: () => void): Sheet {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const id = `sheet-title-${++sheetCount}`;
  const closeBtn = iconButton("cross", "Close", () => close());
  closeBtn.classList.add("sheet-close");
  const body = h("div", { class: "sheet-body" });
  const foot = h("div", { class: "sheet-foot" });
  const panel = h("div", { class: "sheet", role: "dialog", "aria-modal": "true", "aria-labelledby": id, tabindex: "-1" }, h("div", { class: "sheet-head" }, h("h2", { id, class: "sheet-title" }, title), closeBtn), body, foot);
  const scrim = decor("scrim");
  const layer = h("div", { class: "sheet-layer" }, scrim, panel);
  let closed = false;

  const fit = (): void => {
    const vv = window.visualViewport;
    if (!vv) return;
    layer.style.setProperty("--vv-top", `${vv.offsetTop}px`);
    layer.style.setProperty("--vv-height", `${vv.height}px`);
  };
  const onPop = (): void => close(true);
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      return close();
    }
    if (event.key !== "Tab") return;
    const items = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return event.preventDefault();
    const at = document.activeElement;
    if (event.shiftKey && (at === first || at === panel)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && at === last) {
      event.preventDefault();
      first.focus();
    }
  };
  // A field under the keyboard comes into view.
  const onFocus = (event: FocusEvent): void => {
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) setTimeout(() => !closed && target.scrollIntoView({ block: "nearest" }), 250);
  };

  function close(fromBack = false): void {
    if (closed) return;
    closed = true;
    window.removeEventListener("popstate", onPop);
    window.visualViewport?.removeEventListener("resize", fit);
    window.visualViewport?.removeEventListener("scroll", fit);
    for (const el of behind) el.inert = false;
    host.classList.remove("has-sheet");
    // The Back button already took the history entry; every other way out takes it now.
    if (!fromBack && history.state?.g2sheet === id) history.back();
    layer.classList.add("is-closing");
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    setTimeout(() => layer.remove(), reducedMotion() ? 0 : SHEET_OUT_MS);
    onClosed?.();
  }

  scrim.addEventListener("click", () => close());
  layer.addEventListener("keydown", onKey);
  panel.addEventListener("focusin", onFocus);
  for (const el of behind) el.inert = true;
  host.classList.add("has-sheet");
  host.append(layer);
  fit();
  window.visualViewport?.addEventListener("resize", fit);
  window.visualViewport?.addEventListener("scroll", fit);
  history.pushState({ g2sheet: id }, "");
  window.addEventListener("popstate", onPop);
  panel.focus({ preventScroll: true });
  return { el: panel, body, foot, close: () => close() };
}
