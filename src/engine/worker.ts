/// <reference lib="webworker" />
// The PDF engine. MuPDF runs here, off the main thread, so heavy work
// never freezes the interface. Nothing in this file talks to a network.

import * as mupdf from "mupdf";
import type {
  CallName,
  DocumentInfo,
  EngineCalls,
  History,
  OpenResult,
  OutlineEntry,
  RenderResult,
  Request,
  Response,
  SearchHit,
  TextLine,
} from "./protocol";
import { readWidgets, formData } from "./forms";
import { blockAt, fontFile } from "./textedit";
import { hasSignatures, listSignatures, prepareSignature } from "./signatures";
import { checkDocument, htmlToPdf, listMeasurements, visualCompare } from "./reports";
import { openPdf } from "./edit";
import { getAttachment, imagePng, listAttachments, listImages, listLayers } from "./extras";
import { pageStructure, reflowToPdf, searchPage, searchRegex, textAt } from "./convert";
import { applyEdit, imagesToPdf, lastCount, lastCreatedId, lastReport, readMetadata, saveOptionString, type EncryptionState } from "./edit";
import { exportAnnots, readAnnots, textQuads } from "./annots";

declare const self: DedicatedWorkerGlobalScope;

let doc: mupdf.PDFDocument | null = null;
/** The file as opened, for checking digital signatures. */
let source: Uint8Array | null = null;
let encrypted = false;
let encryption: EncryptionState = { mode: "none" };
/** Journal position at the last save (or open); anything else means unsaved changes. */
let savedPosition = 0;
/** Changes that the journal can't see (e.g. building a PDF from images). */
let forceDirty = false;
/** Friendly names for journal steps, keyed by journal position after the step. */
const stepLabels = new Map<number, string>();

