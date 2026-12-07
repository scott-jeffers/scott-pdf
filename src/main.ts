import "./styles.css";
import { registerSW } from "virtual:pwa-register";
import { Annotator, css, type Style, type ToolId } from "./annotate";
import { CommentsPanel } from "./comments";
import { confirmDialog } from "./dialog";
import { FormLayer } from "./formfields";
import { getSignature, imageSize } from "./sign";
import { prepareForPdf, sourceKind } from "./convert";
import { DEFAULT_SCALE, area as polyArea, chooseScale, formatArea, formatLength, length as polyLength } from "./measure";
import { Engine } from "./engine/client";
import type { DocumentInfo, EditOp, FileKind, OpenResult, SaveOptions } from "./engine/protocol";
import { Organizer } from "./organizer";
import { Search } from "./search";
import { buildToolsMenu, extractPages, type ToolContext } from "./tools";
import { baseName, download, fileKind, sniffKind } from "./util";
import { Viewer, type ZoomMode } from "./viewer";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const engine = new Engine();
const viewer = new Viewer(
  engine,
  { scroller: $("scroller"), pages: $("pages"), thumbs: $("thumbs"), outline: $("outline") },
  {
    onPageChange: updatePageControls,
    onZoomChange: updateZoomControls,
    onPageShown: (page, layer) => {
      void annotator.pageShown(page, layer);
      void formLayer.pageShown(page);
    },
    onPageHidden: (page, layer) => {
      annotator.pageHidden(page, layer);
      formLayer.pageHidden(page);
    },
  },
);

const search = new Search(engine, viewer, {
  bar: $("searchbar"),
  input: $<HTMLInputElement>("search-input"),
  count: $("search-count"),
  prev: $<HTMLButtonElement>("search-prev"),
  next: $<HTMLButtonElement>("search-next"),
  close: $<HTMLButtonElement>("search-close"),
  toggle: $("search-toggle"),
});

const organizer = new Organizer(engine, $("organizer"), $("org-grid"), $("org-status"), {
  edit: (op) => edit(op),
  extract: (pages) => void extractPages(toolContext, pages),
  insertFiles: (at) => pickInsertFiles(at),
  close: () => setOrganize(false),
});

// ---- Markup -------------------------------------------------------------------

function authorName(): string {
  try {
    return localStorage.getItem("scottpdf.author") ?? "";
  } catch {
    return "";
  }
}

const annotator: Annotator = new Annotator(engine, viewer, $("pages"), {
  edit: (op) => edit(op),
  signature: (kind) => getSignature(kind),
  editText: (page, x, y, mode, style) => void openTextEditor(page, x, y, mode, style),
  measureLabel(page, kind, pts) {
    const scale = state.info?.scales[page] ?? DEFAULT_SCALE;
    if (kind === "area") return `${formatArea(polyArea(pts), scale)}`;
    return formatLength(polyLength(pts), scale);
  },
  async measure(page, kind, pts, style) {
    if (!state.info) return;
    if (kind === "calibrate") {
      const res = await chooseScale(state.info.scales[page], polyLength(pts));
      if (res) await setScale(page, res);
      return;
    }
    const scale = state.info.scales[page] ?? DEFAULT_SCALE;
    if (!state.info.scales[page] && !scaleHintShown) {
      scaleHintShown = true;
      toast("No scale set for this page, so measuring at full size. Set one with the Scale tool.");
    }
    let label: string;
    if (kind === "count") {
      countIndex++;
      label = `Count ${countIndex}`;
    } else if (kind === "area") label = `${formatArea(polyArea(pts), scale)} (perimeter ${formatLength(polyLength(pts, true), scale)})`;
    else label = formatLength(polyLength(pts), scale);
    await edit({ op: "measure", page, kind, points: pts, label, color: style.color, width: style.width || 1, author: authorName() || undefined });
  },
  author: authorName,
  onChange: () => comments.refresh(),
  onToolChange: (tool, style) => showToolState(tool, style),
  onSelect: (a) => {
    if (a) showStyle({ color: (a.type === "FreeText" ? a.textColor : a.color) ?? [0, 0, 0], fill: a.interior, opacity: a.opacity, width: a.borderWidth, fontSize: a.fontSize ?? 12, stamp: "" }, a.type);
    else showToolState(annotator.tool, annotator.style);
  },
});

const formLayer: FormLayer = new FormLayer(engine, viewer, {
  edit: (op) => edit(op),
  async sign(field) {
    const png = await getSignature("signature");
    if (!png) return;
    const { width, height } = await imageSize(png);
    const k = Math.min(field.rect.width / width, field.rect.height / height);
    const w = width * k;
    const h = height * k;
    await edit({
      op: "annot-add",
      page: field.page,
      spec: { type: "Stamp", image: png, rect: { x: field.rect.x + (field.rect.width - w) / 2, y: field.rect.y + (field.rect.height - h) / 2, width: w, height: h }, author: authorName() || undefined },
    });
  },
});

