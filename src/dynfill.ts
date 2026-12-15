// Dynamic Fill: click inside a room on a drawing and get its outline as an area.
// The page is rendered, dark line work becomes walls, the space around the click
// is flood-filled, and the edge of the fill is traced and simplified.

import type { Engine } from "./engine/client";
import type { Pt } from "./engine/protocol";

export type FillResult = { ok: true; points: Pt[] } | { ok: false; reason: "wall" | "open" | "small" | "apart" };

/** Rendered pages turned into wall masks, kept until the document changes. */
export type WallMask = { walls: Uint8Array; w: number; h: number; scale: number };
const cache = new Map<number, Promise<WallMask>>();

export function invalidateFill(): void {
  cache.clear();
}

/** The page as walls and open space, rendered with its markups (so lines drawn across doorways close them). */
export async function wallsFor(engine: Engine, page: number, size: { width: number; height: number }): Promise<WallMask> {
  let hit = cache.get(page);
  if (!hit) {
    hit = (async () => {
      // Sharp enough for thin lines, small enough to fill quickly: ~3000 px on the long side.
      const scale = Math.max(1.5, Math.min(4, 3000 / Math.max(size.width, size.height)));
      const r = await engine.call("render", { page, scale });
      return { walls: wallMask(new Uint8ClampedArray(r.pixels), r.width, r.height), w: r.width, h: r.height, scale };
    })();
    cache.set(page, hit);
    hit.catch(() => cache.delete(page));
  }
  return hit;
}

/** Dark pixels are walls; thickened by one pixel so hairline gaps close. */
export function wallMask(rgba: Uint8ClampedArray, w: number, h: number, threshold = 170): Uint8Array {
  const dark = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < dark.length; i++, p += 4) {
    const lum = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
    if (lum < threshold) dark[i] = 1;
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (dark[i] || (x > 0 && dark[i - 1]) || (x < w - 1 && dark[i + 1]) || (y > 0 && dark[i - w]) || (y < h - 1 && dark[i + w])) out[i] = 1;
    }
  }
  return out;
}

export type FillOptions = {
  /** Most of the page the fill may cover before it counts as leaking out. */
  maxShare?: number;
  /**
   * Lines thinner than this (in pixels) that have the space on both sides of
   * them, like a leader, a dimension line or a dashed line running into a room,
   * are filled over instead of traced around. 0 keeps every line.
   */
  bridge?: number;
  /** How far (in pixels) the outline may stray from the traced edge to save points. */
  tolerance?: number;
};

/**
 * Fill from (sx, sy) and trace the outline of what was filled, in pixels.
 * Fails if the click is on a wall, the fill escapes to the page edge (the room
 * isn't closed), or it's tiny.
 */
export function traceRegion(walls: Uint8Array, w: number, h: number, sx: number, sy: number, maxShare = 0.6): FillResult {
  return fillRegion(walls, w, h, [[sx, sy]], { maxShare });
}

/**
 * Fill from one or more points (a click, then Shift-clicks into the spaces next
 * to it) and trace the outline of the whole, in pixels. Thin lines inside the
 * fill, and those dividing the spaces that were clicked, are filled over.
 */
export function fillRegion(walls: Uint8Array, w: number, h: number, seeds: Pt[], opts: FillOptions = {}): FillResult {
  const { maxShare = 0.6, bridge = 0, tolerance = 1.2 } = opts;
  const fill = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const limit = w * h * maxShare;
  let count = 0;
  for (const [fx, fy] of seeds) {
    const sx = Math.round(fx);
    const sy = Math.round(fy);
    if (sx < 0 || sy < 0 || sx >= w || sy >= h || walls[sy * w + sx]) return { ok: false, reason: "wall" };
    if (fill[sy * w + sx]) continue; // already in an earlier space
    let top = 0;
    stack[top++] = sy * w + sx;
    fill[sy * w + sx] = 1;
    while (top) {
      const i = stack[--top];
      count++;
      const x = i % w;
      const y = (i - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || count > limit) return { ok: false, reason: "open" };
      for (const n of [i - 1, i + 1, i - w, i + w]) {
        if (!fill[n] && !walls[n]) {
          fill[n] = 1;
          stack[top++] = n;
        }
      }
    }
  }
  if (count < 30) return { ok: false, reason: "small" };
  let region: Uint8Array = fill;
  if (bridge > 0) region = close(fill, w, h, Math.ceil(bridge / 2));
  if (seeds.length > 1 && !connected(region, w, h, seeds, stack)) return { ok: false, reason: "apart" };
  const outline = simplify(traceOutline(region, w, h), tolerance);
  return outline.length >= 3 ? { ok: true, points: outline } : { ok: false, reason: "small" };
}

