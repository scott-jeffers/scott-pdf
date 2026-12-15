/// <reference lib="webworker" />
// The PDF engine. MuPDF runs here, off the main thread, so heavy work
// never freezes the interface. Nothing in this file talks to a network.

import * as mupdf from "mupdf";
import { MARKUP_ONLY } from "./protocol";
import { contentVersion, forgetContent, renderPage } from "./render";
import { rearrangeKeepingForm } from "./pagecopy";
import { slidesToPdf } from "./slides";
import type {
  CallName,
  DocumentInfo,
  EngineCalls,
  EditOp,
  History,
  OpenResult,
  PageDecorations,
  OutlineEntry,
  RenderResult,
  Request,
  Response,
  SearchHit,
  TextLine,
} from "./protocol";
import { readWidgets, formData } from "./forms";
import { blockAt, fontFile } from "./textedit";
import { withClock } from "./clock";
import { pageGeometry } from "./geometry";
import { hasSignatures, listSignatures, prepareSignature } from "./signatures";
import { checkDocument, htmlToPdf, listMeasurements, visualCompare } from "./reports";
import { openPdf } from "./edit";
import { legendRowsOf, readSpaces } from "./legend";
import { detectSheets, readLabels as readLabelsOf } from "./sheets";
import { getAttachment, imagePng, listAttachments, listImages, listLayers } from "./extras";
import { pageStructure, reflowToPdf, searchPage, searchRegex, textAt } from "./convert";
import { applyEdit, imagesToPdf, lastCount, lastCreatedId, lastReport, readMetadata, readViewports, saveOptionString, type EncryptionState } from "./edit";
import { exportAnnots, readAnnots, textQuads } from "./annots";
import { pageIsSearchable } from "./ocrprep";
import { clearScanLines, scanLines } from "./scanlines";
import { renderClips } from "./clips";

declare const self: DedicatedWorkerGlobalScope;

let doc: mupdf.PDFDocument | null = null;
/** The file as opened, for checking digital signatures. */
let source: Uint8Array | null = null;
let encrypted = false;
let encryption: EncryptionState = { mode: "none" };
/** Changes that the journal can't see (e.g. building a PDF from images). */
let forceDirty = false;
/** Friendly names for journal steps, keyed by journal position after the step. */
const stepLabels = new Map<number, string>();

/*
 * Edit log. MuPDF's undo history doesn't survive saving the document, so the
 * engine keeps every edit since the file was opened. After a save it reopens
 * the original ("base") and replays the log, which brings back the full undo
 * history. Autosave stores the base and the log, so undo/redo survive closing
 * the page too.
 */
let base: { bytes: Uint8Array; password?: string } | null = null;
let baseVersion = 0;
let log: LogEntry[] = [];
/** How many log entries are applied (the rest can be redone). */
let pos = 0;
/** Log position at the last save to a file; null if never saved since the base. */
let savedLog: number | null = 0;
/** Lowest log index changed since autosave last read the log. */
let logChangedFrom = 0;
/** Replay to run once a password-protected base is unlocked. */
let pendingReplay: { log: LogEntry[]; pos: number; savedLog: number | null } | null = null;

function closeDocument(): void {
  clearScanLines();
  doc?.destroy();
  doc = null;
  source = null;
  encrypted = false;
  encryption = { mode: "none" };
  forceDirty = false;
  stepLabels.clear();
  base = null;
  log = [];
  pos = 0;
  savedLog = 0;
}

function requireDoc(): mupdf.PDFDocument {
  if (!doc) throw new Error("No document is open.");
  return doc;
}

function convertOutline(items: ReturnType<mupdf.Document["loadOutline"]>): OutlineEntry[] {
  if (!items) return [];
  return items.map((item) => ({
    title: item.title ?? "(untitled)",
    page: typeof item.page === "number" && item.page >= 0 ? item.page : null,
    uri: item.uri ?? null,
    children: convertOutline(item.down ?? null),
  }));
}

/** Saving with garbage collection leaves a journal step; it isn't something to undo on its own. */
function isSaveStep(journal: { steps: string[] }, pos: number): boolean {
  return /save/i.test(journal.steps[pos - 1] ?? "") && !stepLabels.has(pos);
}

