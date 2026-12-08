// Visual search: find every copy of a symbol on the drawings. The symbol and the
// pages are rendered, line work becomes ink, and the symbol is slid over each page:
// cheap ink counts rule out almost every spot, and the rest are scored by how
// well the ink lines up (allowing a pixel of slack either way).

import type { Engine } from "./engine/client";
import type { DocumentInfo } from "./engine/protocol";

export interface Match {
  page: number;
  rect: { x: number; y: number; width: number; height: number };
  score: number;
}

export interface VisualSearchOptions {
  pages: number[];
  rotations: boolean;
  /** 0..1: how alike a spot must be (0.8 is a good default). */
  threshold: number;
  signal?: AbortSignal;
  progress?(done: number, total: number): void;
}

interface Bitmap {
  w: number;
  h: number;
  ink: Uint8Array;
}

const INK = 170;

function binarize(rgba: Uint8ClampedArray, w: number, h: number): Bitmap {
  const ink = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < ink.length; i++, p += 4) if (0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2] < INK) ink[i] = 1;
  return { w, h, ink };
}

function dilate(b: Bitmap): Uint8Array {
  const { w, h, ink } = b;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (ink[i] || (x > 0 && ink[i - 1]) || (x < w - 1 && ink[i + 1]) || (y > 0 && ink[i - w]) || (y < h - 1 && ink[i + w])) out[i] = 1;
    }
  return out;
}

/** The symbol cut down to its ink, so a loose box around it doesn't matter. */
function trim(b: Bitmap): Bitmap & { ox: number; oy: number } {
  let x0 = b.w, y0 = b.h, x1 = -1, y1 = -1;
  for (let y = 0; y < b.h; y++)
    for (let x = 0; x < b.w; x++)
      if (b.ink[y * b.w + x]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return { w: 0, h: 0, ink: new Uint8Array(0), ox: 0, oy: 0 };
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const ink = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) ink.set(b.ink.subarray((y + y0) * b.w + x0, (y + y0) * b.w + x0 + w), y * w);
  return { w, h, ink, ox: x0, oy: y0 };
}

function rotate90(b: Bitmap): Bitmap {
  const ink = new Uint8Array(b.w * b.h);
  // (x, y) → (h-1-y, x)
  for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) ink[x * b.h + (b.h - 1 - y)] = b.ink[y * b.w + x];
  return { w: b.h, h: b.w, ink };
}

const GRID = 4;

interface Template {
  b: Bitmap;
  dil: Uint8Array;
  count: number;
  cells: number[];
  /** Offsets of ink pixels within the template, as (y * pageWidth + x) filled in per page. */
  inkXY: number[];
}

