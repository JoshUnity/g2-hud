import { AbstractInputSuggest, App, Modal, Notice, PluginSettingTab, Setting, TFolder, type Plugin } from "obsidian";
import { formatCode } from "../../src/core/mailbox";
import { cleanFolder, effectiveFolders, inFolders, isHidden, norm } from "./paths";
import type { PluginData, Syncer } from "./sync";

/** What the settings tab needs from the plugin. */
export type SettingsHost = Plugin & {
  data: PluginData;
  syncer: Syncer;
  defaultRelay: string;
  save(): Promise<void>;
  /** The shared folders or the meetings folder changed. */
  foldersChanged(): void;
  makeNewCode(): Promise<void>;
  /** Called with each status change while the tab is open. */
  statusListener: (() => void) | null;
};

/** Every folder of the vault a user may share, in path order. */
export function vaultFolders(app: App): string[] {
  return app.vault
    .getAllLoadedFiles()
    .filter((f): f is TFolder => f instanceof TFolder && !f.isRoot() && !isHidden(f.path, app.vault.configDir))
    .map((f) => f.path)
    .sort((a, b) => a.localeCompare(b));
}

/** The folders shared by default: those of People, Projects, Daily and Meetings that exist, else the whole vault. */
export function defaultFolders(app: App): string[] {
  const present = vaultFolders(app);
  const found = ["People", "Projects", "Daily", "Meetings"].map((want) => present.find((p) => norm(p) === norm(want))).filter((p): p is string => !!p);
  return found.length > 0 ? found : [""];
}

/** "just now", "4 min ago", "3 h ago", or the date. */
export function ago(at: number, now: number): string {
  const s = Math.max(0, now - at) / 1000;
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export const formatBytes = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** The status in short lines, for the settings tab. */
export function statusLines(data: PluginData, now: number): { text: string; problem?: boolean }[] {
  const s = data.status;
  const lines: { text: string; problem?: boolean }[] = [];
  lines.push({
    text:
      s.uploadAt === null
        ? "Your notes are not shared yet."
        : `Shared ${s.notes} ${s.notes === 1 ? "note" : "notes"} (${formatBytes(s.bytes)} sealed). Uploaded ${ago(s.uploadAt, now)}.`,
  });
  if (s.checkAt !== null && s.uploadAt !== null && s.checkAt > s.uploadAt) lines.push({ text: `Checked for changes ${ago(s.checkAt, now)}.` });
  lines.push({
    text: s.deliveryAt === null ? "No meeting saved from Answers yet." : `Last meeting saved ${ago(s.deliveryAt, now)} (${s.delivered} in all).`,
  });
  if (s.uploadError) lines.push({ text: s.uploadError, problem: true });
  if (s.inboxError) lines.push({ text: s.inboxError, problem: true });
  if (s.clearError) lines.push({ text: s.clearError, problem: true });
  return lines;
}

class FolderSuggest extends AbstractInputSuggest<string> {
  constructor(
    app: App,
    input: HTMLInputElement,
    private readonly folders: () => string[],
  ) {
    super(app, input);
  }
  protected getSuggestions(query: string): string[] {
    const q = norm(query.trim());
    return this.folders().filter((f) => norm(f).includes(q));
  }
  renderSuggestion(folder: string, el: HTMLElement): void {
    el.setText(folder);
  }
}

/** Asks before the code changes. */
class NewCodeModal extends Modal {
  constructor(
    app: App,
    private readonly confirm: () => void,
  ) {
    super(app);
  }
  onOpen(): void {
    this.titleEl.setText("Make a new pairing code?");
    this.contentEl.createEl("p", { text: "Answers on your phone stops getting your notes. To pair it again, type the new code in Answers." });
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) =>
        b
          .setButtonText("Make new code")
          .setWarning()
          .onClick(() => {
            this.close();
            this.confirm();
          }),
      );
  }
  onClose(): void {
    this.contentEl.empty();
  }
}

export class AnswersSettingTab extends PluginSettingTab {
  private statusEl: HTMLElement | null = null;

  constructor(
    app: App,
    private readonly host: SettingsHost,
  ) {
    super(app, host);
  }

