// Visual search: find every copy of a symbol on the drawings.
//
// Long straight lines (walls, grid and dimension lines, leaders, hatching) are
// treated as background on the page and in the symbol alike, so a receptacle on a
// wall matches one on any other wall, and a line through a symbol doesn't hide it.
//
// Two passes. A quick one renders each page whole and slides the symbol over it:
// ink counts rule out almost every spot, and the rest only need most of the
// symbol's line work to land on the page's. That keeps the real copies but also
// lets through look-alikes. A careful one renders each of those spots sharply (the
// symbol ~60 px across, however big the sheet) and checks both ways:
//  - the symbol's ink must land on the page's ink in every part of the symbol, not
//    just on average, so a hexagon with an A doesn't pass for one with a B;
//  - the page's ink must land on the symbol's, so a circle with an X in it doesn't
//    pass for a plain circle, and nothing may touch the symbol from outside that
//    wasn't beside the one the user boxed, so the S of an S3 isn't taken for an S.

import type { Engine } from "./engine/client";
import type { DocumentInfo, GreyClip } from "./engine/protocol";

export interface Match {
  page: number;
  rect: { x: number; y: number; width: number; height: number };
  score: number;
  /** How the score came about (for tuning; see tests/vsearch). */
  detail?: Score;
}

export interface VisualSearchOptions {
  pages: number[];
  /** Also find copies turned 90°, 180° or 270°. */
  rotations: boolean;
  /** Also find mirrored copies (doors swung the other way). */
  mirrors?: boolean;
  /** 0..1: how alike a spot must be, in its worst part (0.75 is a good default). */
  threshold: number;
  signal?: AbortSignal;
  progress?(done: number, total: number): void;
}

type Box = { x: number; y: number; width: number; height: number };

export interface Bitmap {
  w: number;
  h: number;
  ink: Uint8Array;
}

/**
 * What counts as ink: anything clearly darker than the paper. Scans have grey
 * paper and faint thin lines, so a fixed cut-off loses them; the paper's shade is
 * read from the render itself (most of any drawing is blank paper).
 */
export function inkLevel(grey: Uint8Array): number {
  const hist = new Uint32Array(256);
  for (let i = 0; i < grey.length; i++) hist[grey[i]]++;
  // The paper: the shade that 60% of pixels are at least as dark as.
  let n = 0;
  let paper = 255;
  for (let v = 0; v < 256; v++) {
    n += hist[v];
    if (n >= 0.6 * grey.length) {
      paper = v;
      break;
    }
  }
  return Math.max(60, paper - 40);
}

export function binarize(grey: Uint8Array, w: number, h: number, level = inkLevel(grey)): Bitmap {
  const ink = new Uint8Array(w * h);
  for (let i = 0; i < ink.length; i++) if (grey[i] < level) ink[i] = 1;
  return { w, h, ink };
}

/** Grow ink by r pixels (a square, so diagonal lines grow as much as straight ones). */
export function dilate(b: Bitmap, r = 1): Uint8Array {
  const { w, h, ink } = b;
  // Rows, then columns.
  const row = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let last = -1e9;
    for (let x = 0; x < w; x++) {
      if (ink[o + x]) last = x;
      if (x - last <= r) row[o + x] = 1;
    }
    last = 1e9;
    for (let x = w - 1; x >= 0; x--) {
      if (ink[o + x]) last = x;
      if (last - x <= r) row[o + x] = 1;
    }
  }
  const out = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) {
    let last = -1e9;
    for (let y = 0; y < h; y++) {
      if (row[y * w + x]) last = y;
      if (y - last <= r) out[y * w + x] = 1;
    }
    last = 1e9;
    for (let y = h - 1; y >= 0; y--) {
      if (row[y * w + x]) last = y;
      if (last - y <= r) out[y * w + x] = 1;
    }
  }
  return out;
}

