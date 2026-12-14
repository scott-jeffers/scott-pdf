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
export function renderPage(doc: mupdf.Document, { page: index, scale, clip, cache }: EngineCalls["render"]["args"]): RenderResult {
  const page = doc.loadPage(index);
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
  const key = `${index}:${scale}`;
  const cached = cache && !clip ? contentCache.get(key) : undefined;
  if (cached && cached.width === width && cached.height === height) {
    pixmap.getPixels().set(cached.pixels);
    cacheContent(key, width, height, cached.pixels); // most recently used
  } else {
    pixmap.clear(255);
    page.runPageContents(dev, ctm);
    if (cache && !clip) cacheContent(key, width, height, pixmap.getPixels().slice());
  }
  page.runPageAnnots(dev, ctm);
  page.runPageWidgets(dev, ctm);
  dev.close();
  dev.destroy();
  const out = pixmap.getPixels().slice();
  pixmap.destroy();
  page.destroy();
  return { page: index, width, height, pixels: out.buffer };
}