// ---- Editing page text ------------------------------------------------------------

const FONT_CSS: Record<string, string> = { sans: "Helvetica, Arial, sans-serif", serif: '"Times New Roman", Times, serif', mono: '"Courier New", Courier, monospace' };

async function openTextEditor(page: number, x: number, y: number, mode: "edit" | "add", style: Style): Promise<void> {
  if (!state.info) return;
  document.querySelector(".text-editor")?.remove();
  const run =
    mode === "edit"
      ? await engine.call("text-at", { page, x, y })
      : {
          text: "",
          rect: { x, y, width: 220, height: style.fontSize * 1.3 },
          x,
          baseline: y + style.fontSize * 0.85,
          size: style.fontSize,
          family: "sans" as const,
          bold: false,
          italic: false,
          color: style.color,
          horizontal: true,
        };
  if (!run) {
    toast("There's no text there to edit. Click on a line of text, or use Add text.");
    return;
  }
  if (!run.horizontal) {
    toast("Editing rotated or vertical text isn't supported yet.");
    return;
  }
  const layer = viewer.pageLayer(page);
  if (!layer) return;
  const ed = document.createElement("div");
  ed.className = "text-editor";
  ed.contentEditable = "plaintext-only";
  ed.spellcheck = true;
  ed.textContent = run.text;
  Object.assign(ed.style, {
    left: `${run.rect.x - 1}px`,
    top: `${run.rect.y - 1}px`,
    minWidth: `${Math.max(run.rect.width + 2, 60)}px`,
    minHeight: `${run.rect.height + 2}px`,
    fontSize: `${run.size}px`,
    lineHeight: `${run.rect.height}px`,
    fontFamily: FONT_CSS[run.family],
    fontWeight: run.bold ? "bold" : "normal",
    fontStyle: run.italic ? "italic" : "normal",
    color: css(run.color),
  });
  layer.append(ed);
  ed.focus();
  const sel = window.getSelection();
  sel?.selectAllChildren(ed);
  let done = false;
  const finish = async (commit: boolean) => {
    if (done) return;
    done = true;
    const text = (ed.innerText ?? "").replace(/\n$/, "");
    ed.remove();
    if (!commit) return;
    if (mode === "edit" && text !== run.text) await edit({ op: "text-replace", page, run, text });
    if (mode === "add" && text.trim()) {
      await edit({ op: "text-add", page, x: run.x, baseline: run.baseline, text, font: "Helvetica", size: run.size, color: run.color });
    }
  };
  ed.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") void finish(false);
    else if (e.key === "Enter" && !e.shiftKey && mode === "edit") {
      e.preventDefault();
      void finish(true);
    }
  });
  ed.addEventListener("pointerdown", (e) => e.stopPropagation());
  ed.addEventListener("blur", () => void finish(true));
}

let scaleHintShown = false;
let countIndex = 0;

async function setScale(page: number, res: { scale: import("./engine/protocol").PageScale | null; allPages: boolean }): Promise<void> {
  if (!state.info) return;
  const pages = res.allPages ? [...Array(state.info.pageCount).keys()] : [page];
  await edit({ op: "set-scale", pages, scale: res.scale });
  toast(res.scale ? `Scale set: ${res.scale.label}` : "Scale removed.");
}

const comments: CommentsPanel = new CommentsPanel(engine, $("comments"), {
  edit: (op) => edit(op),
  reveal: (page, id) => {
    if (!document.body.classList.contains("marking")) setMarkup(true);
    void annotator.reveal(page, id);
  },
  author: authorName,
  setAuthor: (name) => {
    try {
      localStorage.setItem("scottpdf.author", name);
    } catch {
      /* storage unavailable */
    }
  },
  fileName: () => state.name,
  toast: (m) => toast(m),
});

const TOOL_HINTS: Partial<Record<ToolId, string>> = {
  select: "Click a markup to select it · drag to move · double-click to edit · Del to delete · right-click a form field for its properties",
  redact: "Drag across text or draw a box · then Tools → Apply redactions",
  sign: "Click or drag where your signature goes",
  initials: "Click or drag where your initials go",
  "field-text": "Drag a box for the text field",
  "field-check": "Click where the checkbox goes",
  "field-radio": "Click where the option goes · give options in a group the same name",
  "field-combo": "Drag a box for the dropdown",
  "field-sig": "Drag a box for the signature field",
  "m-scale": "Draw along a dimension you know the length of",
  "m-distance": "Drag to measure a distance",
  "m-perimeter": "Click each point · double-click or Enter to finish",
  "m-area": "Click around the area · double-click or Enter to finish",
  "m-count": "Click each item to count it",
  "edit-text": "Click a line of text to change it · Enter to save · Esc to cancel",
  "add-text": "Click where the new text goes · it becomes part of the page, not a comment",
  highlight: "Drag across text · drag a box on scans",
  underline: "Drag across text",
  strikeout: "Drag across text",
  squiggly: "Drag across text",
  note: "Click where the note goes",
  text: "Drag a box or click, then type",
  stamp: "Click or drag where the stamp goes",
  polygon: "Click each corner · double-click or Enter to finish",
  polyline: "Click each point · double-click or Enter to finish",
  cloud: "Click around the area · double-click or Enter to finish",
  ink: "Draw with the mouse, pen or finger",
};