/**
 * Morphological closing (grow by r, then shrink by r) with a square: fills
 * in every gap in the region narrower than 2r + 1 pixels, so a thin line with
 * the space on both sides disappears, while edges against walls, and the
 * corners of rooms, stay where they were.
 */
export function close(fill: Uint8Array, w: number, h: number, r: number): Uint8Array {
  // Work only on the filled area's bounding box, plus room to grow.
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (!fill[row + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return fill;
  x0 = Math.max(0, x0 - r);
  y0 = Math.max(0, y0 - r);
  x1 = Math.min(w - 1, x1 + r);
  y1 = Math.min(h - 1, y1 + r);
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  let a: Uint8Array = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y++) a.set(fill.subarray((y0 + y) * w + x0, (y0 + y) * w + x0 + bw), y * bw);
  // Grow: any set pixel within r. Shrink: all pixels within r set (outside the box counts as unset).
  a = pass(pass(a, bw, bh, r, true, false), bw, bh, r, true, true);
  a = pass(pass(a, bw, bh, r, false, false), bw, bh, r, false, true);
  const out = fill.slice();
  for (let y = 0; y < bh; y++) {
    const row = (y0 + y) * w + x0;
    for (let x = 0; x < bw; x++) if (a[y * bw + x]) out[row + x] = 1;
  }
  return out;
}

/** One direction of a square grow (any) or shrink (all) of radius r, with a running count. */
function pass(src: Uint8Array, w: number, h: number, r: number, grow: boolean, vertical: boolean): Uint8Array {
  const out = new Uint8Array(w * h);
  const lines = vertical ? w : h;
  const len = vertical ? h : w;
  const step = vertical ? w : 1;
  const full = 2 * r + 1;
  for (let l = 0; l < lines; l++) {
    const base = vertical ? l : l * w;
    let n = 0;
    for (let k = 0; k < Math.min(r, len); k++) n += src[base + k * step];
    for (let k = 0; k < len; k++) {
      if (k + r < len) n += src[base + (k + r) * step];
      if (k - r - 1 >= 0) n -= src[base + (k - r - 1) * step];
      out[base + k * step] = grow ? (n > 0 ? 1 : 0) : n === full ? 1 : 0;
    }
  }
  return out;
}

/** Whether every seed lies in one connected piece of the region. */
function connected(region: Uint8Array, w: number, h: number, seeds: Pt[], stack: Int32Array): boolean {
  const seen = new Uint8Array(w * h);
  const s0 = Math.round(seeds[0][1]) * w + Math.round(seeds[0][0]);
  let top = 0;
  stack[top++] = s0;
  seen[s0] = 1;
  while (top) {
    const i = stack[--top];
    const x = i % w;
    for (const n of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (n >= 0 && n < region.length && region[n] && !seen[n]) {
        seen[n] = 1;
        stack[top++] = n;
      }
    }
  }
  return seeds.every(([x, y]) => seen[Math.round(y) * w + Math.round(x)] === 1);
}

// Neighbours clockwise (y down), starting east.
const DX = [1, 1, 0, -1, -1, -1, 0, 1];
const DY = [0, 1, 1, 1, 0, -1, -1, -1];

/** Moore-neighbour tracing of the outer edge of a filled region. */
function traceOutline(fill: Uint8Array, w: number, h: number): Pt[] {
  let start = -1;
  for (let i = 0; i < fill.length; i++) if (fill[i]) {
    start = i;
    break;
  }
  if (start < 0) return [];
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && fill[y * w + x] === 1;
  const sx = start % w;
  const sy = (start - sx) / w;
  const pts: Pt[] = [[sx, sy]];
  let cx = sx;
  let cy = sy;
  let back = 4; // we came from the west (scanning left to right)
  const maxSteps = 4 * (w + h) * 8;
  let firstMove = -1;
  for (let step = 0; step < maxSteps; step++) {
    let moved = false;
    for (let k = 1; k <= 8; k++) {
      const d = (back + k) % 8;
      const nx = cx + DX[d];
      const ny = cy + DY[d];
      if (!at(nx, ny)) continue;
      // The last empty cell checked becomes the new backtrack point.
      const pd = (back + k - 1) % 8;
      const px = cx + DX[pd];
      const py = cy + DY[pd];
      if (cx === sx && cy === sy) {
        if (firstMove === -1) firstMove = d;
        else if (d === firstMove) return pts; // back at the start, heading the same way: done
      }
      cx = nx;
      cy = ny;
      back = dirIndex(px - cx, py - cy);
      if (!(cx === sx && cy === sy)) pts.push([cx, cy]);
      moved = true;
      break;
    }
    if (!moved) return pts; // a single pixel
  }
  return pts;
}

function dirIndex(dx: number, dy: number): number {
  for (let d = 0; d < 8; d++) if (DX[d] === dx && DY[d] === dy) return d;
  return 4;
}

/** Douglas–Peucker on a closed outline. */
export function simplify(pts: Pt[], tol: number): Pt[] {
  if (pts.length < 4) return pts;
  // Split the ring at the point farthest from the first, simplify both halves.
  let far = 0;
  let best = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
    if (d > best) {
      best = d;
      far = i;
    }
  }
  const a = dp(pts.slice(0, far + 1), tol);
  const b = dp([...pts.slice(far), pts[0]], tol);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}