function history(d: mupdf.PDFDocument): History {
  const journal = d.getJournal();
  let at = journal.position;
  while (at > 0 && isSaveStep(journal, at)) at--;
  return {
    canUndo: at > 0,
    canRedo: d.canRedo(),
    undoLabel: at > 0 ? stepLabels.get(at) ?? journal.steps[at - 1] ?? null : null,
    redoLabel: d.canRedo() ? stepLabels.get(journal.position + 1) ?? journal.steps[journal.position] ?? null : null,
    // Unsaved means edits since the last save, counted in our own edit log. (MuPDF's
    // journal can also hold steps of its own, like redrawing a markup's appearance,
    // which aren't changes the person made.)
    dirty: forceDirty || pos !== savedLog,
  };
}

function describe(d: mupdf.PDFDocument): DocumentInfo {
  const pageCount = d.countPages();
  const pages = [];
  for (let i = 0; i < pageCount; i++) {
    const page = d.loadPage(i);
    const [x0, y0, x1, y1] = page.getBounds();
    pages.push({ width: x1 - x0, height: y1 - y0, x0, y0 });
    page.destroy();
  }
  let outline: OutlineEntry[] = [];
  try {
    outline = convertOutline(d.loadOutline());
  } catch {
    // A broken outline should never stop a document from opening.
  }
  const metadata = readMetadata(d);
  const scales = [];
  for (let i = 0; i < pageCount; i++) {
    const sc = d.findPage(i).get("SPDFScale");
    scales.push(
      sc.isArray() && sc.length >= 3 ? { unitsPerPoint: sc.get(0).asNumber(), unit: sc.get(1).asString(), label: sc.get(2).asString() } : null,
    );
  }
  const spaces = [];
  for (let i = 0; i < pageCount; i++) spaces.push(readSpaces(d.findPage(i)));
  const viewports = [];
  for (let i = 0; i < pageCount; i++) viewports.push(readViewports(d.findPage(i)));
  return {
    pageCount,
    pages,
    scales,
    viewports,
    spaces,
    labels: readLabelsOf(d),
    title: metadata.title || null,
    author: metadata.author || null,
    metadata,
    outline,
    encrypted,
    history: history(d),
  };
}

/** Restored autosaves open with their unsaved-changes flag. */
let pendingDirty = false;

function adopt(d: mupdf.PDFDocument): OpenResult {
  doc = d;
  if (pendingDirty) forceDirty = true;
  pendingDirty = false;
  doc.enableJournal();
  if (pendingReplay) {
    const r = pendingReplay;
    pendingReplay = null;
    replay(r.log, r.pos);
    savedLog = r.savedLog;
    // A restored session's state is exactly as it was; no extra "unsaved" flag needed.
    forceDirty = forceDirty && r.log.length === 0;
  }
  return { status: "ok", info: describe(doc) };
}

/** Start the history from a document made here (images, converted files): its bytes become the base. */
/** Add a Word file's header and footer to every page of its converted PDF. */
function decorate(doc: mupdf.PDFDocument, d: PageDecorations): void {
  const all = [...Array(doc.countPages()).keys()];
  const add = (pages: number[], stamps: PageDecorations["stamps"], images: PageDecorations["images"]) => {
    if (!pages.length) return;
    // Page numbers count from the document's first page, even when the first page has its own header.
    if (stamps.length) applyEdit(doc, { op: "stamp", pages, stamps: stamps.map((st) => ({ ...st, startNumber: pages[0] + 1 })), label: "Header and footer" });
    for (const img of images)
      for (const p of pages) {
        const page = doc.loadPage(p);
        const [, y0, , y1] = page.getBounds();
        page.destroy();
        const y = img.fromBottom ? y1 - y0 - img.y - img.height : img.y;
        applyEdit(doc, { op: "image-place", page: p, rect: { x: img.x, y, width: img.width, height: img.height }, data: img.data, opacity: 1 });
      }
  };
  try {
    add(d.first ? all.slice(1) : all, d.stamps, d.images);
    if (d.first) add([0], d.first.stamps, d.first.images);
  } catch (err) {
    console.warn("[convert] header/footer skipped", err);
  }
}

function adoptCreated(created: mupdf.PDFDocument): OpenResult {
  const buf = created.saveToBuffer("garbage=3,compress=yes");
  const bytes = buf.asUint8Array().slice();
  buf.destroy();
  created.destroy();
  setBase(bytes);
  return adopt(mupdf.Document.openDocument(bytes, "application/pdf").asPDF()!);
}

