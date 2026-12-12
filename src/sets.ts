// Sets: several PDFs (a drawing set split into files) treated as one, like Bluebeam's
// Sets. A set lists every sheet of every file; click one to open it at that sheet, type
// a sheet number in the page box to jump to it in whichever file it's in, and Link
// sheets turns references like A-201 into links between the files.
//
// Sets are kept in this browser (IndexedDB): the files themselves where the browser can
// hand back a file handle (Chrome, Edge), otherwise a copy of each file.

import { Engine } from "./engine/client";
import { confirmDialog, openForm } from "./dialog";
import { download } from "./util";

export interface SetSheet {
  page: number;
  number: string;
  title: string;
}

export interface SetFile {
  name: string;
  pages: number;
  sheets: SetSheet[];
  /** Where the file lives (browsers with the File System Access API). */
  handle?: FileHandle;
  /** A copy of the file, where there's no handle. */
  blob?: Blob;
}

export interface SheetSet {
  id: string;
  name: string;
  files: SetFile[];
  created: number;
}

export interface FileHandle {
  name: string;
  kind?: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: BlobPart): Promise<void>; close(): Promise<void> }>;
  queryPermission?(o: { mode: string }): Promise<string>;
  requestPermission?(o: { mode: string }): Promise<string>;
  isSameEntry?(other: FileHandle): Promise<boolean>;
}

export interface SetsHost {
  /** Open a file of a set (or switch to its tab if it's open) and show a page. */
  openFile(file: File, handle: FileHandle | null, page: number): Promise<void>;
  /** Names of files open in tabs right now. */
  openNames(): string[];
  /** The open document's file name. */
  currentName(): string;
  busy<T>(label: string, fn: () => Promise<T>): Promise<T>;
  toast(msg: string): void;
}

type PickerWindow = Window & { showOpenFilePicker?(o: unknown): Promise<FileHandle[]> };

const DB = "scottpdf-sets";

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("sets", { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction("sets", mode);
    const req = fn(tx.objectStore("sets"));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
  });
}

const norm = (s: string) => s.trim().toUpperCase().replace(/[\s-]/g, "");
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Read the sheets of a PDF: its page labels, or else what its title blocks say. */
async function readSheets(file: Blob): Promise<{ pages: number; sheets: SetSheet[] } | null> {
  const engine = new Engine();
  try {
    const data = await file.arrayBuffer();
    const res = await engine.call("open", { data, kind: "pdf" }, [data]);
    if (res.status !== "ok") return null;
    const n = res.info.pageCount;
    const labels = res.info.labels;
    let sheets: SetSheet[] = [];
    if (labels && labels.some((l, i) => l !== String(i + 1))) {
      sheets = labels.map((l, page) => {
        const [number, ...rest] = l.split(" - ");
        return { page, number: number.trim(), title: rest.join(" - ").trim() };
      });
    } else {
      const found = await engine.call("detect-sheets", {});
      sheets = found.map((f, page) => ({ page, number: f.number ?? "", title: f.title ?? "" }));
    }
    return { pages: n, sheets };
  } catch {
    return null;
  } finally {
    engine.terminate();
  }
}