const toHex = (c: [number, number, number]) => "#" + c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
const fromHex = (h: string): [number, number, number] => {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

function showToolState(tool: ToolId, style: Style): void {
  for (const b of document.querySelectorAll<HTMLElement>(".tool-btn")) b.setAttribute("aria-pressed", String(b.dataset.tool === tool));
  $("markup-hint").textContent = TOOL_HINTS[tool] ?? "";
  showStyle(style, tool);
}

/** Show the style controls that matter for a tool or a selected markup type. */
function showStyle(style: Style, kind: string): void {
  const k = kind.toLowerCase();
  const shapes = ["rect", "ellipse", "polygon", "cloud", "square", "circle"];
  const stroked = [...shapes, "line", "arrow", "polyline", "ink"];
  const visible: Record<string, boolean> = {
    width: stroked.includes(k),
    fill: shapes.includes(k),
    font: k === "text" || k === "freetext",
    stamp: k === "stamp",
    opacity: k !== "select",
  };
  for (const el of document.querySelectorAll<HTMLElement>(".style-field")) el.hidden = !visible[el.dataset.for!];
  document.querySelector<HTMLElement>(".swatches")!.hidden = k === "select";
  const hex = toHex(style.color);
  for (const s of document.querySelectorAll<HTMLElement>(".swatch")) s.classList.toggle("on", s.dataset.color === hex);
  $<HTMLInputElement>("style-color").value = hex;
  $<HTMLSelectElement>("style-width").value = String(style.width);
  $<HTMLSelectElement>("style-fill").value = style.fill ? toHex(style.fill) : "";
  $<HTMLSelectElement>("style-font").value = String(style.fontSize);
  $<HTMLSelectElement>("style-opacity").value = String(style.opacity);
  if (style.stamp) $<HTMLSelectElement>("style-stamp").value = style.stamp;
  void css;
}

function setMarkup(on: boolean): void {
  if (on && !state.info) return;
  document.body.classList.toggle("marking", on);
  $("markup-bar").hidden = !on;
  $("markup-btn").setAttribute("aria-pressed", String(on));
  if (!on) annotator.setTool("select");
  else showToolState(annotator.tool, annotator.style);
}

$("markup-btn").addEventListener("click", () => setMarkup($("markup-bar").hidden));
for (const b of document.querySelectorAll<HTMLElement>(".tool-btn")) b.addEventListener("click", () => annotator.setTool(b.dataset.tool as ToolId));
for (const s of document.querySelectorAll<HTMLElement>(".swatch")) s.addEventListener("click", () => void annotator.setStyle({ color: fromHex(s.dataset.color!) }).then(refreshStyle));
$("style-color").addEventListener("change", (e) => void annotator.setStyle({ color: fromHex((e.target as HTMLInputElement).value) }).then(refreshStyle));
$("style-width").addEventListener("change", (e) => void annotator.setStyle({ width: Number((e.target as HTMLSelectElement).value) }));
$("style-fill").addEventListener("change", (e) => {
  const v = (e.target as HTMLSelectElement).value;
  void annotator.setStyle({ fill: v ? fromHex(v) : null });
});
$("style-font").addEventListener("change", (e) => void annotator.setStyle({ fontSize: Number((e.target as HTMLSelectElement).value) }));
$("style-opacity").addEventListener("change", (e) => void annotator.setStyle({ opacity: Number((e.target as HTMLSelectElement).value) }));
$("style-stamp").addEventListener("change", (e) => void annotator.setStyle({ stamp: (e.target as HTMLSelectElement).value }));
function refreshStyle(): void {
  const a = annotator.selection;
  if (!a) showToolState(annotator.tool, annotator.style);
}

const fileInput = $<HTMLInputElement>("file-input");
const insertInput = $<HTMLInputElement>("insert-input");
const pageInput = $<HTMLInputElement>("page-input");
const zoomSelect = $<HTMLSelectElement>("zoom-select");
const zoomCustom = $<HTMLOptionElement>("zoom-custom");
const passwordDialog = $<HTMLDialogElement>("password-dialog");
const passwordInput = $<HTMLInputElement>("password-input");

/** The open document, as far as the interface is concerned. */
const state = {
  info: null as DocumentInfo | null,
  name: "",
  size: 0,
  /** Where Save writes, when the browser lets us write back to the file. */
  handle: null as FileSystemFileHandleLike | null,
};

interface FileSystemFileHandleLike {
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: BlobPart): Promise<void>; close(): Promise<void> }>;
  queryPermission?(o: { mode: string }): Promise<string>;
  requestPermission?(o: { mode: string }): Promise<string>;
}

