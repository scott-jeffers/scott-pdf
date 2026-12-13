// Line work in scanned drawings, for snapping. A scan has no lines in it, only
// pixels, so this finds straight horizontal and vertical lines in the picture:
// thin lines become one line along their middle, thick ones (walls) become
// their two faces. Nothing is added to the document; the result only guides
// snapping, and is kept per page so it's worked out once.

import * as mupdf from "mupdf";
import { largeImages } from "./ocrprep";

export interface ScanLines {
  /** Segments as x0,y0,x1,y1 quadruples, in page space (from the page's top-left). */
  segments: number[];
  /** Ends of the segments, as x,y pairs. */
  points: number[];
}

/** Darker than this (0 black … 255 white) is ink. */
const INK = 160;
/** Shortest line found, in points. Shorter runs are letters, ticks and hatching. */
const MIN_LENGTH = 10;
/** Lines up to this thick (points) are drawn as one line; thicker ones by their faces. */
const THIN = 1.6;
/** Thicker than this (points) is a filled area or a dense patch, not a line. */
const MAX_THICK = 12;
/** Scan resolution used, in pixels per point: the picture's own, within these limits. */
const MIN_DENSITY = 100 / 72;
const MAX_DENSITY = 200 / 72;
const MAX_SEGMENTS = 40_000;

const cache = new Map<string, ScanLines>();

/** Straight lines in a page's scanned pictures. Empty for pages without one. */
export function scanLines(doc: mupdf.PDFDocument, index: number): ScanLines {
  const page = doc.loadPage(index);
  try {
    const images = largeImages(page);
    if (!images.length) return { segments: [], points: [] };
    // Same page, same pictures in the same places: same lines. Edits that only
    // add markups (most of them) keep the result.
    // The page's content streams and pictures are part of the key, so an edit
    // that rewrites them (redaction, flattening) finds the lines again.
    const ref = doc.findPage(index);
    const contents = ref.get("Contents").toString();
    const xobjects = ref.getInheritable("Resources").get("XObject").toString();
    const key = `${ref.isIndirect() ? ref.asIndirect() : index}|${contents}|${xobjects}|${page.getBounds().map((v) => v.toFixed(1)).join(",")}|${images.map((i) => i.box.map((v) => v.toFixed(1)).join(",")).join(";")}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const density = Math.min(MAX_DENSITY, Math.max(MIN_DENSITY, images[0].density));
    // The page without markups or form fields, so only the drawing is read.
    const pix = page.toPixmap(mupdf.Matrix.scale(density, density), mupdf.ColorSpace.DeviceGray, false, false);
    const w = pix.getWidth();
    const h = pix.getHeight();
    const stride = pix.getStride();
    const src = pix.getPixels();
    const ink = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) ink[y * w + x] = src[y * stride + x] < INK ? 1 : 0;
    pix.destroy();
    const segments: number[] = [];
    const k = 1 / density;
    for (const s of findLines(ink, w, h, density)) segments.push(s[0] * k, s[1] * k, s[2] * k, s[3] * k);
    // Vertical lines: the same search with rows and columns swapped.
    const t = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) t[x * h + y] = ink[y * w + x];
    for (const s of findLines(t, h, w, density)) segments.push(s[1] * k, s[0] * k, s[3] * k, s[2] * k);
    // Only lines on the scanned pictures (the rest of the page has its own line work).
    const boxes = images.map((i) => i.box);
    const kept: number[] = [];
    for (let i = 0; i < segments.length && kept.length < MAX_SEGMENTS * 4; i += 4) {
      const mx = (segments[i] + segments[i + 2]) / 2;
      const my = (segments[i + 1] + segments[i + 3]) / 2;
      if (boxes.some((b) => mx >= b[0] - 2 && mx <= b[2] + 2 && my >= b[1] - 2 && my <= b[3] + 2)) kept.push(segments[i], segments[i + 1], segments[i + 2], segments[i + 3]);
    }
    const points: number[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < kept.length; i += 2) {
      const key = `${Math.round(kept[i] * 4)},${Math.round(kept[i + 1] * 4)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      points.push(kept[i], kept[i + 1]);
    }
    const result = { segments: kept, points };
    if (cache.size > 200) cache.clear();
    cache.set(key, result);
    return result;
  } finally {
    page.destroy();
  }
}

/** Forget remembered lines (a different document was opened). */
export function clearScanLines(): void {
  cache.clear();
}

interface Band {
  last: number; // row of its latest run
  x0: number; // latest run
  x1: number;
  runs: number[]; // y, x0, x1 triples
}

