/// <reference lib="webworker" />
// The PDF engine. MuPDF runs here, off the main thread, so heavy work
// never freezes the interface. Nothing in this file talks to a network.

import * as mupdf from "mupdf";
import type {
  CallName,
  DocumentInfo,
  EngineCalls,
  OpenResult,
  OutlineEntry,
  RenderResult,
  Request,
  Response,
  SearchHit,
  TextLine,
} from "./protocol";

declare const self: DedicatedWorkerGlobalScope;

let doc: mupdf.Document | null = null;

function closeDocument(): void {
  doc?.destroy();
  doc = null;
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

function describe(d: mupdf.Document): DocumentInfo {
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
  const meta = (key: string) => d.getMetaData(key)?.trim() || null;
  return {
    pageCount,
    pages,
    title: meta(mupdf.Document.META_INFO_TITLE),
    author: meta(mupdf.Document.META_INFO_AUTHOR),
    outline,
  };
}

function open({ data }: EngineCalls["open"]["args"]): OpenResult {
  closeDocument();
  doc = mupdf.Document.openDocument(new Uint8Array(data), "application/pdf");
  if (doc.needsPassword()) return { status: "needs-password" };
  return { status: "ok", info: describe(doc) };
}

function unlock({ password }: EngineCalls["unlock"]["args"]): OpenResult {
  if (!doc) throw new Error("No document is open.");
  if (!doc.authenticatePassword(password)) return { status: "wrong-password" };
  return { status: "ok", info: describe(doc) };
}

function render({ page: index, scale }: EngineCalls["render"]["args"]): RenderResult {
  if (!doc) throw new Error("No document is open.");
  const page = doc.loadPage(index);
  const pixmap = page.toPixmap(
    mupdf.Matrix.scale(scale, scale),
    mupdf.ColorSpace.DeviceRGB,
    false, // no alpha: pages render onto white paper
    true, // include annotations and form widgets
  );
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

function search({ page: index, query }: EngineCalls["search"]["args"]): SearchHit[] {
  if (!doc) throw new Error("No document is open.");
  const page = doc.loadPage(index);
  const [px, py] = page.getBounds();
  const hits = page.search(query, {});
  page.destroy();
  return hits.map((quads) =>
    quads.map(([ulx, uly, urx, ury, llx, lly, lrx, lry]) => {
      const x = Math.min(ulx, llx, urx, lrx);
      const y = Math.min(uly, ury, lly, lry);
      return {
        x: x - px,
        y: y - py,
        width: Math.max(ulx, llx, urx, lrx) - x,
        height: Math.max(uly, ury, lly, lry) - y,
      };
    }),
  );
}

const handlers: { [K in CallName]: (args: EngineCalls[K]["args"]) => EngineCalls[K]["result"] } = {
  open,
  unlock,
  render,
  text,
  search,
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
    reply = { id, ok: true, result };
  } catch (err) {
    reply = { id, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  self.postMessage(reply, transfer);
};

self.postMessage({ ready: true });