function closeDocument(): void {
  doc?.destroy();
  doc = null;
  source = null;
  encrypted = false;
  encryption = { mode: "none" };
  savedPosition = 0;
  forceDirty = false;
  stepLabels.clear();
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
  let pos = journal.position;
  while (pos > 0 && isSaveStep(journal, pos)) pos--;
  return {
    canUndo: pos > 0,
    canRedo: d.canRedo(),
    undoLabel: pos > 0 ? stepLabels.get(pos) ?? journal.steps[pos - 1] ?? null : null,
    redoLabel: d.canRedo() ? stepLabels.get(journal.position + 1) ?? journal.steps[journal.position] ?? null : null,
    dirty: forceDirty || journal.position !== savedPosition,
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
  return {
    pageCount,
    pages,
    scales,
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
  savedPosition = doc.getJournal().position;
  return { status: "ok", info: describe(doc) };
}

function open({ data, kind, dirty }: EngineCalls["open"]["args"]): OpenResult {
  closeDocument();
  if (dirty) pendingDirty = true;
  if (kind === "image") {
    forceDirty = true;
    return adopt(imagesToPdf([data]));
  }
  const bytes = new Uint8Array(data);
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
  return adopt(imagesToPdf(images));
}

function unlock({ password }: EngineCalls["unlock"]["args"]): OpenResult {
  const d = requireDoc();
  if (!d.authenticatePassword(password)) return { status: "wrong-password" };
  encryption = { mode: "original" };
  return adopt(d);
}

function edit(op: EngineCalls["edit"]["args"]): EngineCalls["edit"]["result"] {
  const d = requireDoc();
  try {
    d.beginOperation(op.op);
  } catch {
    // An implicit operation (e.g. from drawing an annotation's appearance)
    // was left open; close it and start ours.
    try {
      d.endOperation();
    } catch {
      /* nothing open after all */
    }
    d.beginOperation(op.op);
  }
  try {
    const label = applyEdit(d, op);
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
    // Rename the journal step to something a person understands.
    renameLastStep(label);
  } catch (err) {
    d.abandonOperation();
    throw err;
  }
  return { ...describe(d), createdId: lastCreatedId, count: lastCount, report: lastReport };
}

function renameLastStep(label: string): void {
  stepLabels.set(requireDoc().getJournal().position, label);
}

function undo(): DocumentInfo {
  const d = requireDoc();
  // Step back over any save steps, then undo one real change.
  while (d.canUndo() && isSaveStep(d.getJournal(), d.getJournal().position)) d.undo();
  if (d.canUndo()) d.undo();
  return describe(d);
}

function redo(): DocumentInfo {
  const d = requireDoc();
  if (d.canRedo()) d.redo();
  // Re-apply a save step that followed, so the "saved" state lines up again.
  while (d.canRedo() && isSaveStep(d.getJournal(), d.getJournal().position + 1)) d.redo();
  return describe(d);
}

function save(opts: EngineCalls["save"]["args"]): EngineCalls["save"]["result"] {
  const d = requireDoc();
  if (opts.subsetFonts) {
    d.beginOperation("subset-fonts");
    try {
      d.subsetFonts();
      d.endOperation();
      renameLastStep("Compress fonts");
    } catch {
      d.abandonOperation(); // some fonts can't be subset; saving still works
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
    savedPosition = d.getJournal().position;
    forceDirty = false;
  }
  return { data: bytes.buffer, info: describe(d) };
}

function extract({ groups }: EngineCalls["extract"]["args"]): ArrayBuffer[] {
  const d = requireDoc();
  return groups.map((pages) => {
    const out = new mupdf.PDFDocument();
    const map = out.newGraftMap();
    pages.forEach((p, i) => map.graftPage(i, d, p));
    const buf = out.saveToBuffer("garbage=3,compress=yes,objstms=yes");
    const bytes = buf.asUint8Array().slice();
    buf.destroy();
    out.destroy();
    return bytes.buffer;
  });
}

function exportImages({ pages, dpi, format, quality }: EngineCalls["export-images"]["args"]): ArrayBuffer[] {
  const d = requireDoc();
  return pages.map((index) => {
    const page = d.loadPage(index);
    const pix = page.toPixmap(mupdf.Matrix.scale(dpi / 72, dpi / 72), mupdf.ColorSpace.DeviceRGB, false, true);
    pix.setResolution(dpi, dpi);
    const bytes = (format === "png" ? pix.asPNG() : pix.asJPEG(quality)).slice();
    pix.destroy();
    page.destroy();
    return bytes.buffer;
  });
}

function render({ page: index, scale, clip }: EngineCalls["render"]["args"]): RenderResult {
  const page = requireDoc().loadPage(index);
  let pixmap: mupdf.Pixmap;
  if (clip) {
    // Only part of the page, for sharp detail at high zoom on big drawings.
    const [ox, oy] = page.getBounds();
    const bbox: mupdf.Rect = [
      Math.floor(clip.x * scale),
      Math.floor(clip.y * scale),
      Math.ceil((clip.x + clip.width) * scale),
      Math.ceil((clip.y + clip.height) * scale),
    ];
    pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, bbox, false);
    pixmap.clear(255);
    const ctm: mupdf.Matrix = [scale, 0, 0, scale, -ox * scale, -oy * scale];
    const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pixmap);
    page.run(dev, ctm);
    dev.close();
    dev.destroy();
  } else {
    pixmap = page.toPixmap(
      mupdf.Matrix.scale(scale, scale),
      mupdf.ColorSpace.DeviceRGB,
      false, // no alpha: pages render onto white paper
      true, // include annotations and form widgets
    );
  }
  const width = pixmap.getWidth();
  const height = pixmap.getHeight();
  const stride = pixmap.getStride();
  const src = pixmap.getPixels();
  // MuPDF gives RGB rows; canvases want RGBA.
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    let s = y * stride;
    let o = y * width * 4;
    for (let x = 0; x < width; x++) {
      out[o] = src[s];
      out[o + 1] = src[s + 1];
      out[o + 2] = src[s + 2];
      out[o + 3] = 255;
      s += 3;
      o += 4;
    }
  }
  pixmap.destroy();
  page.destroy();
  return { page: index, width, height, pixels: out.buffer };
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
  text,
  search,
  edit,
  undo,
  redo,
  save,
  extract,
  "export-images": exportImages,
  annots: ({ page }) => readAnnots(requireDoc(), page),
  "all-annots": () => {
    const d = requireDoc();
    const n = d.countPages();
    const out = [];
    for (let i = 0; i < n; i++) out.push(...readAnnots(d, i));
    return out;
  },
  "text-quads": ({ page, from, to }) => textQuads(requireDoc(), page, from, to),
  "export-annots": () => exportAnnots(requireDoc()),
  widgets: ({ page }) => readWidgets(requireDoc(), page),
  "text-at": ({ page, x, y }) => textAt(requireDoc(), page, x, y),
  "text-block-at": ({ page, x, y }) => blockAt(requireDoc(), page, x, y),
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
      // Leave the open document as it was; the caller reopens the signed file.
      undo();
    }
  },
  signatures: () => listSignatures(requireDoc(), source),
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
  "open-reflow": ({ data, mime, width, height }) => {
    closeDocument();
    forceDirty = true;
    return adopt(reflowToPdf(data, mime, width, height));
  },
  "page-has-text": ({ pages }) =>
    pages.map((i) => {
      const page = requireDoc().loadPage(i);
      const st = page.toStructuredText("");
      const has = st.asText().replace(/\s/g, "").length > 20;
      st.destroy();
      page.destroy();
      return has;
    }),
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
  try {
    const result = (handlers[call] as (a: unknown) => unknown)(args);
    if (call === "render") transfer.push((result as RenderResult).pixels);
    if (call === "save") transfer.push((result as EngineCalls["save"]["result"]).data);
    if (call === "extract" || call === "export-images") transfer.push(...(result as ArrayBuffer[]));
    if (call === "html-to-pdf" || call === "compare-visual" || call === "sign-prepare" || (call === "font-file" && result)) transfer.push(result as ArrayBuffer);
    reply = { id, ok: true, result };
  } catch (err) {
    reply = { id, ok: false, error: err instanceof Error ? err.message : String(err) };
    console.error("[engine]", call, (args as { op?: string })?.op ?? "", reply.error, err instanceof Error ? err.stack : "");
  }
  self.postMessage(reply, transfer);
};

self.postMessage({ ready: true });