type PickerWindow = Window & {
  showOpenFilePicker?(o: unknown): Promise<FileSystemFileHandleLike[]>;
  showSaveFilePicker?(o: unknown): Promise<FileSystemFileHandleLike>;
};
const pickerWindow = window as PickerWindow;

const PDF_TYPES = [{ description: "PDF documents", accept: { "application/pdf": [".pdf"] } }];
const OPEN_TYPES = [
  {
    description: "PDFs and images",
    accept: {
      "application/pdf": [".pdf"],
      "image/*": [".png", ".jpg", ".jpeg", ".gif", ".bmp", ".tif", ".tiff", ".webp"],
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
      "application/vnd.openxmlformats-officedocument.presentationml.presentation": [".pptx"],
      "text/html": [".html", ".htm"],
      "text/plain": [".txt", ".md", ".csv"],
      "application/epub+zip": [".epub"],
    },
  },
];

// ---- Opening files ----------------------------------------------------------

async function kindOf(file: File): Promise<FileKind | null> {
  return fileKind(file) ?? sniffKind(new Uint8Array(await file.slice(0, 1024).arrayBuffer()));
}

/** Open one PDF, or several files (merged in order), or images (made into a PDF). */
async function openFiles(files: File[], handle: FileSystemFileHandleLike | null = null): Promise<void> {
  if (!files.length) return;
  if (!(await confirmDiscard())) return;
  const convertKind = files.length === 1 && !fileKind(files[0]) ? sourceKind(files[0].name, files[0].type) : null;
  if (convertKind) return openConverted(files[0], convertKind);
  const kinds = await Promise.all(files.map(kindOf));
  const bad = files.find((_, i) => !kinds[i]);
  if (bad) {
    toast(`“${bad.name}” isn't a PDF or an image ScottPDF can open.`);
    return;
  }
  const first = files[0];
  setLoading(files.length > 1 ? `Opening ${files.length} files…` : `Opening ${first.name}…`);
  try {
    search.reset();
    annotator.reset();
    formLayer.reset();
    comments.clear();
    viewer.clear();
    if (organizer.isOpen) setOrganize(false);
    let result: OpenResult;
    const allImages = kinds.every((k) => k === "image");
    if (allImages) {
      const images = await Promise.all(files.map((f) => f.arrayBuffer()));
      result = await engine.call("open-images", { images }, images);
    } else {
      const data = await first.arrayBuffer();
      result = await engine.call("open", { data, kind: kinds[0]! }, [data]);
    }
    while (result.status !== "ok") {
      setLoading(null);
      const password = await askPassword(result);
      if (password === null) {
        await engine.call("close", {});
        showWelcome();
        return;
      }
      setLoading("Unlocking…");
      result = await engine.call("unlock", { password });
    }
    const merged = files.length > 1;
    state.name = allImages ? `${baseName(first.name)}.pdf` : merged ? `${baseName(first.name)}-merged.pdf` : first.name;
    state.size = merged || allImages ? 0 : first.size;
    state.handle = merged || allImages || kinds[0] !== "pdf" ? null : handle;
    showDocument(result.info);
    if (!allImages && merged) await insertFiles(result.info.pageCount, files.slice(1));
  } catch (err) {
    console.error(err);
    toast(`Couldn't open “${first.name}”. ${errorText(err)}`);
    showWelcome();
  } finally {
    setLoading(null);
  }
}

/** Open a Word, Excel, PowerPoint, HTML, Markdown, text or e-book file as a new PDF. */
async function openConverted(file: File, kind: NonNullable<ReturnType<typeof sourceKind>>): Promise<void> {
  setLoading(`Converting ${file.name} to PDF…`);
  try {
    search.reset();
    annotator.reset();
    formLayer.reset();
    comments.clear();
    viewer.clear();
    if (organizer.isOpen) setOrganize(false);
    const prepared = await prepareForPdf(file, kind);
    const result = await engine.call("open-reflow", prepared, [prepared.data]);
    if (result.status !== "ok") throw new Error("conversion failed");
    state.name = `${baseName(file.name)}.pdf`;
    state.size = 0;
    state.handle = null;
    showDocument(result.info);
    if (kind === "pptx" || kind === "other-office") toast("Converted. Presentations and this format keep their text but not their layout or pictures.");
  } catch (err) {
    console.error(err);
    toast(`Couldn't convert “${file.name}”. ${err instanceof Error && err.message !== "conversion failed" ? err.message : "The file may be damaged or unsupported."}`);
    showWelcome();
  } finally {
    setLoading(null);
  }
}

function errorText(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return /password/i.test(msg) ? msg : "The file may be damaged or in an unsupported format.";
}