function setBase(bytes: Uint8Array, password?: string): void {
  logChangedFrom = 0;
  base = { bytes, password };
  baseVersion++;
  log = [];
  pos = 0;
  savedLog = 0;
}

interface LogEntry {
  op: EditOp | { op: "subset-fonts" };
  time: number;
  label: string;
}

/** Apply one logged edit as a single undo step. */
function applyEntry(d: mupdf.PDFDocument, e: LogEntry): string {
  try {
    d.beginOperation(e.op.op);
  } catch {
    // An implicit operation (e.g. from drawing an annotation's appearance)
    // was left open; close it and start ours.
    try {
      d.endOperation();
    } catch {
      /* nothing open after all */
    }
    d.beginOperation(e.op.op);
  }
  let label: string;
  try {
    label = withClock(e.time, () => (e.op.op === "subset-fonts" ? (d.subsetFonts(), "Compress fonts") : applyEdit(d, e.op as EditOp)));
    d.endOperation();
    // Some engine functions open their own nested operation; close any left over.
    for (let i = 0; i < 4; i++) {
      try {
        d.getJournal();
        break;
      } catch {
        d.endOperation();
      }
    }
  } catch (err) {
    d.abandonOperation();
    throw err;
  }
  // Name the journal step something a person understands.
  stepLabels.set(d.getJournal().position, label);
  return label;
}

/** Replay a log onto the current (freshly opened) document, then undo back to `to`. Returns false if an edit wouldn't replay. */
function replay(entries: LogEntry[], to: number): boolean {
  const d = requireDoc();
  log = [];
  pos = 0;
  for (const e of entries) {
    try {
      applyEntry(d, e);
    } catch (err) {
      console.error("[engine] replay stopped", e.op.op, err);
      return false;
    }
    log.push(e);
    pos++;
  }
  while (pos > to && d.canUndo()) undo();
  return true;
}

/**
 * Reopen the base and replay the log: brings back the undo history after a save.
 * If an edit won't replay, carry on from the saved bytes instead (undo history
 * starts again there, but nothing that was saved is lost).
 */
function rebuild(saved?: Uint8Array): void {
  if (!base) return;
  const fresh = mupdf.Document.openDocument(base.bytes, "application/pdf").asPDF();
  if (!fresh) return;
  if (fresh.needsPassword() && !fresh.authenticatePassword(base.password ?? "")) {
    fresh.destroy();
    return;
  }
  const old = doc;
  const entries = log;
  const target = pos;
  const savedPos = savedLog;
  const forced = forceDirty;
  doc = fresh;
  stepLabels.clear();
  fresh.enableJournal();
  const ok = replay(entries, target);
  savedLog = savedPos;
  forceDirty = forced;
  if (!ok && saved) {
    fresh.destroy();
    const from = mupdf.Document.openDocument(saved, "application/pdf").asPDF();
    if (from) {
      const password = base?.password;
      setBase(saved, password);
      if (from.needsPassword()) from.authenticatePassword(password ?? "");
      doc = from;
      stepLabels.clear();
      from.enableJournal();
      forceDirty = false;
    } else doc = old;
    if (doc !== old) old?.destroy();
    return;
  }
  old?.destroy();
}

function open({ data, kind, dirty, replay: restore }: EngineCalls["open"]["args"]): OpenResult {
  closeDocument();
  if (dirty) pendingDirty = true;
  pendingReplay = restore ? { log: restore.log as LogEntry[], pos: restore.pos, savedLog: restore.savedLog } : null;
  if (kind === "image") {
    forceDirty = true;
    return adoptCreated(imagesToPdf([data]));
  }
  const bytes = new Uint8Array(data);
  setBase(bytes);
  const d = mupdf.Document.openDocument(bytes, "application/pdf");
  const pdf = d.asPDF();
  if (!pdf) {
    d.destroy();
    throw new Error("Not a PDF file.");
  }
  doc = pdf;
  source = bytes;
  if (pdf.needsPassword()) {
    encrypted = true;
    return { status: "needs-password" };
  }
  const method = pdf.getMetaData("encryption") ?? "";
  encrypted = !!method && !/^none/i.test(method);
  encryption = encrypted ? { mode: "original" } : { mode: "none" };
  return adopt(pdf);
}