/**
 * Ink that belongs to long straight lines: runs of at least `len` pixels across,
 * down or along either diagonal. Walls, grid and dimension lines, leaders and
 * hatching are all made of these; a symbol's own strokes are shorter than the
 * symbol. Search treats this ink as background on both sides.
 */
export function longLines(b: Bitmap, len: number, edgeLen = len): Uint8Array {
  const { w, h, ink } = b;
  const out = new Uint8Array(w * h);
  // Walk every line of pixels in direction (dx, dy). In a small clip, a run that
  // reaches the clip's edge carries on beyond it, so it needs only edgeLen.
  const walk = (x: number, y: number, dx: number, dy: number) => {
    let run = 0;
    let fromEdge = true;
    for (;; x += dx, y += dy) {
      const inside = x >= 0 && y >= 0 && x < w && y < h;
      if (inside && ink[y * w + x]) {
        run++;
        continue;
      }
      if (run >= len || (run >= edgeLen && (fromEdge || !inside))) for (let k = 1; k <= run; k++) out[(y - k * dy) * w + (x - k * dx)] = 1;
      run = 0;
      fromEdge = false;
      if (!inside) return;
    }
  };
  for (let y = 0; y < h; y++) walk(0, y, 1, 0);
  for (let x = 0; x < w; x++) walk(x, 0, 0, 1);
  // Diagonals start on the top row and the left (↘) or right (↙) column.
  for (let x = 0; x < w; x++) {
    walk(x, 0, 1, 1);
    walk(x, 0, -1, 1);
  }
  for (let y = 1; y < h; y++) {
    walk(0, y, 1, 1);
    walk(w - 1, y, -1, 1);
  }
  return out;
}

/**
 * Where the page has ink, grown by 1 px: 1 near the page's own ink, 2 near only
 * long-line ink (a wall or hatching that may hide part of a symbol), 0 blank.
 */
function nearMap(all: Bitmap, mine: Bitmap): Uint8Array {
  const near = dilate(mine, 1);
  const lineInk = new Uint8Array(all.ink.length);
  for (let i = 0; i < lineInk.length; i++) lineInk[i] = all.ink[i] & (mine.ink[i] ^ 1);
  const line = dilate({ w: all.w, h: all.h, ink: lineInk }, 1);
  for (let i = 0; i < near.length; i++) if (!near[i] && line[i]) near[i] = 2;
  return near;
}

/** Part of a bitmap (outside it counts as blank). */
function crop(b: Bitmap, x0: number, y0: number, w: number, h: number): Bitmap {
  const ink = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = y + y0;
    if (sy < 0 || sy >= b.h) continue;
    for (let x = 0; x < w; x++) {
      const sx = x + x0;
      if (sx >= 0 && sx < b.w) ink[y * w + x] = b.ink[sy * b.w + sx];
    }
  }
  return { w, h, ink };
}

/** Ink without the long lines. */
function own(b: Bitmap, lines: Uint8Array): Bitmap {
  const ink = new Uint8Array(b.ink.length);
  for (let i = 0; i < ink.length; i++) ink[i] = b.ink[i] & (lines[i] ^ 1);
  return { w: b.w, h: b.h, ink };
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

function mirror(b: Bitmap): Bitmap {
  const ink = new Uint8Array(b.w * b.h);
  for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) ink[y * b.w + (b.w - 1 - x)] = b.ink[y * b.w + x];
  return { w: b.w, h: b.h, ink };
}

const count = (a: Uint8Array) => {
  let n = 0;
  for (let i = 0; i < a.length; i++) n += a[i];
  return n;
};

// ---- Quick pass ----------------------------------------------------------------------

const GRID = 4;

interface Coarse {
  b: Bitmap;
  count: number;
  cells: number[];
  /** (x, y) of every ink pixel. */
  inkXY: Int32Array;
}

