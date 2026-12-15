// Page bitmaps for the viewer.

import * as mupdf from "mupdf";
import type { EngineCalls, RenderResult } from "./protocol";

/**
 * Each page's own drawing (no markups) as last rasterised, so that after a markup
 * changes only the markups are drawn again over a copy of it. Redrawing a dense
 * plan sheet takes the better part of a second on a slow computer; its markups
 * take a few milliseconds. Kept for the few most recent pages, within a pixel budget.
 */
const contentCache = new Map<string, { width: number; height: number; pixels: Uint8ClampedArray }>();
const CONTENT_CACHE_PIXELS = 24_000_000;

/** Goes up whenever any page's own drawing may have changed (anything but a markup edit). */
export let contentVersion = 1;

export function forgetContent(): void {
  contentCache.clear();
  contentVersion++;
}

function cacheContent(key: string, width: number, height: number, pixels: Uint8ClampedArray): void {
  contentCache.delete(key);
  if (width * height > CONTENT_CACHE_PIXELS) return;
  contentCache.set(key, { width, height, pixels });
  let total = 0;
  for (const v of contentCache.values()) total += v.width * v.height;
  // Oldest first.
  for (const k of contentCache.keys()) {
    if (total <= CONTENT_CACHE_PIXELS) break;
    const v = contentCache.get(k)!;
    total -= v.width * v.height;
    contentCache.delete(k);
  }
}

/** Draw a page (or part of it) with its markups and form fields, as RGBA. */
export function renderPage(doc: mupdf.Document, { page: index, scale, clip, cache, skip, only }: EngineCalls["render"]["args"]): RenderResult {
  const page = doc.loadPage(index);
  // Markups being dragged: drawn on their own (`only`, on clear pixels) or left out of the page (`skip`).
  const lifting = only ?? skip;
  if (lifting && !(page instanceof mupdf.PDFPage)) {
    page.destroy();
    throw new Error("Only PDF pages have markups to lift.");
  }
  const [ox, oy, ox1, oy1] = page.getBounds();
  // RGBA straight from MuPDF (opaque white paper), so there's nothing to convert.
  const bbox: mupdf.Rect = clip
    ? // Only part of the page, for sharp detail at high zoom on big drawings.
      [Math.floor(clip.x * scale), Math.floor(clip.y * scale), Math.ceil((clip.x + clip.width) * scale), Math.ceil((clip.y + clip.height) * scale)]
    : [0, 0, Math.round((ox1 - ox) * scale) || 1, Math.round((oy1 - oy) * scale) || 1];
  const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, bbox, true);
  const width = pixmap.getWidth();
  const height = pixmap.getHeight();
  const ctm: mupdf.Matrix = [scale, 0, 0, scale, -ox * scale, -oy * scale];
  const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pixmap);
  // Sharp detail at high zoom is cached too, by the area it covers.
  const key = clip ? `${index}:${scale}:${bbox.join(",")}` : `${index}:${scale}`;
  if (only) {
    pixmap.clear(); // clear, not white: only the markups show
    for (const a of liftedAnnots(page as mupdf.PDFPage, only, true)) a.run(dev, ctm);
  } else {
    const cached = cache ? contentCache.get(key) : undefined;
    if (cached && cached.width === width && cached.height === height) {
      pixmap.getPixels().set(cached.pixels);
      cacheContent(key, width, height, cached.pixels); // most recently used
    } else {
      pixmap.clear(255);
      page.runPageContents(dev, ctm);
      if (cache) cacheContent(key, width, height, pixmap.getPixels().slice());
    }
    if (skip) for (const a of liftedAnnots(page as mupdf.PDFPage, skip, false)) a.run(dev, ctm);
    else page.runPageAnnots(dev, ctm);
    page.runPageWidgets(dev, ctm);
  }
  dev.close();
  dev.destroy();
  const out = pixmap.getPixels().slice();
  // MuPDF's see-through pixels are premultiplied; the browser's ImageData isn't.
  if (only)
    for (let i = 0; i < out.length; i += 4) {
      const a = out[i + 3];
      if (a === 0 || a === 255) continue;
      out[i] = (out[i] * 255) / a;
      out[i + 1] = (out[i + 1] * 255) / a;
      out[i + 2] = (out[i + 2] * 255) / a;
    }
  pixmap.destroy();
  page.destroy();
  return { page: index, width, height, pixels: out.buffer };
}

/**
 * The page's markups (in drawing order) that are (`want` true) or aren't among `ids`, counting
 * a markup's attached labels as part of it: they move with it (see updateAnnot).
 */
function liftedAnnots(page: mupdf.PDFPage, ids: number[], want: boolean): mupdf.PDFAnnotation[] {
  const set = new Set(ids);
  return page.getAnnotations().filter((a) => {
    const obj = a.getObject();
    const id = obj.isIndirect() ? obj.asIndirect() : -1;
    const irt = obj.get("IRT");
    const lifted = set.has(id) || (a.getType() === "FreeText" && irt.isIndirect() && set.has(irt.asIndirect()));
    return lifted === want;
  });
}