function openImages({ images }: EngineCalls["open-images"]["args"]): OpenResult {
  closeDocument();
  forceDirty = true;
  return adoptCreated(imagesToPdf(images));
}

function unlock({ password }: EngineCalls["unlock"]["args"]): OpenResult {
  const d = requireDoc();
  if (!d.authenticatePassword(password)) return { status: "wrong-password" };
  encryption = { mode: "original" };
  if (base) base.password = password;
  return adopt(d);
}

function edit(op: EngineCalls["edit"]["args"]): EngineCalls["edit"]["result"] {
  const d = requireDoc();
  const entry: LogEntry = { op, time: Date.now(), label: "" };
  entry.label = applyEntry(d, entry);
  // A new edit discards anything that could have been redone.
  logChangedFrom = Math.min(logChangedFrom, pos);
  log.length = pos;
  log.push(entry);
  pos++;
  return { ...describe(d), createdId: lastCreatedId, count: lastCount, report: lastReport };
}

function undo(): DocumentInfo {
  const d = requireDoc();
  // Step back over any save steps, then undo one real change.
  while (d.canUndo() && isSaveStep(d.getJournal(), d.getJournal().position)) d.undo();
  if (d.canUndo()) {
    const ours = stepLabels.has(d.getJournal().position);
    d.undo();
    if (ours && pos > 0) pos--;
  }
  return describe(d);
}

function redo(): DocumentInfo {
  const d = requireDoc();
  if (d.canRedo()) {
    const ours = stepLabels.has(d.getJournal().position + 1);
    d.redo();
    if (ours && pos < log.length) pos++;
  }
  // Re-apply a save step that followed, so the "saved" state lines up again.
  while (d.canRedo() && isSaveStep(d.getJournal(), d.getJournal().position + 1)) d.redo();
  return describe(d);
}

function save(opts: EngineCalls["save"]["args"]): EngineCalls["save"]["result"] {
  const d = requireDoc();
  if (opts.subsetFonts) {
    const entry: LogEntry = { op: { op: "subset-fonts" }, time: Date.now(), label: "Compress fonts" };
    try {
      applyEntry(d, entry);
      logChangedFrom = Math.min(logChangedFrom, pos);
      log.length = pos;
      log.push(entry);
      pos++;
    } catch {
      /* some fonts can't be subset; saving still works */
    }
  }
  const requested = opts.encryption ?? { mode: "keep" };
  const next: EncryptionState = requested.mode === "keep" ? encryption : requested.mode === "remove" ? { mode: "none" } : requested;
  // Rewriting a signed file would break its signatures, so add changes to the end instead.
  const signed = hasSignatures(d);
  if (signed && requested.mode !== "keep") throw new Error("This PDF is digitally signed. Changing its password would break the signatures.");
  const incremental = signed && d.canBeSavedIncrementally();
  const buf = d.saveToBuffer(incremental ? "incremental" : saveOptionString(opts, next));
  const bytes = buf.asUint8Array().slice();
  buf.destroy();
  if (opts.markSaved !== false) {
    encryption = next;
    encrypted = next.mode !== "none";
    savedLog = pos;
    forceDirty = false;
  }
  // Saving breaks MuPDF's undo history: rebuild it from the log.
  rebuild(opts.markSaved !== false && !incremental ? bytes : undefined);
  return { data: bytes.buffer, info: describe(requireDoc()) };
}

/**
 * A throwaway copy of the whole document, to cut down to some pages. Working from the
 * whole file (rather than copying pages one by one) keeps comments, markup, form fields,
 * links and bookmarks. Saving breaks MuPDF's undo history, so it's rebuilt afterwards.
 */
function wholeCopy(): Uint8Array {
  const d = requireDoc();
  const buf = d.saveToBuffer("encrypt=none");
  const bytes = buf.asUint8Array().slice();
  buf.destroy();
  rebuild();
  return bytes;
}

function extract({ groups }: EngineCalls["extract"]["args"]): ArrayBuffer[] {
  const whole = wholeCopy();
  return groups.map((pages) => {
    const out = new mupdf.PDFDocument(whole);
    try {
      rearrangeKeepingForm(out, pages);
      const buf = out.saveToBuffer("garbage=3,compress=yes,objstms=yes");
      const bytes = buf.asUint8Array().slice();
      buf.destroy();
      return bytes.buffer;
    } finally {
      out.destroy();
    }
  });
}