const OPEN_KEY = "scottpdf.setsOpen";
function readOpen(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function saveOpen(open: Set<string>): void {
  try {
    localStorage.setItem(OPEN_KEY, JSON.stringify([...open]));
  } catch {
    /* private mode: it just isn't remembered */
  }
}

export class SetsPanel {
  private sets: SheetSet[] = [];
  /** Sets shown expanded, remembered between visits. */
  private open = new Set<string>(readOpen());
  private filter = "";
  private list: HTMLElement;

  constructor(
    root: HTMLElement,
    private host: SetsHost,
  ) {
    root.innerHTML = `
      <div class="sets-head">
        <button class="btn small primary" data-act="new">New set…</button>
        <input type="search" class="sets-filter" placeholder="Find a sheet" aria-label="Find a sheet" />
      </div>
      <div class="sets-list"></div>
      <p class="sets-help">A set is several PDFs used as one drawing set. Click a sheet to open it; type a sheet number in the page box to jump to it in any file of a set.</p>`;
    this.list = root.querySelector(".sets-list")!;
    root.querySelector('[data-act="new"]')!.addEventListener("click", () => void this.create());
    root.querySelector<HTMLInputElement>(".sets-filter")!.addEventListener("input", (e) => {
      this.filter = (e.target as HTMLInputElement).value;
      this.render();
    });
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.sets = ((await store("readonly", (s) => s.getAll())) as SheetSet[]).sort((a, b) => a.created - b.created);
    } catch {
      this.sets = [];
    }
    this.render();
  }

  private async save(set: SheetSet): Promise<void> {
    await store("readwrite", (s) => s.put(set));
  }

  /** Save, carrying on (with the set kept for this session) if the browser can't. */
  private async keep(set: SheetSet): Promise<void> {
    try {
      await this.save(set);
    } catch (err) {
      console.error(err);
    }
  }

  /** Find a sheet number in any set (the set holding the open file first). */
  findSheet(text: string): { set: SheetSet; file: SetFile; sheet: SetSheet } | null {
    const want = norm(text);
    if (!want) return null;
    const cur = this.host.currentName();
    const ordered = [...this.sets].sort((a, b) => Number(b.files.some((f) => f.name === cur)) - Number(a.files.some((f) => f.name === cur)));
    for (const exact of [true, false])
      for (const set of ordered)
        for (const file of set.files)
          for (const sheet of file.sheets) {
            const n = norm(sheet.number);
            if (n && (exact ? n === want : n.startsWith(want) || norm(sheet.title).includes(want))) return { set, file, sheet };
          }
    return null;
  }

  /** Follow a link to a sheet in another file ("file:A-201.pdf#page=3"). False if no set has that file. */
  async followFileLink(uri: string): Promise<boolean> {
    const m = /^file:(?:\/\/\/?)?(.*?)(?:#page=(\d+))?$/i.exec(uri);
    if (!m) return false;
    let raw = m[1];
    try {
      raw = decodeURIComponent(raw);
    } catch {
      /* a stray % in someone else's link: use the name as written */
    }
    const name = raw.split(/[\\/]/).pop()!.toLowerCase();
    const page = m[2] ? Number(m[2]) - 1 : 0;
    for (const set of this.sets) {
      const file = set.files.find((f) => f.name.toLowerCase() === name);
      if (file) {
        await this.openSheet(file, page);
        return true;
      }
    }
    return false;
  }

  async openSheet(file: SetFile, page: number): Promise<void> {
    const f = await this.fileOf(file);
    if (!f) return;
    await this.host.openFile(f, file.handle ?? null, page);
  }

  /** The file's current contents, asking for permission to read it again if the browser needs to. */
  private async fileOf(file: SetFile): Promise<File | null> {
    try {
      if (file.handle) {
        if (file.handle.queryPermission && (await file.handle.queryPermission({ mode: "read" })) !== "granted") {
          if (!file.handle.requestPermission || (await file.handle.requestPermission({ mode: "read" })) !== "granted") {
            this.host.toast(`ScottPDF needs your permission to open “${file.name}”.`);
            return null;
          }
        }
        return await file.handle.getFile();
      }
      if (file.blob) return new File([file.blob], file.name, { type: "application/pdf" });
    } catch (err) {
      console.error(err);
    }
    this.host.toast(`Couldn't open “${file.name}”. It may have been moved or deleted; remove it from the set and add it again.`);
    return null;
  }

  private async pickFiles(): Promise<{ file: File; handle?: FileHandle }[]> {
    const w = window as PickerWindow;
    if (w.showOpenFilePicker) {
      try {
        const handles = await w.showOpenFilePicker({ multiple: true, types: [{ description: "PDF documents", accept: { "application/pdf": [".pdf"] } }], id: "scottpdf-sets" });
        return Promise.all(handles.map(async (handle) => ({ file: await handle.getFile(), handle })));
      } catch (err) {
        if ((err as DOMException).name === "AbortError") return [];
      }
    }
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.accept = "application/pdf,.pdf";
      input.addEventListener("change", () => resolve([...(input.files ?? [])].map((file) => ({ file }))));
      input.addEventListener("cancel", () => resolve([]));
      input.click();
    });
  }

  private async readFiles(picked: { file: File; handle?: FileHandle }[]): Promise<SetFile[]> {
    const out: SetFile[] = [];
    let i = 0;
    for (const p of picked) {
      i++;
      const r = await this.host.busy(`Reading sheets (${i} of ${picked.length})…`, () => readSheets(p.file));
      if (!r) {
        this.host.toast(`Skipped “${p.file.name}”: it isn't a PDF ScottPDF can read, or it has a password.`);
        continue;
      }
      out.push({ name: p.file.name, pages: r.pages, sheets: r.sheets, ...(p.handle ? { handle: p.handle } : { blob: p.file }) });
    }
    return out;
  }

  async create(): Promise<void> {
    const picked = await this.pickFiles();
    if (!picked.length) return;
    const files = await this.readFiles(picked);
    if (!files.length) return;
    const v = await openForm({
      title: "New set",
      description: `${files.length} file${files.length === 1 ? "" : "s"}, ${files.reduce((n, f) => n + f.sheets.filter((s) => s.number).length, 0)} sheet numbers found.`,
      fields: [{ kind: "text", key: "name", label: "Name", value: commonName(files.map((f) => f.name)), required: true }],
      submitLabel: "Make set",
    });
    if (!v) return;
    const set: SheetSet = { id: crypto.randomUUID(), name: String(v.name).trim(), files: sortFiles(files), created: Date.now() };
    try {
      await this.save(set);
    } catch (err) {
      // Some browsers can't store files in IndexedDB: the set still works until ScottPDF closes.
      console.error(err);
      this.host.toast("This browser couldn't remember the set, so it lasts until you close ScottPDF.");
    }
    this.sets.push(set);
    this.open.add(set.id);
    saveOpen(this.open);
    this.render();
  }

  private async addFiles(set: SheetSet): Promise<void> {
    const picked = (await this.pickFiles()).filter((p) => !set.files.some((f) => f.name === p.file.name));
    if (!picked.length) return;
    set.files = sortFiles([...set.files, ...(await this.readFiles(picked))]);
    await this.keep(set);
    this.render();
  }

  private async reread(set: SheetSet): Promise<void> {
    for (const file of set.files) {
      const f = await this.fileOf(file);
      if (!f) continue;
      const r = await this.host.busy(`Reading ${file.name}…`, () => readSheets(f));
      if (r) Object.assign(file, r);
    }
    await this.keep(set);
    this.render();
    this.host.toast(`Read the sheets of ${set.files.length} file${set.files.length === 1 ? "" : "s"} again.`);
  }

  /** Batch link: every reference to a sheet anywhere in the set becomes a link to it. */
  private async linkAll(set: SheetSet): Promise<void> {
    const open = new Set(this.host.openNames().map((n) => n.toLowerCase()));
    const busyFiles = set.files.filter((f) => open.has(f.name.toLowerCase()));
    if (busyFiles.length) {
      this.host.toast(`Close ${busyFiles.map((f) => `“${f.name}”`).join(", ")} first (save any changes), so linking doesn't overwrite your work.`);
      return;
    }
    const writable = set.files.every((f) => f.handle);
    const ok = await confirmDialog(
      "Link sheets across the set?",
      `Every reference like A-201 or 3/A-501 in the ${set.files.length} files becomes a link to that sheet, in its own file or another one in the set. ` +
        (writable ? "The files are saved in place (existing links are kept)." : "This browser can't save files in place, so the linked files are downloaded: keep them together in one folder.") +
        " Links to other files work in Acrobat and Bluebeam too when the files are in the same folder.",
      "Link sheets",
    );
    if (!ok) return;
    let links = 0;
    let changed = 0;
    for (const file of set.files) {
      const f = await this.fileOf(file);
      if (!f) continue;
      const sheets = file.sheets.filter((s) => s.number).map((s) => ({ page: s.page, number: s.number }));
      const external = set.files.filter((o) => o !== file).flatMap((o) => o.sheets.filter((s) => s.number).map((s) => ({ number: s.number, file: o.name, page: s.page })));
      const result = await this.host.busy(`Linking ${file.name}…`, async () => {
        const engine = new Engine();
        try {
          const data = await f.arrayBuffer();
          const res = await engine.call("open", { data, kind: "pdf" }, [data]);
          if (res.status !== "ok") return null;
          let count = 0;
          try {
            const info = await engine.call("edit", { op: "link-sheets", sheets, external });
            count = (info as { count?: number }).count ?? 0;
          } catch {
            return { count: 0, data: null };
          }
          const saved = await engine.call("save", {});
          return { count, data: saved.data };
        } finally {
          engine.terminate();
        }
      });
      if (!result?.data || !result.count) continue;
      links += result.count;
      changed++;
      if (!(file.handle && (await write(file.handle, result.data)))) {
        download(result.data, file.name);
        if (!file.handle) file.blob = new Blob([result.data], { type: "application/pdf" });
      }
    }
    await this.keep(set);
    this.host.toast(links ? `Made ${links} link${links === 1 ? "" : "s"} in ${changed} file${changed === 1 ? "" : "s"}.` : "No references to sheets in this set were found to link.");
  }

  private async rename(set: SheetSet): Promise<void> {
    const v = await openForm({ title: "Rename set", fields: [{ kind: "text", key: "name", label: "Name", value: set.name, required: true }], submitLabel: "Rename" });
    if (!v) return;
    set.name = String(v.name).trim();
    await this.keep(set);
    this.render();
  }

  private async remove(set: SheetSet): Promise<void> {
    if (!(await confirmDialog(`Remove “${set.name}”?`, "The set is forgotten. Its files aren't touched.", "Remove set"))) return;
    await store("readwrite", (s) => s.delete(set.id)).catch(() => undefined);
    this.sets = this.sets.filter((s) => s !== set);
    this.render();
  }

  private async removeFile(set: SheetSet, file: SetFile): Promise<void> {
    set.files = set.files.filter((f) => f !== file);
    await this.keep(set);
    this.render();
  }

  render(): void {
    const q = norm(this.filter);
    if (!this.sets.length) {
      this.list.innerHTML = `<p class="sidebar-empty">No sets yet. Make one from the PDFs of a drawing set to move between their sheets and link them together.</p>`;
      return;
    }
    const cur = this.host.currentName();
    const frag = document.createDocumentFragment();
    for (const set of this.sets) {
      const expanded = this.open.has(set.id) || !!q;
      const el = document.createElement("div");
      el.className = "set";
      const count = set.files.reduce((n, f) => n + f.pages, 0);
      el.innerHTML = `
        <div class="set-head">
          <button class="set-toggle" aria-expanded="${expanded}"><span class="set-caret">${expanded ? "▾" : "▸"}</span><strong>${esc(set.name)}</strong><span class="set-meta">${set.files.length} files · ${count} sheets</span></button>
          <button class="icon-btn set-more" title="Set options" aria-label="Options for ${esc(set.name)}">⋯</button>
        </div>
        <div class="set-actions" hidden>
          <button class="link" data-act="link">Link sheets</button>
          <button class="link" data-act="add">Add files…</button>
          <button class="link" data-act="reread">Read sheets again</button>
          <button class="link" data-act="rename">Rename</button>
          <button class="link danger" data-act="remove">Remove set</button>
        </div>`;
      el.querySelector(".set-toggle")!.addEventListener("click", () => {
        if (this.open.has(set.id)) this.open.delete(set.id);
        else this.open.add(set.id);
        saveOpen(this.open);
        this.render();
      });
      const actions = el.querySelector<HTMLElement>(".set-actions")!;
      el.querySelector(".set-more")!.addEventListener("click", () => (actions.hidden = !actions.hidden));
      const act = (name: string, fn: () => Promise<void>) => actions.querySelector(`[data-act="${name}"]`)!.addEventListener("click", () => void fn());
      act("link", () => this.linkAll(set));
      act("add", () => this.addFiles(set));
      act("reread", () => this.reread(set));
      act("rename", () => this.rename(set));
      act("remove", () => this.remove(set));
      if (expanded) {
        const ul = document.createElement("ul");
        ul.className = "set-files";
        for (const file of set.files) {
          const sheets = file.sheets.length ? file.sheets : Array.from({ length: file.pages }, (_, page) => ({ page, number: "", title: "" }));
          const shown = q ? sheets.filter((s) => norm(s.number).includes(q) || norm(s.title).includes(q) || norm(file.name).includes(q)) : sheets;
          if (q && !shown.length) continue;
          const li = document.createElement("li");
          li.className = "set-file" + (file.name === cur ? " current" : "");
          li.innerHTML = `<div class="set-file-name"><span title="${esc(file.name)}">${esc(file.name)}</span><button class="icon-btn" title="Remove from set" aria-label="Remove ${esc(file.name)} from the set">×</button></div>`;
          li.querySelector("button")!.addEventListener("click", () => void this.removeFile(set, file));
          const sl = document.createElement("ul");
          sl.className = "set-sheets";
          for (const s of shown) {
            const b = document.createElement("button");
            b.className = "set-sheet";
            b.innerHTML = `<b>${esc(s.number || `p. ${s.page + 1}`)}</b><span>${esc(s.title)}</span>`;
            b.title = `Open ${file.name} at ${s.number || `page ${s.page + 1}`}`;
            b.addEventListener("click", () => void this.openSheet(file, s.page));
            const item = document.createElement("li");
            item.append(b);
            sl.append(item);
          }
          li.append(sl);
          ul.append(li);
        }
        el.append(ul);
      }
      frag.append(el);
    }
    this.list.replaceChildren(frag);
  }
}