function coarseTemplate(b: Bitmap): Coarse {
  const cells = new Array(GRID * GRID).fill(0);
  const xy: number[] = [];
  for (let y = 0; y < b.h; y++)
    for (let x = 0; x < b.w; x++)
      if (b.ink[y * b.w + x]) {
        cells[Math.min(GRID - 1, Math.floor((y * GRID) / b.h)) * GRID + Math.min(GRID - 1, Math.floor((x * GRID) / b.w))]++;
        xy.push(x, y);
      }
  return { b, count: xy.length / 2, cells, inkXY: Int32Array.from(xy) };
}

/** Lenient: how much of the symbol's ink lands near page ink. Look-alikes pass too. */
const QUICK = 0.65;

// ---- Careful pass --------------------------------------------------------------------

/** The symbol is judged in PARTS x PARTS parts as well as whole. */
const PARTS = 4;

interface Fine {
  b: Bitmap;
  count: number;
  inkXY: Int32Array;
  /** Symbol ink grown by 2 px: page ink inside it is accounted for. */
  near: Uint8Array;
  /** The part (of PARTS x PARTS) each pixel of the symbol falls in. */
  part: Uint8Array;
  partInk: number[];
  /** Stride through inkXY for a sample of ~80 pixels. */
  step: number;
  /** Width of the margin looked at around the symbol. */
  g: number;
  /** Ink around the symbol where the user boxed it, grown by 2 px: (w + 2g) x (h + 2g). */
  haloNear: Uint8Array;
}

/** From the symbol with a margin of g pixels around it. */
function fineTemplate(halo: Bitmap, g: number): Fine {
  const b = crop(halo, g, g, halo.w - 2 * g, halo.h - 2 * g);
  const xy: number[] = [];
  const part = new Uint8Array(b.w * b.h);
  const partInk = new Array(PARTS * PARTS).fill(0);
  for (let y = 0; y < b.h; y++)
    for (let x = 0; x < b.w; x++) {
      const p = Math.min(PARTS - 1, Math.floor((y * PARTS) / b.h)) * PARTS + Math.min(PARTS - 1, Math.floor((x * PARTS) / b.w));
      part[y * b.w + x] = p;
      if (b.ink[y * b.w + x]) {
        xy.push(x, y);
        partInk[p]++;
      }
    }
  // Only what was around the symbol, not the symbol itself.
  const around = { w: halo.w, h: halo.h, ink: halo.ink.slice() };
  for (let y = g; y < halo.h - g; y++) around.ink.fill(0, y * halo.w + g, y * halo.w + halo.w - g);
  const step = 2 * Math.max(1, Math.floor(xy.length / 2 / 80));
  return { b, count: xy.length / 2, inkXY: Int32Array.from(xy), near: dilate(b, 2), part, partInk, step, g, haloNear: dilate(around, 2) };
}

/** Share of a sample (~80 pixels) of the symbol's ink that lands near page ink. */
function sampled(t: Fine, near: Uint8Array, W: number, x: number, y: number): number {
  let n = 0;
  let hit = 0;
  for (let k = 0; k < t.inkXY.length; k += t.step) {
    n++;
    if (near[(y + t.inkXY[k + 1]) * W + x + t.inkXY[k]]) hit++;
  }
  return hit / n;
}

export interface Score {
  score: number;
  /** Share of the symbol's ink that lands on page ink. */
  symbol: number;
  /** Share of the page's ink that the symbol accounts for. */
  page: number;
  /** The worst-matching of the symbol's parts. */
  worstPart: number;
}

/**
 * How well the symbol matches the page bitmap with its top-left at (x, y).
 * `P` is the page's ink without long lines; `pageNear` is from nearMap(). Returns
 * null when the symbol's own ink doesn't reach `min` (the cheap test, done first).
 */