/** Largest picture per page when printing as images, so big sheets don't run out of memory. */
const PRINT_PIXELS = 25e6;

function printPrepare({ pages, markup, as }: EngineCalls["print-prepare"]["args"]): EngineCalls["print-prepare"]["result"] {
  const d = requireDoc();
  // Work on a copy so the open document and its undo history are untouched.
  const out = new mupdf.PDFDocument();
  try {
    const map = out.newGraftMap();
    pages.forEach((p, i) => {
      map.graftPage(i, d, p);
      // Copying a page leaves its comments, markup and form fields behind: bring them too.
      const annots = d.findPage(p).get("Annots");
      if (!annots.isArray()) return;
      const dst = out.findPage(i);
      const copy = map.graftObject(annots);
      dst.put("Annots", copy);
      for (let k = 0; k < copy.length; k++) {
        const a = copy.get(k);
        if (a.get("P").isDictionary()) a.put("P", dst);
      }
    });
    const n = out.countPages();
    if (!markup) {
      for (let i = 0; i < n; i++) {
        const page = out.loadPage(i);
        for (const a of page.getAnnotations()) if (a.getType() !== "Link") page.deleteAnnotation(a);
        page.destroy();
      }
    }
    // Bake comments, markup and form entries into the page so every printer and
    // PDF viewer prints exactly what's on screen.
    out.bake(true, true);
    const sizes: { width: number; height: number }[] = [];
    const images: ArrayBuffer[] = [];
    for (let i = 0; i < n; i++) {
      const page = out.loadPage(i);
      const [x0, y0, x1, y1] = page.getBounds();
      const width = x1 - x0;
      const height = y1 - y0;
      sizes.push({ width, height });
      if (as === "images") {
        const dpi = Math.max(72, Math.min(300, Math.floor(72 * Math.sqrt(PRINT_PIXELS / (width * height)))));
        const pix = page.toPixmap(mupdf.Matrix.scale(dpi / 72, dpi / 72), mupdf.ColorSpace.DeviceRGB, false, true);
        pix.setResolution(dpi, dpi);
        images.push(pix.asJPEG(95).slice().buffer);
        pix.destroy();
      }
      page.destroy();
    }
    if (as === "images") return { images, sizes };
    const buf = out.saveToBuffer("garbage=3,compress=yes");
    const pdf = buf.asUint8Array().slice().buffer;
    buf.destroy();
    return { pdf, sizes };
  } finally {
    out.destroy();
  }
}

function exportImages({ pages, dpi, format, quality, gray }: EngineCalls["export-images"]["args"]): ArrayBuffer[] {
  const d = requireDoc();
  return pages.map((index) => {
    const page = d.loadPage(index);
    const cs = gray ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB;
    const pix = page.toPixmap(mupdf.Matrix.scale(dpi / 72, dpi / 72), cs, false, true);
    pix.setResolution(dpi, dpi);
    const bytes = (format === "png" ? pix.asPNG() : pix.asJPEG(quality)).slice();
    pix.destroy();
    page.destroy();
    return bytes.buffer;
  });
}

/** Calls that only read the document: they leave every page's drawing as it was. */
const READ_ONLY = new Set<string>([
  "render", "render-clips", "text", "search", "extract", "export-images", "annots", "detect-sheets", "all-annots", "text-quads", "legend-rows", "export-annots", "widgets",
  "text-at", "text-block-at", "page-geometry", "page-scan-lines", "font-file", "check", "measurements", "signatures", "history-log", "base-bytes",
  "attachments", "attachment", "layer-list", "images", "image-png", "links", "structure", "plain-text", "page-has-text",
]);

function render(args: EngineCalls["render"]["args"]): RenderResult {
  return renderPage(requireDoc(), args);
}

interface StextLine {
  wmode: number;
  bbox: { x: number; y: number; w: number; h: number };
  font: { family: string; weight: string; style: string; size: number };
  dir?: { x: number; y: number };
  text: string;
}