async function write(handle: FileHandle, data: ArrayBuffer): Promise<boolean> {
  try {
    if (handle.queryPermission && (await handle.queryPermission({ mode: "readwrite" })) !== "granted") {
      if (!handle.requestPermission || (await handle.requestPermission({ mode: "readwrite" })) !== "granted") return false;
    }
    const w = await handle.createWritable();
    await w.write(data);
    await w.close();
    return true;
  } catch (err) {
    console.error(err);
    return false;
  }
}

/** Files in order of their first sheet number (G, C, A, S, M, E, P… as sets usually go), else by name. */
function sortFiles(files: SetFile[]): SetFile[] {
  const first = (f: SetFile) => f.sheets.find((s) => s.number)?.number ?? f.name;
  return [...files].sort((a, b) => first(a).localeCompare(first(b), undefined, { numeric: true, sensitivity: "base" }));
}

/** A name for a set from its files' names: what they have in common, else "Drawing set". */
function commonName(names: string[]): string {
  const stems = names.map((n) => n.replace(/\.pdf$/i, ""));
  if (stems.length === 1) return stems[0];
  let p = stems[0];
  for (const s of stems) while (p && !s.startsWith(p)) p = p.slice(0, -1);
  p = p.replace(/[\s_\-.]+$/, "");
  return p.length >= 3 ? p : "Drawing set";
}