function makeTemplate(b: Bitmap): Template {
  const dil = dilate(b);
  let count = 0;
  const cells = new Array(GRID * GRID).fill(0);
  const inkXY: number[] = [];
  for (let y = 0; y < b.h; y++)
    for (let x = 0; x < b.w; x++)
      if (b.ink[y * b.w + x]) {
        count++;
        cells[Math.min(GRID - 1, Math.floor((y * GRID) / b.h)) * GRID + Math.min(GRID - 1, Math.floor((x * GRID) / b.w))]++;
        inkXY.push(x, y);
      }
  return { b, dil, count, cells, inkXY };
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

export async function visualSearch(engine: Engine, info: DocumentInfo, src: { page: number; rect: { x: number; y: number; width: number; height: number } }, o: VisualSearchOptions): Promise<Match[]> {
  const { rect } = src;
  // A scale that gives the symbol ~36 px on its short side, within reason for the page size.
  const biggest = Math.max(...o.pages.map((p) => info.pages[p].width * info.pages[p].height));
  let s = Math.min(3, Math.max(0.6, 36 / Math.max(4, Math.min(rect.width, rect.height))));
  s = Math.min(s, Math.sqrt(20e6 / biggest));
  const r = await engine.call("render", { page: src.page, scale: s, clip: rect });
  const sym = trim(binarize(new Uint8ClampedArray(r.pixels), r.width, r.height));
  let symCount = 0;
  for (const v of sym.ink) symCount += v;
  if (sym.w < 3 || sym.h < 3 || symCount < 10) throw new Error("There's not enough line work in that box to search for. Draw the box around a symbol.");

  const templates: Template[] = [makeTemplate(sym)];
  if (o.rotations) {
    let b: Bitmap = sym;
    for (let k = 0; k < 3; k++) {
      b = rotate90(b);
      // Skip turns that look the same as one we have (symmetric symbols).
      if (!templates.some((t) => t.b.w === b.w && t.b.h === b.h && t.b.ink.every((v, i) => v === b.ink[i]))) templates.push(makeTemplate(b));
    }
  }

  const found: Match[] = [];
  let done = 0;
  for (const page of o.pages) {
    if (o.signal?.aborted) break;
    const pr = await engine.call("render", { page, scale: s });
    const P = binarize(new Uint8ClampedArray(pr.pixels), pr.width, pr.height);
    const Pd = dilate(P);
    const W = P.w;
    const H = P.h;
    // Integral image of ink: any window's ink count in four lookups.
    const I = new Int32Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
      let row = 0;
      for (let x = 0; x < W; x++) {
        row += P.ink[y * W + x];
        I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + row;
      }
    }
    const sum = (x0: number, y0: number, x1: number, y1: number) => I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0];
    const hits: Match[] = [];
    for (const t of templates) {
      const { w: tw, h: th } = t.b;
      if (tw > W || th > H) continue;
      const lo = t.count * 0.7;
      const hi = t.count * 1.3;
      const cx = Array.from({ length: GRID + 1 }, (_, i) => Math.round((i * tw) / GRID));
      const cy = Array.from({ length: GRID + 1 }, (_, i) => Math.round((i * th) / GRID));
      const slack = t.count * 0.35;
      for (let y = 0; y + th <= H; y++) {
        if (y % 64 === 0) {
          await tick();
          if (o.signal?.aborted) break;
        }
        for (let x = 0; x + tw <= W; x++) {
          const c = sum(x, y, x + tw, y + th);
          if (c < lo || c > hi) continue;
          // Where the ink sits, cell by cell.
          let off = 0;
          for (let gy = 0; gy < GRID && off <= slack; gy++)
            for (let gx = 0; gx < GRID; gx++) off += Math.abs(sum(x + cx[gx], y + cy[gy], x + cx[gx + 1], y + cy[gy + 1]) - t.cells[gy * GRID + gx]);
          if (off > slack) continue;
          // Ink of the symbol landing near page ink, and page ink landing near the symbol's.
          let a = 0;
          for (let k = 0; k < t.inkXY.length; k += 2) a += Pd[(y + t.inkXY[k + 1]) * W + x + t.inkXY[k]];
          if ((a + c) / (t.count + c) < o.threshold) continue;
          let bHits = 0;
          for (let yy = 0; yy < th; yy++) {
            const base = (y + yy) * W + x;
            const tb = yy * tw;
            for (let xx = 0; xx < tw; xx++) if (P.ink[base + xx] && t.dil[tb + xx]) bHits++;
          }
          const score = (a + bHits) / (t.count + c);
          if (score >= o.threshold) hits.push({ page, rect: { x: x / s, y: y / s, width: tw / s, height: th / s }, score });
        }
      }
    }
    // Keep the best of overlapping hits.
    hits.sort((p, q) => q.score - p.score);
    const kept: Match[] = [];
    for (const h of hits) {
      const overlaps = kept.some((k) => {
        const ix = Math.max(0, Math.min(k.rect.x + k.rect.width, h.rect.x + h.rect.width) - Math.max(k.rect.x, h.rect.x));
        const iy = Math.max(0, Math.min(k.rect.y + k.rect.height, h.rect.y + h.rect.height) - Math.max(k.rect.y, h.rect.y));
        return ix * iy > 0.3 * Math.min(k.rect.width * k.rect.height, h.rect.width * h.rect.height);
      });
      if (!overlaps) kept.push(h);
    }
    found.push(...kept);
    done++;
    o.progress?.(done, o.pages.length);
  }
  return found;
}