function dp(pts: Pt[], tol: number): Pt[] {
  if (pts.length < 3) return pts;
  const [x1, y1] = pts[0];
  const [x2, y2] = pts[pts.length - 1];
  const len = Math.hypot(x2 - x1, y2 - y1) || 1;
  let idx = 0;
  let max = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.abs((y2 - y1) * pts[i][0] - (x2 - x1) * pts[i][1] + x2 * y1 - y2 * x1) / len;
    if (d > max) {
      max = d;
      idx = i;
    }
  }
  if (max <= tol) return [pts[0], pts[pts.length - 1]];
  const left = dp(pts.slice(0, idx + 1), tol);
  return [...left.slice(0, -1), ...dp(pts.slice(idx), tol)];
}

/**
 * Lines up to this thick (in points, as drawn) are filled over when the space
 * is on both sides of them: leaders, dimension and hidden lines, hatching that
 * touches the edge. About 1/24" on paper: thinner than walls drawn double.
 */
export const BRIDGE_PT = 3;
/** How far (in points) the outline may cut across the traced edge, about 1/100". */
export const TOLERANCE_PT = 0.6;

/**
 * The outline of the room around a point on a page (from wallsFor), in page
 * coordinates. With more than one point, the spaces around each are joined
 * into one outline, and thin lines between them are ignored.
 */
export function dynamicFill(mask: WallMask, seeds: Pt[]): FillResult {
  const { walls, w, h, scale } = mask;
  const r = fillRegion(walls, w, h, seeds.map(([x, y]) => [x * scale, y * scale] as Pt), {
    bridge: BRIDGE_PT * scale,
    tolerance: Math.max(1.2, TOLERANCE_PT * scale),
  });
  if (!r.ok) return r;
  // Pixel centres sit half a pixel inside the fill; the walls were thickened by one.
  return { ok: true, points: r.points.map(([x, y]) => [(x + 0.5) / scale, (y + 0.5) / scale] as Pt) };
}
