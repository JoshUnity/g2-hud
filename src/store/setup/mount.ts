import { APP_TITLES, readSettings, saveSettings, type AppName, type SettingsOf, type SettingsStorage } from "../settings";
import { currentStatus, onStatus, setupStatus, type LiveStatus } from "../status";
import { isLocalDevHost, pageStorage } from "../storage";
import { button, choice, decor, h, iconButton, openSheet, toasts, type Btn, type Segmented, type Toasts } from "./dom";
import { appMark, icon } from "./icons";
import {
  applySection,
  effectiveValues,
  guideFor,
  hasSaved,
  isVisible,
  maskKey,
  needsSetup,
  removeSection,
  sectionValues,
  validate,
  type AppSetup,
  type Field,
  type Section,
  type TestResult,
  type Values,
} from "./model";
import { setupFor } from "./apps";
import { ICON as ANSWERS_ICON } from "../../answers/icon";
import { ICON as AROUND_ICON } from "../../around/icon";
import { ICON as CODE_ICON } from "../../code/icon";
import { ICON as HACKOS_ICON } from "../../hackos/icon";
import { ICON as SKY_ICON } from "../../sky/icon";
import "./setup.css";

/**
 * The set-up screen of the store build: what the user sees on the phone, built like a settings screen of the
 * phone app (grey page, white cards, black primary button; tokens in setup.css).
 *
 * Home is short: the app's mark and what it shows on the glasses, one status card, then a list with one row per
 * connection. A row opens a sheet with the fields of that connection, where to get the key, and Save, Test and
 * Remove. While something the app needs is missing, a black button at the bottom opens the next one.
 * Settings are saved through the same storage the engine reads, and a save restarts the engine.
 */

export type MountOptions = { storage?: SettingsStorage; inEvenApp?: boolean; fetch?: typeof fetch; setup?: AppSetup; host?: HTMLElement };

/** Work shorter than this shows no loading state (it would only flicker). */
const LOADING_DELAY_MS = 120;

const MARKS: Record<AppName, readonly string[]> = { answers: ANSWERS_ICON, around: AROUND_ICON, sky: SKY_ICON, code: CODE_ICON, hackos: HACKOS_ICON };

/** "Connected" over "12 aircraft": the status sentence of the engine, split for the card. */
function liveParts(text: string): { kind: string; head: string } {
  const rest = text.replace(/^Connected\s*·\s*/, "");
  return rest === text ? { kind: "Connected", head: text } : { kind: "Connected", head: rest.charAt(0).toUpperCase() + rest.slice(1) };
}