async function chooseFiles(): Promise<void> {
  if (pickerWindow.showOpenFilePicker) {
    try {
      const handles = await pickerWindow.showOpenFilePicker({ multiple: true, types: OPEN_TYPES, id: "scottpdf-open" });
      const files = await Promise.all(handles.map((h) => h.getFile()));
      await openFiles(files, handles.length === 1 ? handles[0] : null);
    } catch (err) {
      if ((err as DOMException).name !== "AbortError") fileInput.click();
    }
  } else fileInput.click();
}

function showDocument(info: DocumentInfo): void {
  document.body.classList.add("has-doc");
  $("welcome").hidden = true;
  $<HTMLButtonElement>("toggle-sidebar").disabled = false;
  viewer.load(info);
  applyInfo(info, false);
  $("scroller").focus({ preventScroll: true });
}

function showWelcome(): void {
  state.info = null;
  state.name = "";
  state.size = 0;
  state.handle = null;
  search.close();
  if (organizer.isOpen) setOrganize(false);
  setMarkup(false);
  annotator.reset();
  comments.clear();
  $<HTMLButtonElement>("toggle-sidebar").disabled = true;
  document.body.classList.remove("has-doc");
  $("welcome").hidden = false;
  $("doc-title").textContent = "";
  document.title = "ScottPDF — free PDF editor, nothing uploaded";
}

/** Bring the interface up to date with the document. */
function applyInfo(info: DocumentInfo, reloadViews: boolean | number[] = true): void {
  const before = state.info;
  state.info = info;
  if (reloadViews) {
    const samePages =
      !!before && before.pageCount === info.pageCount && before.pages.every((p, i) => p.width === info.pages[i].width && p.height === info.pages[i].height && p.x0 === info.pages[i].x0 && p.y0 === info.pages[i].y0);
    if (samePages) {
      // Same pages, new content: redraw in place without rebuilding the view.
      const pages = Array.isArray(reloadViews) ? reloadViews : undefined;
      viewer.update(info);
      viewer.refresh(pages);
      void annotator.reload(pages);
      void formLayer.reload(pages);
      if (organizer.isOpen) organizer.load(info, organizer.selection);
    } else {
      search.reset();
      annotator.reset();
      formLayer.reset();
      viewer.load(info, { page: viewer.currentPage });
      if (organizer.isOpen) organizer.load(info, organizer.selection);
    }
    comments.refresh();
  }
  const h = info.history;
  const undo = $<HTMLButtonElement>("undo-btn");
  const redo = $<HTMLButtonElement>("redo-btn");
  undo.disabled = !h.canUndo;
  redo.disabled = !h.canRedo;
  undo.title = h.undoLabel ? `Undo ${h.undoLabel.toLowerCase()} (Ctrl+Z)` : "Undo (Ctrl+Z)";
  redo.title = h.redoLabel ? `Redo ${h.redoLabel.toLowerCase()} (Ctrl+Shift+Z)` : "Redo (Ctrl+Shift+Z)";
  const title = info.title && info.title.length < 120 ? info.title : state.name;
  $("doc-title").textContent = (h.dirty ? "• " : "") + title;
  $("doc-title").title = state.name + (h.dirty ? " — unsaved changes" : "");
  document.title = `${h.dirty ? "• " : ""}${title} — ScottPDF`;
  $("save-btn").classList.toggle("attention", h.dirty);
}

function askPassword(result: Exclude<OpenResult, { status: "ok" }>): Promise<string | null> {
  $("password-message").textContent =
    result.status === "wrong-password"
      ? "That password didn't work. Try again."
      : "Enter the password to open it. It stays on this device.";
  passwordInput.value = "";
  passwordDialog.showModal();
  passwordInput.focus();
  return new Promise((resolve) => {
    const done = (value: string | null) => {
      passwordDialog.close();
      $("password-form").removeEventListener("submit", onSubmit);
      $("password-cancel").removeEventListener("click", onCancel);
      passwordDialog.removeEventListener("cancel", onCancel);
      resolve(value);
    };
    const onSubmit = (e: Event) => {
      e.preventDefault();
      done(passwordInput.value);
    };
    const onCancel = (e: Event) => {
      e.preventDefault();
      done(null);
    };
    $("password-form").addEventListener("submit", onSubmit);
    $("password-cancel").addEventListener("click", onCancel);
    passwordDialog.addEventListener("cancel", onCancel);
  });
}

async function confirmDiscard(): Promise<boolean> {
  if (!state.info?.history.dirty) return true;
  return confirmDialog("Discard unsaved changes?", `“${state.name}” has changes that haven't been saved.`, "Discard changes");
}

$("open-btn").addEventListener("click", () => void chooseFiles());
$("welcome-open").addEventListener("click", () => void chooseFiles());
fileInput.addEventListener("change", () => {
  const files = Array.from(fileInput.files ?? []);
  fileInput.value = "";
  void openFiles(files);
});

// ---- Editing ------------------------------------------------------------------