/**
 * Horizontal lines in a 0/1 ink image (`w` wide, `h` tall), as pixel-space
 * segments [x0, y0, x1, y1]. Runs of ink along each row that overlap the run
 * on the row above belong to the same line; a slightly tilted line is a
 * staircase of such runs, a wall a stack of them.
 */
export function findLines(ink: Uint8Array, w: number, h: number, density: number): [number, number, number, number][] {
  const minRun = Math.max(8, Math.round(MIN_LENGTH * density * 0.5));
  const minLen = MIN_LENGTH * density;
  const out: [number, number, number, number][] = [];
  let open: Band[] = [];
  const finish = (b: Band) => lineFrom(b, density, minLen, out, ink, w, h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const next: Band[] = [];
    const used = new Set<Band>();
    let x = 0;
    while (x < w) {
      if (!ink[row + x]) {
        x++;
        continue;
      }
      // A run of ink, bridging one-pixel breaks in the scan.
      const start = x;
      let end = x;
      while (end < w && (ink[row + end] || (end + 1 < w && ink[row + end + 1]))) end++;
      x = end + 1;
      if (end - start < minRun) continue;
      // Continue the line above that overlaps this run most.
      let best: Band | null = null;
      let bestOverlap = 0;
      for (const b of open) {
        if (used.has(b)) continue;
        const overlap = Math.min(end, b.x1) - Math.max(start, b.x0);
        if (overlap > bestOverlap && overlap >= 0.3 * Math.min(end - start, b.x1 - b.x0)) {
          best = b;
          bestOverlap = overlap;
        }
      }
      const band = best ?? { last: y, x0: start, x1: end, runs: [] };
      band.last = y;
      band.x0 = start;
      band.x1 = end;
      band.runs.push(y, start, end);
      used.add(band);
      next.push(band);
    }
    for (const b of open) if (!used.has(b)) finish(b);
    open = next;
  }
  for (const b of open) finish(b);
  return out;
}

function lineFrom(b: Band, density: number, minLen: number, out: [number, number, number, number][], ink: Uint8Array, w: number, h: number): void {
  let x0 = Infinity;
  let x1 = -Infinity;
  for (let i = 0; i < b.runs.length; i += 3) {
    x0 = Math.min(x0, b.runs[i + 1]);
    x1 = Math.max(x1, b.runs[i + 2]);
  }
  if (x1 - x0 < minLen) return;
  // The middle of the ink down each column, fitted with a straight line
  // (least squares, weighted by how much ink the column has).
  const n = x1 - x0;
  const count = new Float64Array(n);
  const sumY = new Float64Array(n);
  for (let i = 0; i < b.runs.length; i += 3) {
    const y = b.runs[i] + 0.5;
    for (let x = b.runs[i + 1]; x < b.runs[i + 2]; x++) {
      count[x - x0]++;
      sumY[x - x0] += y;
    }
  }
  let sw = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  let covered = 0;
  for (let i = 0; i < n; i++) {
    const c = count[i];
    if (!c) continue;
    covered++;
    const x = x0 + i + 0.5;
    const y = sumY[i] / c;
    sw += c;
    sx += c * x;
    sy += c * y;
    sxx += c * x * x;
    sxy += c * x * y;
  }
  if (!covered || covered < 0.6 * n) return;
  const thick = sw / covered;
  if (thick > MAX_THICK * density) return;
  const den = sw * sxx - sx * sx;
  const slope = Math.abs(den) > 1e-9 ? (sw * sxy - sx * sy) / den : 0;
  // Only near-horizontal lines (a degree or two of scan skew).
  if (Math.abs(slope) > 0.035) return;
  const at = (x: number) => sy / sw + slope * (x - sx / sw);
  const half = thick / 2;
  // Text, not a line: a row through a word is ink with more ink just above and
  // below it (the letters). A real line has clear paper on at least one side;
  // an underline or a slab edge has text or hatching on one side only.
  const gap = Math.max(2, Math.round(0.8 * density));
  let above = 0;
  let below = 0;
  for (let x = x0; x < x1; x++) {
    const c = at(x + 0.5);
    const ya = Math.floor(c - half - gap);
    const yb = Math.floor(c + half + gap);
    if (ya >= 0 && ink[ya * w + x]) above++;
    if (yb < h && ink[yb * w + x]) below++;
  }
  if (above > 0.3 * n && below > 0.3 * n) return;
  const ex0 = x0;
  const ex1 = x1;
  if (thick <= THIN * density) {
    out.push([ex0, at(ex0), ex1, at(ex1)]);
    return;
  }
  // A wall or other thick line: its two faces.
  out.push([ex0, at(ex0) - half, ex1, at(ex1) - half]);
  out.push([ex0, at(ex0) + half, ex1, at(ex1) + half]);
}
