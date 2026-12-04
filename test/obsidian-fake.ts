/**
 * A small fake of the `obsidian` module for the plugin tests: an in-memory vault (files, folders, events),
 * normalizePath, Notice (recorded), requestUrl (settable) and inert UI classes. The tests alias it with
 * `vi.mock("obsidian", () => import("./obsidian-fake"))`; nothing else in the suite sees it.
 */

export abstract class TAbstractFile {
  vault!: Vault;
  path = "";
  name = "";
  parent: TFolder | null = null;
}

export class TFile extends TAbstractFile {
  stat = { ctime: 0, mtime: 0, size: 0 };
  get basename(): string {
    return this.name.replace(/\.[^.]*$/, "");
  }
  get extension(): string {
    const dot = this.name.lastIndexOf(".");
    return dot < 0 ? "" : this.name.slice(dot + 1);
  }
}

export class TFolder extends TAbstractFile {
  children: TAbstractFile[] = [];
  isRoot(): boolean {
    return this.path === "/";
  }
}

export function normalizePath(path: string): string {
  const clean = path.replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^\/+|\/+$/g, "").normalize("NFC");
  return clean === "" ? "/" : clean;
}

type Handler = (...args: unknown[]) => void;

/** The vault: a tree of folders and files with text. Case-sensitive lookups, like Obsidian's. */
export class Vault {
  configDir = ".obsidian";
  private root = new TFolder();
  private texts = new Map<TFile, string>();
  private handlers = new Map<string, Handler[]>();
  clock = 1_700_000_000_000;
  /** Paths whose create() throws, to test failed writes. */
  failCreate = new Set<string>();
  reads = 0;

  constructor(private name = "Test vault") {
    this.root.path = "/";
    this.root.vault = this;
  }

  getName(): string {
    return this.name;
  }
  getRoot(): TFolder {
    return this.root;
  }

  private all(): TAbstractFile[] {
    const out: TAbstractFile[] = [];
    const walk = (folder: TFolder): void => {
      for (const child of folder.children) {
        out.push(child);
        if (child instanceof TFolder) walk(child);
      }
    };
    walk(this.root);
    return out;
  }
  getAllLoadedFiles(): TAbstractFile[] {
    return [this.root, ...this.all()];
  }
  getMarkdownFiles(): TFile[] {
    return this.all().filter((f): f is TFile => f instanceof TFile && f.extension === "md");
  }
  getAbstractFileByPath(path: string): TAbstractFile | null {
    if (path === "/" || path === "") return this.root;
    return this.all().find((f) => f.path === path) ?? null;
  }
  getFileByPath(path: string): TFile | null {
    const f = this.getAbstractFileByPath(path);
    return f instanceof TFile ? f : null;
  }
  getFolderByPath(path: string): TFolder | null {
    const f = this.getAbstractFileByPath(path);
    return f instanceof TFolder ? f : null;
  }

  private place<T extends TAbstractFile>(item: T, path: string): T {
    const slash = path.lastIndexOf("/");
    const parent = slash < 0 ? this.root : this.getFolderByPath(path.slice(0, slash));
    if (!parent) throw new Error(`Parent folder missing: ${path}`);
    if (this.getAbstractFileByPath(path)) throw new Error(`${path} already exists.`);
    item.path = path;
    item.name = path.slice(slash + 1);
    item.parent = parent;
    item.vault = this;
    parent.children.push(item);
    return item;
  }

  async createFolder(path: string): Promise<TFolder> {
    return this.place(new TFolder(), path);
  }
  async create(path: string, text: string): Promise<TFile> {
    if (this.failCreate.has(path)) throw new Error("Disk full.");
    const file = this.place(new TFile(), path);
    this.setText(file, text);
    this.trigger("create", file);
    return file;
  }
  async read(file: TFile): Promise<string> {
    this.reads++;
    return this.texts.get(file) ?? "";
  }
  async cachedRead(file: TFile): Promise<string> {
    return this.read(file);
  }
  async modify(file: TFile, text: string): Promise<void> {
    this.setText(file, text);
    this.trigger("modify", file);
  }
  async delete(file: TAbstractFile): Promise<void> {
    const parent = file.parent!;
    parent.children = parent.children.filter((c) => c !== file);
    if (file instanceof TFile) this.texts.delete(file);
    this.trigger("delete", file);
  }
  private setText(file: TFile, text: string): void {
    this.texts.set(file, text);
    this.clock += 1000;
    file.stat = { ctime: file.stat.ctime || this.clock, mtime: this.clock, size: new TextEncoder().encode(text).length };
  }

  /** Test helper: a file with its folders. */
  async put(path: string, text: string): Promise<TFile> {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const folder = parts.slice(0, i).join("/");
      if (!this.getFolderByPath(folder)) await this.createFolder(folder);
    }
    const existing = this.getFileByPath(path);
    if (existing) {
      await this.modify(existing, text);
      return existing;
    }
    return this.create(path, text);
  }
  text(path: string): string | undefined {
    const file = this.getFileByPath(path);
    return file ? this.texts.get(file) : undefined;
  }

  on(name: string, handler: Handler): { name: string } {
    this.handlers.set(name, [...(this.handlers.get(name) ?? []), handler]);
    return { name };
  }
  trigger(name: string, ...args: unknown[]): void {
    for (const handler of this.handlers.get(name) ?? []) handler(...args);
  }
}

export const notices: string[] = [];
export class Notice {
  constructor(message: string) {
    notices.push(message);
  }
  hide(): void {}
}

export type RequestUrlParam = { url: string; method?: string; headers?: Record<string, string>; body?: string | ArrayBuffer; contentType?: string; throw?: boolean };
let requestImpl: (r: RequestUrlParam) => Promise<{ status: number; arrayBuffer: ArrayBuffer }> = async () => {
  throw new Error("requestUrl is not set in this test");
};
export const setRequestUrl = (impl: typeof requestImpl): void => {
  requestImpl = impl;
};
export const requestUrl = (r: RequestUrlParam): Promise<{ status: number; arrayBuffer: ArrayBuffer }> => requestImpl(r);

export const Platform = { isMobile: false, isDesktop: true, isIosApp: false, isAndroidApp: false };
export const setIcon = (): void => {};

export class Plugin {
  constructor(
    public app: unknown,
    public manifest: unknown,
  ) {}
}
export class Modal {}
export class PluginSettingTab {}
export class Setting {}
export abstract class AbstractInputSuggest<T> {
  abstract renderSuggestion(value: T, el: unknown): void;
}