function text({ page: index }: EngineCalls["text"]["args"]): TextLine[] {
  if (!doc) throw new Error("No document is open.");
  const page = doc.loadPage(index);
  const [px, py] = page.getBounds();
  const stext = page.toStructuredText("preserve-whitespace");
  const json = JSON.parse(stext.asJSON()) as { blocks: { type: string; lines?: StextLine[] }[] };
  stext.destroy();
  page.destroy();
  const lines: TextLine[] = [];
  for (const block of json.blocks) {
    if (block.type !== "text" || !block.lines) continue;
    for (const line of block.lines) {
      if (!line.text.trim() || line.wmode !== 0) continue;
      lines.push({
        x: line.bbox.x - px,
        y: line.bbox.y - py,
        width: line.bbox.w,
        height: line.bbox.h,
        size: line.font.size,
        family: line.font.family,
        bold: line.font.weight === "bold",
        italic: line.font.style === "italic",
        dir: line.dir ? [line.dir.x, line.dir.y] : [1, 0],
        text: line.text,
      });
    }
  }
  return lines;
}

function search({ page: index, query, matchCase, wholeWord }: EngineCalls["search"]["args"]): SearchHit[] {
  if (!doc) throw new Error("No document is open.");
  return searchPage(doc, index, searchRegex(query, !!matchCase, !!wholeWord));
}

const handlers: { [K in CallName]: (args: EngineCalls[K]["args"]) => EngineCalls[K]["result"] } = {
  open,
  unlock,
  "open-images": openImages,
  render,
  "render-clips": ({ page: index, scale, clips }) => {
    const page = requireDoc().loadPage(index);
    try {
      return renderClips(page, scale, clips);
    } finally {
      page.destroy();
    }
  },
  text,
  search,
  edit,
  undo,
  redo,
  save,
  extract,
  "export-images": exportImages,
  "print-prepare": printPrepare,
  annots: ({ page }) => readAnnots(requireDoc(), page),
  "detect-sheets": () => detectSheets(requireDoc()),
  "all-annots": () => {
    const d = requireDoc();
    const n = d.countPages();
    const out = [];
    for (let i = 0; i < n; i++) out.push(...readAnnots(d, i));
    return out;
  },
  "text-quads": ({ page, from, to }) => textQuads(requireDoc(), page, from, to),
  "legend-rows": ({ page, id }) => legendRowsOf(requireDoc(), page, id),
  "export-annots": () => exportAnnots(requireDoc()),
  widgets: ({ page }) => readWidgets(requireDoc(), page),
  "text-at": ({ page, x, y }) => textAt(requireDoc(), page, x, y),
  "text-block-at": ({ page, x, y }) => blockAt(requireDoc(), page, x, y),
  "page-geometry": ({ page, have }) => ({
    version: contentVersion,
    content: have === contentVersion ? undefined : pageGeometry(requireDoc(), page, "contents"),
    marks: pageGeometry(requireDoc(), page, "marks"),
  }),
  "page-scan-lines": ({ page }) => scanLines(requireDoc(), page),
  "font-file": ({ page, name }) => fontFile(requireDoc(), page, name),
  check: () => checkDocument(requireDoc()),
  measurements: () => listMeasurements(requireDoc()),
  "html-to-pdf": ({ html }) => htmlToPdf(html),
  "sign-prepare": (args) => {
    const d = requireDoc();
    if (encryption.mode !== "none") throw new Error("Remove the password before signing. A password can't be added to a signed PDF either, so add it before signing is not possible yet.");
    const incremental = hasSignatures(d);
    if (incremental && !d.canBeSavedIncrementally()) throw new Error("This signed PDF is damaged, so another signature can't be added without breaking the first.");
    d.beginOperation("Digitally sign");
    try {
      prepareSignature(d, args);
    } catch (err) {
      d.abandonOperation();
      throw err;
    }
    d.endOperation();
    try {
      const buf = d.saveToBuffer(incremental ? "incremental" : "garbage=3,compress=yes");
      const bytes = buf.asUint8Array().slice();
      buf.destroy();
      return bytes.buffer;
    } finally {
      // Leave the open document as it was (saving disturbed its history, so rebuild it).
      rebuild();
    }
  },
  signatures: () => listSignatures(requireDoc(), source),
  "history-log": ({ since }) => {
    const from = Math.min(since, logChangedFrom, log.length);
    logChangedFrom = log.length;
    return { from, entries: log.slice(from), length: log.length, pos, savedLog, baseVersion };
  },
  "base-bytes": () => (base ? { bytes: base.bytes.slice().buffer, version: baseVersion } : null),
  "compare-visual": ({ data, mode }) => {
    const other = openPdf(data);
    try {
      return visualCompare(requireDoc(), other, mode);
    } finally {
      other.destroy();
    }
  },
  attachments: () => listAttachments(requireDoc()),
  attachment: ({ name }) => getAttachment(requireDoc(), name),
  "layer-list": () => listLayers(requireDoc()),
  images: ({ page }) => listImages(requireDoc(), page),
  "image-png": ({ page, index }) => imagePng(requireDoc(), page, index),
  links: ({ page: index }) => {
    const d = requireDoc();
    const page = d.loadPage(index);
    const [ox, oy] = page.getBounds();
    const out = page.getLinks().map((l) => {
      const [x0, y0, x1, y1] = l.getBounds();
      const uri = l.getURI();
      let target: number | null = null;
      if (!l.isExternal()) {
        try {
          target = d.resolveLink(l);
        } catch {
          target = null;
        }
      }
      return { rect: { x: x0 - ox, y: y0 - oy, width: x1 - x0, height: y1 - y0 }, uri, page: target !== null && target >= 0 ? target : null };
    });
    page.destroy();
    return out;
  },
  structure: ({ pages, images }) => pages.map((p) => pageStructure(requireDoc(), p, images)),
  "plain-text": ({ pages, format }) =>
    pages.map((i) => {
      const page = requireDoc().loadPage(i);
      const st = page.toStructuredText("preserve-whitespace");
      const out = format === "html" ? st.asHTML(i) : st.asText();
      st.destroy();
      page.destroy();
      return out;
    }),
  "open-slides": ({ deck, images }) => {
    closeDocument();
    forceDirty = true;
    return adoptCreated(slidesToPdf(deck, images));
  },
  "open-reflow": ({ data, mime, width, height, decorations }) => {
    closeDocument();
    forceDirty = true;
    const created = reflowToPdf(data, mime, width, height);
    if (decorations) decorate(created, decorations);
    return adoptCreated(created);
  },
  "page-has-text": ({ pages }) =>
    pages.map((i) => pageIsSearchable(requireDoc(), i)),
  "form-data": () => formData(requireDoc()),
  close: () => {
    closeDocument();
    return null;
  },
};