  display(): void {
    const { containerEl, host } = this;
    const data = host.data;
    containerEl.empty();

    // ---- Pairing
    new Setting(containerEl).setName("Pairing").setHeading();
    const code = new Setting(containerEl).setName("Pairing code").setDesc("Type this code in Answers on your phone.");
    code.controlEl.createEl("code", { text: formatCode(data.code), cls: "answers-g2-code" });
    code.addButton((b) =>
      b
        .setButtonText("Copy")
        .setCta()
        .onClick(async () => {
          try {
            await navigator.clipboard.writeText(formatCode(data.code));
            new Notice("Pairing code copied.");
          } catch {
            new Notice("Could not copy. Select the code and copy it.");
          }
        }),
    );
    new Setting(containerEl)
      .setName("New code")
      .setDesc("Makes a new code. You must then pair Answers again.")
      .addButton((b) =>
        b
          .setButtonText("New code")
          .setWarning()
          .onClick(() => new NewCodeModal(this.app, () => void host.makeNewCode().then(() => this.display())).open()),
      );

    // ---- Shared notes
    new Setting(containerEl).setName("Shared notes").setHeading();
    const folders = data.folders ?? [];
    const whole = folders.includes("");
    new Setting(containerEl)
      .setName("Share the whole vault")
      .setDesc("Answers reads the start of each shared note to recall what you know about people and projects.")
      .addToggle((t) =>
        t.setValue(whole).onChange(async (on) => {
          data.folders = on ? [""] : defaultFolders(this.app).filter((f) => f !== "");
          await this.changed();
          this.display();
        }),
      );
    if (!whole) {
      if (folders.length === 0) containerEl.createEl("p", { text: "No folder is shared. Add one below.", cls: "setting-item-description answers-g2-note" });
      for (const folder of folders) {
        const missing = !this.app.vault.getFolderByPath(folder);
        new Setting(containerEl)
          .setName(folder)
          .setDesc(missing ? "This folder does not exist yet." : "")
          .addExtraButton((b) =>
            b
              .setIcon("x")
              .setTooltip("Stop sharing")
              .onClick(async () => {
                data.folders = folders.filter((f) => f !== folder);
                await this.changed();
                this.display();
              }),
          );
      }
      let picked = "";
      const add = new Setting(containerEl).setName("Add a folder");
      add.addText((text) => {
        text.setPlaceholder("Folder");
        new FolderSuggest(this.app, text.inputEl, () => vaultFolders(this.app).filter((f) => !folders.includes(f))).onSelect((value) => {
          picked = value;
          text.setValue(value);
        });
        text.onChange((value) => (picked = value));
      });
      add.addButton((b) =>
        b.setButtonText("Add").onClick(async () => {
          const folder = cleanFolder(picked);
          if (!folder) {
            new Notice("Type or pick a folder first.");
            return;
          }
          if (!this.app.vault.getFolderByPath(folder)) {
            new Notice(`There is no folder "${folder}" in this vault.`);
            return;
          }
          if (isHidden(folder, this.app.vault.configDir)) {
            new Notice("Hidden folders cannot be shared.");
            return;
          }
          if (!folders.some((f) => norm(f) === norm(folder))) data.folders = [...folders, folder].sort((a, b) => a.localeCompare(b));
          await this.changed();
          this.display();
        }),
      );
    }

    const meetings = new Setting(containerEl).setName("Meetings folder").setDesc("Answers saves each meeting here.");
    meetings.addText((text) => {
      text.setPlaceholder("Meetings").setValue(data.meetingsFolder);
      new FolderSuggest(this.app, text.inputEl, () => vaultFolders(this.app)).onSelect(async (value) => {
        text.setValue(value);
        await this.setMeetings(value);
        this.display();
      });
      // Applied when the field loses focus, so a half-typed name is never used.
      text.inputEl.addEventListener("blur", async () => {
        if (cleanFolder(text.getValue()) === data.meetingsFolder) return;
        await this.setMeetings(text.getValue());
        this.display();
      });
    });
    const meetingsFolder = data.meetingsFolder;
    if (meetingsFolder && !inFolders(`${meetingsFolder}/x.md`, folders)) {
      meetings.descEl.createDiv({ text: "This folder is not in a shared folder, so it is shared too.", cls: "answers-g2-note" });
    }

    // ---- Status
    new Setting(containerEl).setName("Status").setHeading();
    this.statusEl = containerEl.createDiv({ cls: "answers-g2-status" });
    this.renderStatus();
    host.statusListener = () => this.renderStatus();

    // ---- Advanced
    new Setting(containerEl).setName("Advanced").setHeading();
    new Setting(containerEl)
      .setName("Relay address")
      .setDesc(
        host.defaultRelay
          ? `Where the sealed notes wait. Leave it empty to use ${host.defaultRelay}.`
          : "Where the sealed notes wait. This release has no built-in relay: type the address you were given.",
      )
      .addText((text) =>
        text
          .setPlaceholder(host.defaultRelay || "https://")
          .setValue(data.relayUrl)
          .onChange(async (value) => {
            data.relayUrl = value.trim();
            data.sig = "";
            await host.save();
          }),
      );
  }

  hide(): void {
    this.host.statusListener = null;
    this.statusEl = null;
  }

  private async setMeetings(value: string): Promise<void> {
    const folder = cleanFolder(value) || "Meetings";
    if (isHidden(folder, this.app.vault.configDir)) {
      new Notice("The meetings folder cannot be a hidden folder.");
      return;
    }
    this.host.data.meetingsFolder = folder;
    await this.changed();
  }

  private async changed(): Promise<void> {
    await this.host.save();
    this.host.foldersChanged();
  }

  private renderStatus(): void {
    const el = this.statusEl;
    if (!el) return;
    el.empty();
    const { data, syncer } = this.host;
    const lines = statusLines(data, Date.now());
    const shared = effectiveFolders(data.folders ?? [], data.meetingsFolder);
    const setting = new Setting(el).setName(shared.includes("") ? "Sharing the whole vault" : `Sharing ${shared.join(", ")}`);
    for (const line of lines) setting.descEl.createDiv({ text: line.text, cls: line.problem ? "answers-g2-problem" : "" });
    setting.addButton((b) => {
      b.setButtonText(syncer.running ? "Syncing…" : "Sync now").setDisabled(syncer.running);
      b.buttonEl.setAttr("aria-busy", syncer.running ? "true" : "false");
      b.onClick(() => void syncer.syncNow());
    });
  }
}