function scoreAt(t: Fine, P: Bitmap, pageNear: Uint8Array, x: number, y: number, min: number, scratch: Int32Array): Score | null {
  const W = P.w;
  const { w: tw, h: th } = t.b;
  // A first look at every 6th ink pixel throws out most shifts cheaply.
  let few = 0;
  let fewHit = 0;
  for (let k = 0; k < t.inkXY.length; k += 12) {
    few++;
    if (pageNear[(y + t.inkXY[k + 1]) * W + x + t.inkXY[k]]) fewHit++;
  }
  if (fewHit < (min - 0.15) * few) return null;
  const partHit = new Array(PARTS * PARTS).fill(0);
  const partHidden = new Array(PARTS * PARTS).fill(0);
  let hit = 0;
  // Symbol ink that falls on a long line can't be told apart from the line, so it
  // neither counts for nor against (a light on hatching, a stem on a wall).
  let hidden = 0;
  // Give up as soon as too much of the symbol has missed.
  let allowed = t.count - min * t.count;
  for (let k = 0; k < t.inkXY.length; k += 2) {
    const tx = t.inkXY[k];
    const ty = t.inkXY[k + 1];
    const v = pageNear[(y + ty) * W + x + tx];
    if (v === 1) {
      hit++;
      partHit[t.part[ty * tw + tx]]++;
    } else if (v === 2) {
      hidden++;
      partHidden[t.part[ty * tw + tx]]++;
    } else if (--allowed < 0) return null;
  }
  // Mostly hidden is too little to go on.
  if (hidden > 0.4 * t.count) return null;
  const symbol = hit / (t.count - hidden);
  if (symbol < min) return null;

  // Page ink in the box that the symbol doesn't account for, in connected pieces.
  // scratch: 0 = nothing, 1 = unaccounted ink not yet visited, 2 = visited.
  let accounted = 0;
  let loose = 0;
  for (let yy = 0; yy < th; yy++) {
    const base = (y + yy) * W + x;
    for (let xx = 0; xx < tw; xx++) {
      const i = yy * tw + xx;
      if (!P.ink[base + xx]) scratch[i] = 0;
      else if (t.near[i]) {
        scratch[i] = 0;
        accounted++;
      } else {
        scratch[i] = 1;
        loose++;
      }
    }
  }
  let extra = 0;
  const partExtra = new Array(PARTS * PARTS).fill(0);
  if (loose) {
    const stack: number[] = [];
    const members: number[] = [];
    for (let i = 0; i < tw * th; i++) {
      if (scratch[i] !== 1) continue;
      // Flood one piece.
      stack.length = 0;
      members.length = 0;
      stack.push(i);
      scratch[i] = 2;
      let edge = false;
      let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
      while (stack.length) {
        const j = stack.pop()!;
        members.push(j);
        const jx = j % tw;
        const jy = (j - jx) / tw;
        sx += jx;
        sy += jy;
        sxx += jx * jx;
        syy += jy * jy;
        sxy += jx * jy;
        if (jx === 0 || jy === 0 || jx === tw - 1 || jy === th - 1) edge = true;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = jy + dy;
          if (ny < 0 || ny >= th) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = jx + dx;
            if (nx < 0 || nx >= tw) continue;
            const n = ny * tw + nx;
            if (scratch[n] === 1) {
              scratch[n] = 2;
              stack.push(n);
            }
          }
        }
      }
      const n = members.length;
      // Specks (scan noise) don't count.
      if (n <= 4) continue;
      if (edge) {
        // A straight line that carries on out of the box: the wall or leader the
        // symbol sits on. Thin means little spread across its own direction.
        const mx = sx / n;
        const my = sy / n;
        const a = sxx / n - mx * mx;
        const b = syy / n - my * my;
        const c = sxy / n - mx * my;
        const across = (a + b) / 2 - Math.sqrt(((a - b) / 2) ** 2 + c * c);
        if (across <= 1.6 * 1.6) continue;
      }
      extra += n;
      for (const j of members) partExtra[t.part[j]]++;
    }
  }
  // Ink touching the symbol from outside its box that wasn't there where the user
  // boxed it: the rest of a bigger symbol (the 3 of an S3 when looking for S). The
  // whole of each such piece counts, not just the bit that reaches in.
  const g = t.g;
  const hw = tw + 2 * g;
  let seen: Uint8Array | null = null;
  let beside = 0;
  const stack: number[] = [];
  for (let yy = -g; yy < th + g; yy++) {
    const py = y + yy;
    if (py < 0 || py >= P.h) continue;
    for (let xx = -g; xx < tw + g; xx++) {
      if (yy >= 0 && yy < th && xx >= 0 && xx < tw) {
        xx = tw - 1;
        continue;
      }
      const px = x + xx;
      const i0 = py * W + px;
      if (px < 0 || px >= W || !P.ink[i0] || t.haloNear[(yy + g) * hw + xx + g]) continue;
      seen ??= new Uint8Array(W * P.h);
      if (seen[i0]) continue;
      seen[i0] = 1;
      stack.push(i0);
      while (stack.length && beside < 2 * t.count) {
        const j = stack.pop()!;
        const jx = j % W;
        const jy = (j - jx) / W;
        // Inside the box it's already been counted.
        if (!(jx >= x && jx < x + tw && jy >= y && jy < y + th)) beside++;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const nx = jx + dx;
            const ny = jy + dy;
            if (nx < 0 || ny < 0 || nx >= W || ny >= P.h) continue;
            const n = ny * W + nx;
            if (P.ink[n] && !seen[n]) {
              seen[n] = 1;
              stack.push(n);
            }
          }
      }
      stack.length = 0;
    }
  }
  extra += Math.max(0, beside - 4);
  const page = accounted + extra ? accounted / (accounted + extra) : 0;
  let worstPart = 1;
  for (let p = 0; p < PARTS * PARTS; p++) {
    // Parts with hardly any of the symbol's ink are too small to judge alone.
    if (t.partInk[p] - partHidden[p] < t.count / 40 && partExtra[p] < t.count / 40) continue;
    const s = partHit[p] / Math.max(1, t.partInk[p] - partHidden[p] + partExtra[p]);
    if (s < worstPart) worstPart = s;
  }
  // Every part of the symbol has to match, not just most of it on average.
  return { score: Math.min(symbol, page, worstPart), symbol, page, worstPart };
}