let busyDepth = 0;
async function busy<T>(label: string, fn: () => Promise<T>): Promise<T> {
  busyDepth++;
  const timer = setTimeout(() => setLoading(label), 150);
  try {
    return await fn();
  } finally {
    clearTimeout(timer);
    if (--busyDepth === 0) setLoading(null);
  }
}

async function edit(op: EditOp): Promise<(DocumentInfo & { createdId?: number }) | null> {
  if (!state.info) return null;
  try {
    const transfer = op.op === "insert-file" ? [op.data] : [];
    const info = await busy("Working…", () => engine.call("edit", op, transfer));
    const pages =
      op.op === "annot-add" || op.op === "annot-update" || op.op.startsWith("field-")
        ? [(op as { page: number }).page]
        : op.op === "annot-delete"
          ? [...new Set(op.items.map((i) => i.page))]
          : true;
    applyInfo(info, pages);
    return info;
  } catch (err) {
    console.error(err);
    toast(err instanceof Error ? err.message : "That didn't work.");
    return null;
  }
}

async function undo(): Promise<void> {
  if (!state.info?.history.canUndo) return;
  const label = state.info.history.undoLabel;
  applyInfo(await busy("Undoing…", () => engine.call("undo", {})));
  if (label) toast(`Undid ${label.toLowerCase()}.`);
}

async function redo(): Promise<void> {
  if (!state.info?.history.canRedo) return;
  const label = state.info.history.redoLabel;
  applyInfo(await busy("Redoing…", () => engine.call("redo", {})));
  if (label) toast(`Redid ${label.toLowerCase()}.`);
}

async function insertFiles(at: number, files: File[]): Promise<void> {
  let pos = at;
  for (const file of files) {
    const kind = await kindOf(file);
    if (!kind) {
      toast(`Skipped “${file.name}”: not a PDF or image.`);
      continue;
    }
    const before = state.info?.pageCount ?? 0;
    const data = await file.arrayBuffer();
    try {
      const info = await busy(`Adding ${file.name}…`, () => engine.call("edit", { op: "insert-file", at: pos, data, kind }, [data]));
      applyInfo(info);
      pos += info.pageCount - before;
    } catch (err) {
      if (/password/i.test(String(err))) {
        const password = await askPassword({ status: "needs-password" });
        if (password !== null) {
          const again = await file.arrayBuffer();
          try {
            const info = await busy(`Adding ${file.name}…`, () => engine.call("edit", { op: "insert-file", at: pos, data: again, kind, password }, [again]));
            applyInfo(info);
            pos += info.pageCount - before;
            continue;
          } catch {
            /* fall through */
          }
        }
      }
      toast(`Couldn't add “${file.name}”. ${errorText(err)}`);
    }
  }
  if (pos > at) toast(`Added ${pos - at} page${pos - at === 1 ? "" : "s"}.`);
}

let insertAt = 0;
function pickInsertFiles(at: number): void {
  insertAt = at;
  insertInput.click();
}
insertInput.addEventListener("change", () => {
  const files = Array.from(insertInput.files ?? []);
  insertInput.value = "";
  void insertFiles(insertAt, files);
});

// ---- Saving -------------------------------------------------------------------