export async function mountSetup(app: AppName, options: MountOptions = {}): Promise<void> {
  // A page with no body (a test, or a worker) has nothing to draw on.
  if (typeof document === "undefined" || !document.body) return;
  const setup = options.setup ?? setupFor(app);
  const fetchFn = options.fetch ?? ((input, init) => fetch(input, init));
  const host = options.host ?? document.body;
  if (!options.host) host.replaceChildren();
  host.classList.add("store");
  const root = h("main", { class: "setup", "aria-labelledby": "setup-title" });
  const cta = button("Set up", "primary", () => {
    const next = setup.sections.find((s) => needsSetup(s, settings));
    if (next) openSection(next);
  });
  const ctaBar = h("div", { class: "cta", hidden: true }, cta.el);
  host.append(root, ctaBar);
  const toast: Toasts = toasts(host);

  let storage: SettingsStorage;
  let inEvenApp = options.inEvenApp ?? true;
  let settings = {} as SettingsOf<typeof app>;
  let status: LiveStatus = currentStatus(app);
  let loaded = false;
  let masked = false;
  let problem: string | null = null;
  const rows: { update(): void }[] = [];

  // ---- Header, the lens card, the status card ----
  const stateDot = decor("dot");
  const stateKind = h("span", { class: "state-kind-text" });
  const stateHead = h("p", { class: "state-head" });
  const retry = button("Try again", "quiet", () => void load());
  retry.el.classList.add("state-retry");
  retry.el.hidden = true;
  const stateCard = h("div", { class: "state rise", style: "--i:1", role: "status", "aria-live": "polite", "data-kind": "starting" }, h("p", { class: "state-kind" }, stateDot, stateKind), stateHead, retry.el);
  const lens = h(
    "div",
    { class: "lens rise", style: "--i:0" },
    appMark(MARKS[app]),
    h("div", { class: "lens-text" }, h("p", { class: "lens-over" }, "On your glasses"), h("p", { class: "lens-line" }, setup.tagline ?? setup.intro)),
  );
  const devNote = h("p", { class: "dev-note rise", style: "--i:5", hidden: true }, "Preview in a browser. In the Even app, keys are saved on the phone.");
  const groups = h("div", { class: "groups" });
  root.append(h("div", { class: "bar" }, h("h1", { id: "setup-title" }, APP_TITLES[app])), lens, stateCard, groups, devNote);

  function updateHeader(): void {
    const waiting = setup.sections.filter((s) => needsSetup(s, settings));
    let kind: LiveStatus["kind"] = status.kind;
    let label = "";
    let head = "";
    if (!loaded) {
      kind = "starting";
    } else if (problem) {
      kind = "problem";
      label = "Problem";
      head = problem;
    } else {
      // The engine has not spoken yet: say what the saved settings promise.
      const s = status.kind === "starting" ? setupStatus(app, settings) : status;
      kind = s.kind;
      if (s.kind === "setup") {
        label = "Needs set-up";
        head = waiting.length === 1 ? `Add ${waiting[0]!.title.toLowerCase().replace(/^claude\b/, "Claude").replace(/^github\b/, "GitHub")} to start.` : waiting.length ? `${waiting.length} connections to set up.` : s.text.replace(/^Needs set-up:\s*/, "Missing: ") + ".";
      } else if (s.kind === "problem") {
        label = "Problem";
        head = s.text;
      } else if (s.kind === "live") ({ kind: label, head } = liveParts(s.text));
      else {
        label = "Ready";
        head = "Put on your glasses.";
      }
    }
    stateCard.dataset.kind = kind;
    stateCard.classList.toggle("is-long", head.length > 36);
    stateCard.setAttribute("aria-busy", String(!loaded));
    stateKind.textContent = label;
    stateHead.textContent = head;
    stateKind.parentElement!.classList.toggle("skel", masked);
    stateHead.classList.toggle("skel", masked);
    retry.el.hidden = !problem;
    // The next thing to set up, one tap away. Nothing on the page moves when it shows.
    const anyDone = setup.sections.some((s) => !s.optional && !needsSetup(s, settings));
    ctaBar.hidden = !loaded || waiting.length === 0;
    host.classList.toggle("has-cta", !ctaBar.hidden);
    if (waiting[0]) cta.label(anyDone ? `Next: ${waiting[0].title}` : "Set up");
    // A note for the developer only: a person who installed the app never sees it.
    devNote.hidden = !loaded || inEvenApp || !isLocalDevHost(typeof location === "undefined" ? "" : location.hostname);
  }

  function refresh(): void {
    rows.forEach((r) => r.update());
    updateHeader();
  }

  // ---- Saving: at once, then confirmed; a save that fails can be tried again ----
  async function commit(next: SettingsOf<typeof app>, message: string, undoTo?: SettingsOf<typeof app>): Promise<boolean> {
    const before = settings;
    settings = next;
    refresh();
    toast.show(message, undoTo ? { label: "Undo", run: () => void commit(undoTo, "Restored.") } : undefined);
    try {
      settings = await saveSettings(storage, app, next);
      return true;
    } catch (error) {
      settings = before;
      refresh();
      if (error instanceof Error && error.name === "ZodError") toast.show("Those settings are not valid.");
      else toast.show("Could not save. Try again.", { label: "Try again", run: () => void commit(next, message, undoTo) });
      return false;
    }
  }

  // ---- One row per connection ----
  function row(section: Section): { el: HTMLElement; update(): void } {
    const sub = h("span", { class: "row-sub" });
    const value = h("span", { class: "row-value" });
    const el = h(
      "button",
      { type: "button", class: "row", "aria-haspopup": "dialog", "data-section": section.id },
      icon(section.icon ?? "key"),
      h("span", { class: "row-main" }, h("span", { class: "row-title" }, section.title), sub),
      value,
      icon("chevron"),
    );
    el.addEventListener("click", () => openSection(section));
    function update(): void {
      const saved = sectionValues(section, settings);
      const has = hasSaved(section, settings);
      const picked = section.fields.find((f) => f.kind === "choice");
      const service = has && picked ? picked.options?.find((o) => o.value === saved[picked.id])?.label : undefined;
      const secret = section.fields.find((f) => f.kind === "secret" && saved[f.id]);
      const plain = section.fields.find((f) => (f.kind === "text" || f.kind === "textarea") && saved[f.id]);
      const text = !loaded ? "" : has ? (secret ? maskKey(saved[secret.id]!) : plain ? (plain.masked ? maskKey(saved[plain.id]!) : saved[plain.id]!) : "Saved") : "Not set";
      sub.textContent = service ?? section.summary ?? "";
      sub.hidden = sub.textContent === "";
      if (value.textContent !== text) {
        value.textContent = text;
        // New content fades in; nothing moves.
        value.classList.remove("fade");
        // Reading the width restarts the animation when the class comes back.
        void value.offsetWidth;
        if (loaded && text) value.classList.add("fade");
      }
      value.dataset.state = !loaded ? "loading" : has ? "saved" : section.optional ? "optional" : "need";
      value.classList.toggle("skel", masked);
      el.disabled = !loaded;
      el.setAttribute("aria-busy", String(!loaded));
    }
    update();
    return { el, update };
  }

  function group(title: string, sections: readonly Section[], from: number): HTMLElement | null {
    if (!sections.length) return null;
    const built = sections.map((s) => row(s));
    rows.push(...built);
    const id = `g-${title.toLowerCase().replace(/\W+/g, "-")}`;
    return h("section", { class: "group rise", style: `--i:${from}`, "aria-labelledby": id }, h("h2", { id, class: "group-title" }, title), h("div", { class: "list" }, ...built.map((b) => b.el)));
  }

  // ---- The sheet of one connection: fields, where to get the key, Save, Test, Remove ----
  function openSection(section: Section): void {
    const typed: Values = {};
    const editing = new Set<string>();
    const slots = new Map<string, HTMLElement>();
    const errors: Record<string, string> = {};
    const segs = new Map<string, Segmented>();
    let result: TestResult | "testing" | null = null;

    const saved = (): Values => sectionValues(section, settings);
    const current = (): Values => effectiveValues(section, saved(), typed);
    const has = hasSaved(section, settings);
    const sheet = openSheet(host, section.title, [root, ctaBar]);
    const fieldsHost = h("div", { class: "fields" });
    const guideText = h("p", { class: "guide-text" });
    const guideName = h("span", { class: "guide-name" });
    const guideLink = h("a", { class: "guide-link", target: "_blank", rel: "noopener noreferrer" }, guideName, icon("external"));
    const guideBox = h("div", { class: "guide" }, guideText, guideLink);
    const resultText = h("span", { class: "result-text" });
    const resultEl = h("p", { class: "result", role: "status", "aria-live": "polite", "data-state": "none" }, decor("dot"), resultText);

    function paintResult(): void {
      resultEl.dataset.state = result === null ? "none" : result === "testing" ? "testing" : result.ok ? "ok" : "bad";
      resultText.textContent = result === null ? "" : result === "testing" ? "Testing…" : result.message;
    }

    const testBtn: Btn | null = section.test
      ? button("Test", "quiet", async () => {
          result = "testing";
          paintResult();
          testBtn!.busy(true);
          try {
            result = await section.test!(current(), fetchFn);
          } finally {
            testBtn!.busy(false);
          }
          paintResult();
        })
      : null;
    const saveBtn = button("Save", "primary", () => {
      const values = current();
      const found = validate(section, values);
      for (const k of Object.keys(errors)) delete errors[k];
      Object.assign(errors, found);
      const first = section.fields.find((f) => found[f.id]);
      if (first) {
        // A saved key that the new choice no longer fits: open its field, so the error has a place.
        if (first.kind === "secret") editing.add(first.id);
        paintFields();
        return void fieldsHost.querySelector<HTMLElement>(`[data-field="${first.id}"] input, [data-field="${first.id}"] textarea`)?.focus();
      }
      const before = settings;
      sheet.close();
      void commit(applySection(section, settings, values), "Saved.", has ? before : undefined);
    });
    // The key of the saved choice (GitHub: the token; Obsidian: the pairing code) names what Remove takes away.
    const secretField = section.fields.find((f) => (f.kind === "secret" || f.masked) && isVisible(f, saved()));
    const thing = secretField ? (/token/i.test(secretField.label) ? "token" : /code/i.test(secretField.label) ? "code" : "key") : null;
    const removeBtn = button(thing ? `Remove ${thing}` : "Clear", "danger", () => {
      const before = settings;
      sheet.close();
      void commit(removeSection(section, settings), thing ? `${thing.charAt(0).toUpperCase()}${thing.slice(1)} removed.` : "Cleared.", before);
    });

    function fieldBlock(f: Field): HTMLElement {
      const err = errors[f.id];
      const inputId = `f-${section.id}-${f.id}`;
      const errId = `err-${section.id}-${f.id}`;
      const parts: (Node | false)[] = [h("label", { class: "label", for: f.kind === "choice" ? undefined : inputId }, f.label)];
      const value = (typed[f.id] ?? current()[f.id] ?? "").toString();
      if (f.kind === "secret" && saved()[f.id] && !editing.has(f.id)) {
        const tail = saved()[f.id]!.trim().slice(-4);
        const change = h(
          "button",
          { type: "button", class: "keyrow", "aria-label": `${f.label}: saved, ends in ${tail}. Change` },
          h("span", { class: "keyrow-title" }, f.label),
          h("span", { class: "keyrow-value" }, maskKey(saved()[f.id]!)),
          h("span", { class: "keyrow-action" }, "Change"),
        );
        change.addEventListener("click", () => {
          editing.add(f.id);
          paintFields();
          updateGuide();
          fieldsHost.querySelector<HTMLInputElement>(`[data-field="${f.id}"] input`)?.focus();
        });
        parts.length = 0;
        parts.push(change);
      } else if (f.kind === "secret") {
        const input = h("input", {
          id: inputId,
          class: "input has-trail",
          type: "password",
          autocomplete: "off",
          autocapitalize: "off",
          autocorrect: "off",
          spellcheck: "false",
          placeholder: f.placeholder,
          "aria-invalid": err ? "true" : undefined,
          "aria-describedby": err ? errId : undefined,
        });
        input.value = typed[f.id] ?? "";
        input.addEventListener("input", () => {
          typed[f.id] = input.value;
          delete errors[f.id];
          result = null;
          paintResult();
          fieldsHost.querySelector(`[data-field="${f.id}"] .field-error`)?.remove();
          input.removeAttribute("aria-invalid");
        });
        const toggle = iconButton("eye", "Show key", () => {
          const shown = input.type === "password";
          input.type = shown ? "text" : "password";
          toggle.setAttribute("aria-pressed", String(shown));
          toggle.setAttribute("aria-label", shown ? "Hide key" : "Show key");
          toggle.replaceChildren(icon(shown ? "eyeOff" : "eye"));
        }, { "aria-pressed": "false" });
        parts.push(h("div", { class: "input-wrap" }, input, toggle));
        // The saved key belongs to the saved service: it can be kept only while that service is chosen.
        const sameService = section.fields.every((x) => x.kind !== "choice" || current()[x.id] === saved()[x.id]);
        if (saved()[f.id] && sameService) {
          const cancel = button("Keep the saved key", "text", () => {
            editing.delete(f.id);
            delete typed[f.id];
            delete errors[f.id];
            paintFields();
            updateGuide();
          });
          cancel.el.classList.add("field-action");
          parts.push(cancel.el);
        }
      } else if (f.kind === "choice") {
        let seg = segs.get(f.id);
        if (!seg) {
          seg = choice(f.label, f.options ?? [], value, (v) => {
            typed[f.id] = v;
            result = null;
            // A key belongs to one service: a new service needs its own key.
            if (v !== saved()[f.id]) section.fields.filter((x) => x.kind === "secret").forEach((x) => editing.add(x.id));
            else editing.clear();
            paintResult();
            paintFields();
            updateGuide();
          });
          segs.set(f.id, seg);
        } else seg.set(value);
        parts.push(seg.el);
      } else {
        const tag = f.kind === "textarea" ? "textarea" : "input";
        const input = h(tag, { id: inputId, class: "input", placeholder: f.placeholder, autocomplete: "off", autocapitalize: "off", spellcheck: "false", "aria-invalid": err ? "true" : undefined, "aria-describedby": err ? errId : undefined });
        input.value = value;
        input.addEventListener("input", () => {
          typed[f.id] = input.value;
          delete errors[f.id];
        });
        parts.push(input);
      }
      if (f.help) parts.push(h("p", { class: "help" }, f.help));
      if (err) parts.push(h("p", { class: "field-error", role: "alert", id: errId }, err));
      return h("div", { class: "field", "data-field": f.id, hidden: !isVisible(f, current()) }, ...parts);
    }

    function paintFields(): void {
      for (const f of section.fields) {
        const block = fieldBlock(f);
        const old = slots.get(f.id);
        if (old) old.replaceWith(block);
        else fieldsHost.append(block);
        slots.set(f.id, block);
      }
    }

    function updateGuide(): void {
      const g = guideFor(section, current());
      guideText.textContent = g.text;
      guideLink.hidden = !g.href;
      if (g.href) guideLink.setAttribute("href", g.href);
      guideName.textContent = g.linkLabel ?? "";
      // A saved key needs no "where to get it": the guide comes back when the key or the service changes.
      guideBox.hidden = g.text === "" || (has && editing.size === 0);
    }

    removeBtn.el.hidden = !has;
    paintFields();
    updateGuide();
    sheet.body.append(h("p", { class: "sheet-about" }, section.about), fieldsHost, guideBox);
    sheet.foot.append(resultEl, h("div", { class: "actions" }, testBtn?.el, saveBtn.el), removeBtn.el);
  }

  function openAbout(): void {
    const sheet = openSheet(host, `About ${APP_TITLES[app]}`, [root, ctaBar]);
    const done = button("Done", "quiet", () => sheet.close());
    sheet.body.append(h("p", { class: "sheet-text" }, setup.intro));
    if (!/stay on this phone/.test(setup.intro)) sheet.body.append(h("p", { class: "sheet-text" }, "Keys stay on this phone."));
    sheet.foot.append(h("div", { class: "actions" }, done.el));
  }

  function build(): void {
    const needed = setup.sections.filter((s) => !s.optional);
    const extra = setup.sections.filter((s) => s.optional);
    const about = h("button", { type: "button", class: "row", "aria-haspopup": "dialog" }, icon("info"), h("span", { class: "row-main" }, h("span", { class: "row-title" }, `About ${APP_TITLES[app]}`), h("span", { class: "row-sub" }, "How it works")), icon("chevron"));
    about.addEventListener("click", openAbout);
    const empty = h("div", { class: "empty rise", style: "--i:2" }, h("p", { class: "empty-title" }, "Nothing to set up"), h("p", { class: "empty-sub" }, "Open the app on your glasses."));
    groups.replaceChildren(
      ...[group("Connections", needed, 2), group("Optional", extra, 3)].filter((g): g is HTMLElement => g !== null),
      ...(setup.sections.length ? [h("div", { class: "list rise", style: "--i:4" }, about)] : [empty]),
    );
  }

  async function load(): Promise<void> {
    loaded = false;
    masked = false;
    problem = null;
    groups.setAttribute("aria-busy", "true");
    refresh();
    // Loading is the real screen with its values masked: nothing moves when the settings land.
    const timer = setTimeout(() => {
      masked = true;
      refresh();
    }, LOADING_DELAY_MS);
    try {
      if (!options.storage) {
        const page = await pageStorage();
        storage = page.storage;
        inEvenApp = options.inEvenApp ?? page.inEvenApp;
      } else storage = options.storage;
      const read = await readSettings(storage, app);
      settings = read.settings;
      problem = read.problem;
    } catch (error) {
      problem = `Could not open your settings: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      clearTimeout(timer);
    }
    loaded = true;
    masked = false;
    groups.setAttribute("aria-busy", "false");
    refresh();
  }

  build();
  onStatus(app, (s) => {
    status = s;
    updateHeader();
  });
  await load();
}