/** Two templates the same but for anti-aliasing (a turned copy of a symmetric symbol). */
function sameShape(a: Bitmap, b: Bitmap): boolean {
  if (Math.abs(a.w - b.w) > 1 || Math.abs(a.h - b.h) > 1) return false;
  const bn = dilate(b, 1);
  const an = dilate(a, 1);
  let hit = 0, n = 0, hit2 = 0, n2 = 0;
  for (let y = 0; y < Math.min(a.h, b.h); y++)
    for (let x = 0; x < Math.min(a.w, b.w); x++) {
      if (a.ink[y * a.w + x]) {
        n++;
        hit += bn[y * b.w + x];
      }
      if (b.ink[y * b.w + x]) {
        n2++;
        hit2 += an[y * a.w + x];
      }
    }
  return hit >= 0.98 * n && hit2 >= 0.98 * n2;
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

const overlap = (k: Box, h: Box) => {
  const ix = Math.max(0, Math.min(k.x + k.width, h.x + h.width) - Math.max(k.x, h.x));
  const iy = Math.max(0, Math.min(k.y + k.height, h.y + h.height) - Math.max(k.y, h.y));
  return ix * iy > 0.3 * Math.min(k.width * k.height, h.width * h.height);
};

/** Keep the best of overlapping hits. */
function best<T extends { rect: Box; score: number }>(hits: T[]): T[] {
  hits.sort((p, q) => q.score - p.score);
  const kept: T[] = [];
  for (const h of hits) if (!kept.some((k) => overlap(k.rect, h.rect))) kept.push(h);
  return kept;
}

interface Spot {
  rect: Box;
  score: number;
  /** Bit per variant that the quick pass liked here. */
  variants: number;
}

/** One spot per place, remembering every variant that liked it. */
function bestSpots(spots: Spot[]): Spot[] {
  spots.sort((p, q) => q.score - p.score);
  // Kept spots by grid square, so each spot is checked against its neighbours only.
  let size = 1;
  for (const s of spots) size = Math.max(size, s.rect.width, s.rect.height);
  const grid = new Map<number, Spot[]>();
  const key = (gx: number, gy: number) => gy * 100003 + gx;
  const kept: Spot[] = [];
  for (const h of spots) {
    const gx = Math.floor(h.rect.x / size);
    const gy = Math.floor(h.rect.y / size);
    let k: Spot | undefined;
    for (let dy = -1; dy <= 1 && !k; dy++) for (let dx = -1; dx <= 1 && !k; dx++) k = grid.get(key(gx + dx, gy + dy))?.find((k) => overlap(k.rect, h.rect));
    if (k) k.variants |= h.variants;
    else {
      kept.push(h);
      const cell = grid.get(key(gx, gy));
      if (cell) cell.push(h);
      else grid.set(key(gx, gy), [h]);
    }
  }
  return kept;
}

/** Most spots the careful pass looks at on one page. */
const MAX_SPOTS = 4000;

export async function visualSearch(engine: Engine, info: DocumentInfo, src: { page: number; rect: Box }, o: VisualSearchOptions): Promise<Match[]> {
  const { rect } = src;
  const short = Math.max(4, Math.min(rect.width, rect.height));
  // Quick pass: the symbol ~28 px on its short side, within reason for the page size.
  const biggest = Math.max(...o.pages.map((p) => info.pages[p].width * info.pages[p].height));
  let sc = Math.min(3, Math.max(0.6, 28 / short));
  sc = Math.min(sc, Math.sqrt(12e6 / biggest));
  // Careful pass: ~60 px, whatever the sheet size.
  const sf = Math.max(sc, Math.min(10, 60 / short));

  // Lines longer than the symbol's diagonal are background (in points).
  const reachLine = 1.2 * Math.hypot(rect.width, rect.height);
  const symbolAt = async (scale: number) => {
    // Rendered with room around it, so a wall that runs through the box is seen whole.
    const ctx = { x: rect.x - reachLine, y: rect.y - reachLine, width: rect.width + 2 * reachLine, height: rect.height + 2 * reachLine };
    const [r] = await engine.call("render-clips", { page: src.page, scale, clips: [ctx] });
    const all = binarize(r.grey, r.width, r.height);
    const mine = own(all, longLines(all, Math.round(reachLine * scale)));
    // Back to the box the user drew.
    const x0 = Math.max(0, Math.floor(rect.x * scale) - r.x);
    const y0 = Math.max(0, Math.floor(rect.y * scale) - r.y);
    const w = Math.min(r.width - x0, Math.ceil(rect.width * scale));
    const sym = trim(crop(mine, x0, y0, w, Math.min(r.height - y0, Math.ceil(rect.height * scale))));
    // And a margin around the symbol's ink, to see what's close by.
    const g = Math.max(2, Math.round(0.2 * Math.min(sym.w, sym.h)));
    return { sym, g, halo: crop(mine, x0 + sym.ox - g, y0 + sym.oy - g, sym.w + 2 * g, sym.h + 2 * g) };
  };
  const coarseSym = (await symbolAt(sc)).sym;
  const fine = await symbolAt(sf);
  if (coarseSym.w < 3 || coarseSym.h < 3 || count(coarseSym.ink) < 10 || count(fine.sym.ink) < 20) throw new Error("There's not enough line work in that box to search for. Draw the box around a symbol.");

  // Every way the symbol can appear: turned, mirrored, or both.
  const variants: { c: Coarse; f: Fine }[] = [];
  const turns = o.rotations ? 4 : 1;
  for (const flip of o.mirrors ? [false, true] : [false]) {
    let c: Bitmap = flip ? mirror(coarseSym) : coarseSym;
    let f: Bitmap = flip ? mirror(fine.halo) : fine.halo;
    for (let k = 0; k < turns; k++) {
      if (k) {
        c = rotate90(c);
        f = rotate90(f);
      }
      const ft = fineTemplate(f, fine.g);
      // Skip ones that look the same as one we have (symmetric symbols).
      if (!variants.some((v) => sameShape(v.f.b, ft.b))) variants.push({ c: coarseTemplate(c), f: ft });
    }
  }

  const found: Match[] = [];
  let done = 0;
  for (const page of o.pages) {
    if (o.signal?.aborted) break;
    const pi = info.pages[page];
    const [pr] = await engine.call("render-clips", { page, scale: sc, clips: [{ x: 0, y: 0, width: pi.width, height: pi.height }] });
    const level = inkLevel(pr.grey);
    const P = binarize(pr.grey, pr.width, pr.height, level);
    const Q = own(P, longLines(P, Math.round(reachLine * sc)));
    const Pd = nearMap(P, Q);
    const W = P.w;
    const H = P.h;
    // Integral image of ink: any window's ink count in four lookups.
    const I = new Int32Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
      let row = 0;
      for (let x = 0; x < W; x++) {
        row += Q.ink[y * W + x];
        I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + row;
      }
    }
    const sum = (x0: number, y0: number, x1: number, y1: number) => I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0];
    const quick = Math.min(QUICK, o.threshold - 0.05);
    let spots: Spot[] = [];
    for (let vi = 0; vi < variants.length; vi++) {
      const t = variants[vi].c;
      const { w: tw, h: th } = t.b;
      if (tw > W || th > H) continue;
      // The spot may hold more ink than the symbol (a wall or leader running
      // through it) but not much less.
      const lo = t.count * 0.6;
      const hi = t.count * 2.2;
      const cx = Array.from({ length: GRID + 1 }, (_, i) => Math.round((i * tw) / GRID));
      const cy = Array.from({ length: GRID + 1 }, (_, i) => Math.round((i * th) / GRID));
      const slack = t.count * 0.4;
      const need = t.count * quick;
      for (let y = 0; y + th <= H; y++) {
        if (y % 64 === 0) {
          await tick();
          if (o.signal?.aborted) break;
        }
        for (let x = 0; x + tw <= W; x++) {
          const c = sum(x, y, x + tw, y + th);
          if (c < lo || c > hi) continue;
          // Where the symbol has ink, the spot needs about as much, cell by cell.
          let short = 0;
          for (let gy = 0; gy < GRID && short <= slack; gy++)
            for (let gx = 0; gx < GRID; gx++) short += Math.max(0, t.cells[gy * GRID + gx] - sum(x + cx[gx], y + cy[gy], x + cx[gx + 1], y + cy[gy + 1]));
          if (short > slack) continue;
          let a = 0;
          for (let k = 0; k < t.inkXY.length; k += 2) if (Pd[(y + t.inkXY[k + 1]) * W + x + t.inkXY[k]]) a++;
          if (a >= need) spots.push({ rect: { x: x / sc, y: y / sc, width: tw / sc, height: th / sc }, score: a / t.count, variants: 1 << vi });
        }
      }
    }
    spots = bestSpots(spots).slice(0, MAX_SPOTS);

    // Careful pass: look at each spot sharply, a little around where the quick pass put it.
    const reach = 1.5 / sc + 0.5; // points
    // Room around each spot: enough to see the margin and to tell lines that run on.
    const margin = 0.3 * Math.max(rect.width, rect.height);
    const maxW = Math.max(...variants.map((v) => v.f.b.w)) / sf;
    const maxH = Math.max(...variants.map((v) => v.f.b.h)) / sf;
    const hits: Match[] = [];
    const scratch = new Int32Array(Math.max(...variants.map((v) => v.f.b.w * v.f.b.h)));
    // Spots are looked at in tiles (~1024 px square), one render each, since every
    // render walks the whole page's content.
    const tile = 1024 / sf;
    const tiles = new Map<string, Spot[]>();
    for (const sp of spots) {
      const k = `${Math.floor((sp.rect.x + sp.rect.width / 2) / tile)},${Math.floor((sp.rect.y + sp.rect.height / 2) / tile)}`;
      const list = tiles.get(k);
      if (list) list.push(sp);
      else tiles.set(k, [sp]);
    }
    const pad = Math.max(maxW, maxH) / 2 + reach + margin;
    const keys = [...tiles.keys()];
    for (let i = 0; i < keys.length; i += 16) {
      if (o.signal?.aborted) break;
      const batch = keys.slice(i, i + 16);
      const clips = batch.map((k) => {
        const [tx, ty] = k.split(",").map(Number);
        return { x: tx * tile - pad, y: ty * tile - pad, width: tile + 2 * pad, height: tile + 2 * pad };
      });
      const renders: GreyClip[] = await engine.call("render-clips", { page, scale: sf, clips });
      for (let b = 0; b < renders.length; b++) {
        const r = renders[b];
        const tileInk = binarize(r.grey, r.width, r.height, level);
        for (const sp of tiles.get(batch[b])!) {
          // The area around the spot, in this render's pixels.
          const half = Math.ceil((Math.max(maxW, maxH) / 2 + reach + margin) * sf);
          const cx = Math.round((sp.rect.x + sp.rect.width / 2) * sf - r.x);
          const cy = Math.round((sp.rect.y + sp.rect.height / 2) * sf - r.y);
          const C = crop(tileInk, cx - half, cy - half, 2 * half, 2 * half);
          // Lines that reach the edge of this small area carry on past it.
          const Co = own(C, longLines(C, Math.round(reachLine * sf), half));
          const Cd = nearMap(C, Co);
          let top: Match | null = null;
          // Every other shift of every variant, judged on a sample of the symbol's
          // ink; then every shift around the three best of those, judged fully.
          const best3: [number, number, number, number][] = [];
          const bounds: number[][] = [];
          for (let vi = 0; vi < variants.length; vi++) {
            if (!(sp.variants & (1 << vi))) continue;
            const t = variants[vi].f;
            // Centre the symbol on the spot, then try every shift within reach.
            const x0 = Math.max(t.g, Math.floor(half - t.b.w / 2 - reach * sf));
            const x1 = Math.min(C.w - t.b.w - t.g, Math.ceil(half - t.b.w / 2 + reach * sf));
            const y0 = Math.max(t.g, Math.floor(half - t.b.h / 2 - reach * sf));
            const y1 = Math.min(C.h - t.b.h - t.g, Math.ceil(half - t.b.h / 2 + reach * sf));
            bounds[vi] = [x0, x1, y0, y1];
            for (let y = y0; y <= y1; y += 2)
              for (let x = x0; x <= x1; x += 2) {
                const c = sampled(t, Cd, C.w, x, y);
                if (best3.length < 3 || c > best3[2][0]) {
                  best3.push([c, vi, x, y]);
                  best3.sort((p, q) => q[0] - p[0]);
                  if (best3.length > 3) best3.pop();
                }
              }
          }
          const tried = new Set<number>();
          for (const [c, vi, bx, by] of best3) {
            if (c < o.threshold - 0.15) continue;
            const t = variants[vi].f;
            const [x0, x1, y0, y1] = bounds[vi];
            for (let y = Math.max(y0, by - 1); y <= Math.min(y1, by + 1); y++)
              for (let x = Math.max(x0, bx - 1); x <= Math.min(x1, bx + 1); x++) {
                const key = (vi * C.h + y) * C.w + x;
                if (tried.has(key)) continue;
                tried.add(key);
                const s = scoreAt(t, Co, Cd, x, y, Math.max(o.threshold, top?.score ?? 0), scratch);
                if (s && s.score >= o.threshold && (!top || s.score > top.score)) top = { page, rect: { x: (r.x + cx - half + x) / sf, y: (r.y + cy - half + y) / sf, width: t.b.w / sf, height: t.b.h / sf }, score: s.score, detail: s };
              }
          }
          if (top) hits.push(top);
        }
      }
      await tick();
    }
    found.push(...best(hits));
    done++;
    o.progress?.(done, o.pages.length);
  }
  return found;
}