async function writeHandle(handle: FileSystemFileHandleLike, data: ArrayBuffer): Promise<boolean> {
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

/** Ask where to save. Returns a handle, "download" when the browser can't ask, or null if cancelled. */
async function pickSaveTarget(name: string): Promise<FileSystemFileHandleLike | "download" | null> {
  if (!pickerWindow.showSaveFilePicker) return "download";
  try {
    return await pickerWindow.showSaveFilePicker({ suggestedName: name, types: PDF_TYPES, id: "scottpdf-save" });
  } catch (err) {
    return (err as DOMException).name === "AbortError" ? null : "download";
  }
}

async function save(): Promise<void> {
  if (!state.info) return;
  if (!state.handle) return saveAs();
  const { data, info } = await busy("Saving…", () => engine.call("save", {}));
  if (await writeHandle(state.handle, data)) {
    state.size = data.byteLength;
    applyInfo(info, false);
    toast(`Saved “${state.handle.name}”.`);
  } else {
    toast("Couldn't write to the original file. Choose where to save it.");
    state.handle = null;
    await saveAs();
  }
}

async function saveAs(): Promise<void> {
  if (!state.info) return;
  const target = await pickSaveTarget(state.name);
  if (!target) return;
  const { data, info } = await busy("Saving…", () => engine.call("save", {}));
  if (target === "download") download(data, state.name);
  else if (!(await writeHandle(target, data))) {
    toast("Couldn't save there. Downloading instead.");
    download(data, state.name);
  } else {
    state.handle = target;
    state.name = target.name;
  }
  state.size = data.byteLength;
  applyInfo(info, false);
}

/** Save a copy (compressed, protected…) without changing where Save writes. Returns its size. */
async function saveCopy(opts: SaveOptions, name: string, markSaved: boolean): Promise<number | null> {
  const target = await pickSaveTarget(name);
  if (!target) return null;
  const { data, info } = await busy("Saving…", () => engine.call("save", { ...opts, markSaved }));
  const size = data.byteLength;
  if (target === "download") download(data, name);
  else if (!(await writeHandle(target, data))) download(data, name);
  applyInfo(info, false);
  return size;
}

$("save-btn").addEventListener("click", () => void save());
$("save-as-btn").addEventListener("click", () => void saveAs());
$("undo-btn").addEventListener("click", () => void undo());
$("redo-btn").addEventListener("click", () => void redo());

window.addEventListener("beforeunload", (e) => {
  if (state.info?.history.dirty) {
    e.preventDefault();
    e.returnValue = "";
  }
});

// ---- Organize and tools -------------------------------------------------------

function setOrganize(on: boolean): void {
  if (on && !state.info) return;
  document.body.classList.toggle("organizing", on);
  $("organize-btn").setAttribute("aria-pressed", String(on));
  if (on) {
    search.close();
    setMarkup(false);
    organizer.open(state.info!, viewer.currentPage);
  } else if (organizer.isOpen) {
    const sel = organizer.selection;
    organizer.close();
    if (sel.length) viewer.goTo(sel[0]);
    $("scroller").focus({ preventScroll: true });
  }
}
$("organize-btn").addEventListener("click", () => setOrganize(!organizer.isOpen));

const toolContext: ToolContext = {
  engine,
  info: () => state.info!,
  fileName: () => state.name,
  fileSize: () => state.size,
  currentPage: () => viewer.currentPage,
  selection: () => (organizer.isOpen ? organizer.selection : []),
  edit,
  saveCopy,
  insertFiles,
  busy,
  toast,
};

const toolsBtn = $("tools-btn");
const toolsMenu = $("tools-menu");
function setMenu(open: boolean): void {
  if (open) {
    buildToolsMenu(toolsMenu, toolContext, (tool) => {
      setMenu(false);
      void tool.run(toolContext).catch((err) => {
        console.error(err);
        toast(err instanceof Error ? err.message : "That didn't work.");
      });
    });
  }
  toolsMenu.hidden = !open;
  toolsBtn.setAttribute("aria-expanded", String(open));
  if (open) toolsMenu.querySelector<HTMLElement>(".menu-item")?.focus();
}
toolsBtn.addEventListener("click", () => setMenu(toolsMenu.hidden));
document.addEventListener("pointerdown", (e) => {
  if (!toolsMenu.hidden && !(e.target as HTMLElement).closest(".menu-wrap")) setMenu(false);
});
toolsMenu.addEventListener("keydown", (e) => {
  const items = Array.from(toolsMenu.querySelectorAll<HTMLElement>(".menu-item"));
  const i = items.indexOf(document.activeElement as HTMLElement);
  if (e.key === "Escape") {
    setMenu(false);
    toolsBtn.focus();
  } else if (e.key === "ArrowDown") {
    e.preventDefault();
    items[(i + 1) % items.length]?.focus();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    items[(i - 1 + items.length) % items.length]?.focus();
  }
});

// ---- Drag and drop ------------------------------------------------------------

let dragDepth = 0;
const dropOverlay = $("drop-overlay");
const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
window.addEventListener("dragenter", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  $("drop-target").textContent = organizer.isOpen ? "Drop to add these pages" : "Drop to open";
  dropOverlay.hidden = false;
});
window.addEventListener("dragover", (e) => {
  if (hasFiles(e)) e.preventDefault();
});
window.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) dropOverlay.hidden = true;
});
window.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.hidden = true;
  const files = Array.from(e.dataTransfer!.files);
  if (organizer.isOpen && state.info) {
    const sel = organizer.selection;
    void insertFiles(sel.length ? sel[sel.length - 1] + 1 : state.info.pageCount, files);
  } else void openFiles(files);
});

// Opened as the system's PDF app (installed PWA with file handling).
interface LaunchParams {
  files: FileSystemFileHandleLike[];
}
const launchQueue = (window as unknown as { launchQueue?: { setConsumer(cb: (p: LaunchParams) => void): void } }).launchQueue;
launchQueue?.setConsumer(async (params) => {
  if (!params.files.length) return;
  const files = await Promise.all(params.files.map((h) => h.getFile()));
  void openFiles(files, params.files.length === 1 ? params.files[0] : null);
});

// ---- Toolbar ------------------------------------------------------------------

function updatePageControls(page: number, count: number): void {
  if (document.activeElement !== pageInput) pageInput.value = String(page + 1);
  pageInput.style.width = `${Math.max(2, String(count).length) + 1}ch`;
  $("page-count").textContent = `/ ${count}`;
  $<HTMLButtonElement>("prev-page").disabled = page <= 0;
  $<HTMLButtonElement>("next-page").disabled = page >= count - 1;
}

