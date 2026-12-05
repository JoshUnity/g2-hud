import { Notice, Platform, Plugin, TAbstractFile, TFile, requestUrl, setIcon } from "obsidian";
import { newCode } from "../../src/core/mailbox";
import { inFolders } from "./paths";
import { AnswersSettingTab, ago, defaultFolders } from "./settings";
import { CHECK_MS, DEBOUNCE_MS, Debouncer, INBOX_MS, Syncer, loadData, requestHttp, type PluginData, type RequestUrl } from "./sync";

/** The relay built into this release; set at build time (G2_MAILBOX_URL). Users can change it under Advanced. */
declare const __RELAY_URL__: string;
const DEFAULT_RELAY = typeof __RELAY_URL__ === "string" ? __RELAY_URL__ : "";

/**
 * Answers for G2: shares the start of the notes in chosen folders with Answers on the G2 glasses, sealed with a
 * pairing code, and saves the meeting notes Answers sends back into the vault.
 */
export default class AnswersForG2 extends Plugin {
  data!: PluginData;
  syncer!: Syncer;
  defaultRelay = DEFAULT_RELAY;
  statusListener: (() => void) | null = null;
  private statusBar: HTMLElement | null = null;
  private debouncer = new Debouncer(DEBOUNCE_MS, () => void this.syncer.upload());

  async onload(): Promise<void> {
    this.data = loadData(await this.loadData());
    await this.save();
    this.syncer = new Syncer({
      vault: this.app.vault,
      data: this.data,
      save: () => this.save(),
      http: requestHttp(requestUrl as unknown as RequestUrl),
      defaultRelay: DEFAULT_RELAY,
      now: () => Date.now(),
      notice: (message) => new Notice(message),
      changed: () => this.showStatus(),
      log: console,
    });

    this.addSettingTab(new AnswersSettingTab(this.app, this));
    this.addRibbonIcon("refresh-cw", "Answers for G2: Sync now", () => void this.syncer.syncNow());
    this.addCommand({ id: "sync-now", name: "Sync now", callback: () => void this.syncer.syncNow() });
    // The status bar exists on desktop only.
    if (!Platform.isMobile) {
      this.statusBar = this.addStatusBarItem();
      this.statusBar.addClass("answers-g2-statusbar");
      this.statusBar.onClickEvent(() => void this.syncer.syncNow());
      this.showStatus();
      // Keeps "2 min ago" current.
      this.registerInterval(window.setInterval(() => this.showStatus(), 60_000));
    }

    // Vault events fire for every file while the vault loads: listen only once the layout is ready.
    this.app.workspace.onLayoutReady(async () => {
      if (this.data.folders === null) {
        this.data.folders = defaultFolders(this.app);
        await this.save();
      }
      const touched = (file: TAbstractFile, oldPath?: string): void => {
        if (!(file instanceof TFile) || file.extension !== "md") return;
        const folders = this.syncer.folders();
        if (inFolders(file.path, folders) || (oldPath !== undefined && inFolders(oldPath, folders))) this.debouncer.trigger();
      };
      this.registerEvent(this.app.vault.on("create", (f) => touched(f)));
      this.registerEvent(this.app.vault.on("modify", (f) => touched(f)));
      this.registerEvent(this.app.vault.on("delete", (f) => touched(f)));
      this.registerEvent(this.app.vault.on("rename", (f, oldPath) => touched(f, oldPath)));
      this.registerInterval(window.setInterval(() => void this.syncer.upload(), CHECK_MS));
      this.registerInterval(window.setInterval(() => void this.syncer.inbox(), INBOX_MS));
      // Back in Obsidian (another app or tab was in front): a meeting may have ended meanwhile.
      this.registerDomEvent(window, "focus", () => void this.syncer.inboxIfDue());
      this.registerDomEvent(document, "visibilitychange", () => {
        if (document.visibilityState === "visible") void this.syncer.inboxIfDue();
      });
      void this.syncer.upload();
      void this.syncer.inbox();
    });
  }

  onunload(): void {
    this.debouncer.cancel();
  }

  async save(): Promise<void> {
    await this.saveData(this.data);
  }

  foldersChanged(): void {
    this.debouncer.trigger();
    this.showStatus();
  }

  async makeNewCode(): Promise<void> {
    await this.syncer.replaceCode(newCode());
    new Notice(
      this.data.pendingClears.length === 0
        ? "New pairing code made. Type it in Answers on your phone."
        : "New pairing code made, but the mailbox of the old code is not cleared yet. It is tried again at the next sync. Type the new code in Answers on your phone.",
    );
  }

  private showStatus(): void {
    this.statusListener?.();
    const el = this.statusBar;
    if (!el) return;
    const s = this.data.status;
    const problem = s.uploadError ?? s.inboxError ?? s.clearError;
    el.empty();
    el.createSpan({ text: "G2" });
    if (problem) {
      el.createSpan({ text: " !", cls: "answers-g2-problem" });
      el.setAttr("aria-label", `Answers for G2: ${problem}`);
    } else if (this.syncer.running) {
      el.setAttr("aria-label", "Answers for G2: syncing");
      el.createSpan({ text: " …" });
    } else if (s.uploadAt !== null) {
      setIcon(el.createSpan({ cls: "answers-g2-icon" }), "check");
      el.createSpan({ text: ago(Math.max(s.uploadAt, s.checkAt ?? 0), Date.now()) });
      el.setAttr("aria-label", "Answers for G2: up to date. Click to sync now.");
    } else {
      el.createSpan({ text: " –" });
      el.setAttr("aria-label", "Answers for G2: not synced yet. Click to sync now.");
    }
  }
}