self.onmessage = (event: MessageEvent<Request>) => {
  const { id, call, args } = event.data;
  let reply: Response;
  const transfer: Transferable[] = [];
  if (!READ_ONLY.has(call) && !(call === "edit" && MARKUP_ONLY.has((args as { op: string }).op))) forgetContent();
  try {
    const result = (handlers[call] as (a: unknown) => unknown)(args);
    if (call === "render") {
      const r = result as RenderResult;
      // A bitmap made here is handed over as it is: the page shows it without another copy.
      if ((args as EngineCalls["render"]["args"]).bitmap && typeof createImageBitmap === "function") {
        createImageBitmap(new ImageData(new Uint8ClampedArray(r.pixels), r.width, r.height)).then(
          (bitmap) => self.postMessage({ id, ok: true, result: { ...r, pixels: new ArrayBuffer(0), bitmap } } satisfies Response, [bitmap]),
          () => self.postMessage({ id, ok: true, result: r } satisfies Response, [r.pixels]),
        );
        return;
      }
      transfer.push(r.pixels);
    }
    if (call === "render-clips") transfer.push(...(result as EngineCalls["render-clips"]["result"]).map((c) => c.grey.buffer as ArrayBuffer));
    if (call === "save") transfer.push((result as EngineCalls["save"]["result"]).data);
    if (call === "extract" || call === "export-images") transfer.push(...(result as ArrayBuffer[]));
    if (call === "print-prepare") {
      const r = result as EngineCalls["print-prepare"]["result"];
      if (r.pdf) transfer.push(r.pdf);
      if (r.images) transfer.push(...r.images);
    }
    if (call === "html-to-pdf" || call === "compare-visual" || call === "sign-prepare" || (call === "font-file" && result)) transfer.push(result as ArrayBuffer);
    reply = { id, ok: true, result };
  } catch (err) {
    reply = { id, ok: false, error: err instanceof Error ? err.message : String(err) };
    console.error("[engine]", call, (args as { op?: string })?.op ?? "", reply.error, err instanceof Error ? err.stack : "");
  }
  self.postMessage(reply, transfer);
};

self.postMessage({ ready: true });