function updateZoomControls(zoom: number, mode: ZoomMode): void {
  if (mode === "custom") {
    const preset = Array.from(zoomSelect.options).find((o) => Math.abs(Number(o.value) - zoom) < 0.001);
    if (preset) {
      zoomSelect.value = preset.value;
    } else {
      zoomCustom.textContent = `${Math.round(zoom * 100)}%`;
      zoomSelect.value = "custom";
    }
  } else {
    zoomSelect.value = mode;
  }
}

pageInput.addEventListener("change", () => {
  const n = parseInt(pageInput.value, 10);
  if (Number.isFinite(n)) viewer.goTo(n - 1);
  pageInput.value = String(viewer.currentPage + 1);
});
pageInput.addEventListener("focus", () => pageInput.select());
pageInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    pageInput.dispatchEvent(new Event("change"));
    $("scroller").focus({ preventScroll: true });
  }
});
$("prev-page").addEventListener("click", () => viewer.previous());
$("next-page").addEventListener("click", () => viewer.next());
$("zoom-in").addEventListener("click", () => viewer.zoomIn());
$("zoom-out").addEventListener("click", () => viewer.zoomOut());
zoomSelect.addEventListener("change", () => {
  const v = zoomSelect.value;
  if (v === "fit-width" || v === "fit-page") viewer.setMode(v);
  else if (v !== "custom") viewer.setZoom(Number(v));
});

$("toggle-sidebar").addEventListener("click", () => {
  const collapsed = document.body.classList.toggle("sidebar-collapsed");
  $("toggle-sidebar").setAttribute("aria-pressed", String(!collapsed));
});

const tabs = [
  { tab: $("tab-pages"), panel: $("thumbs") },
  { tab: $("tab-outline"), panel: $("outline") },
  { tab: $("tab-comments"), panel: $("comments") },
];
for (const { tab, panel } of tabs) {
  tab.addEventListener("click", () => {
    for (const t of tabs) {
      t.tab.setAttribute("aria-selected", String(t.tab === tab));
      t.panel.hidden = t.panel !== panel;
    }
    document.body.classList.toggle("wide-sidebar", panel.id === "comments");
    if (panel.id === "comments") comments.refresh();
  });
}

// ---- Keyboard shortcuts -------------------------------------------------------

window.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement;
  if (document.querySelector("dialog[open]")) return;
  if (mod && key === "o" && !e.shiftKey) {
    e.preventDefault();
    void chooseFiles();
    return;
  }
  if (!state.info) return;
  if (mod && key === "s") {
    e.preventDefault();
    void (e.shiftKey ? saveAs() : save());
  } else if (mod && key === "z" && !typing) {
    e.preventDefault();
    void (e.shiftKey ? redo() : undo());
  } else if (mod && key === "y" && !typing) {
    e.preventDefault();
    void redo();
  } else if (mod && e.shiftKey && key === "o") {
    e.preventDefault();
    setOrganize(!organizer.isOpen);
  } else if (mod && e.shiftKey && key === "m") {
    e.preventDefault();
    if (!organizer.isOpen) setMarkup($("markup-bar").hidden);
  } else if (organizer.isOpen) {
    return; // the organizer handles its own keys
  } else if (mod && key === "f") {
    e.preventDefault();
    search.open();
  } else if (e.key === "F3") {
    e.preventDefault();
    if (!search.isOpen) search.open();
    else if (e.shiftKey) search.previous();
    else search.next();
  } else if (mod && (e.key === "=" || e.key === "+")) {
    e.preventDefault();
    viewer.zoomIn();
  } else if (mod && e.key === "-") {
    e.preventDefault();
    viewer.zoomOut();
  } else if (mod && e.key === "0") {
    e.preventDefault();
    viewer.setMode("fit-width");
  } else if (!typing && !mod) {
    if (e.key === "Home") {
      e.preventDefault();
      viewer.goTo(0);
    } else if (e.key === "End") {
      e.preventDefault();
      viewer.goTo(viewer.pageCount - 1);
    } else if (e.key === "ArrowRight" || e.key === "n" || e.key === "j") {
      e.preventDefault();
      viewer.next();
    } else if (e.key === "ArrowLeft" || e.key === "p" || e.key === "k") {
      e.preventDefault();
      viewer.previous();
    }
  }
});

// ---- Feedback -----------------------------------------------------------------

function setLoading(text: string | null): void {
  $("loading").hidden = text === null;
  if (text) $("loading-text").textContent = text;
}

let toastTimer = 0;
function toast(message: string): void {
  const el = $("toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), 5000);
}

engine.whenReady().catch((err) => {
  console.error(err);
  toast("The PDF engine couldn't start in this browser.");
});

// ---- Offline support ----------------------------------------------------------

registerSW({
  immediate: true,
  onOfflineReady() {
    toast("ScottPDF is ready to work offline.");
  },
});

$("scale-btn").addEventListener("click", async () => {
  if (!state.info) return;
  const page = viewer.currentPage;
  const res = await chooseScale(state.info.scales[page], null);
  if (res) await setScale(page, res);
});
