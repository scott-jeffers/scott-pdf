// Dynamic Fill: click inside a room on a drawing and get its outline as an area.
// The page is rendered, dark line work becomes walls, the space around the click
// is flood-filled, and the edge of the fill is traced and simplified.

import type { Engine } from "./engine/client";
import type { Pt } from "./engine/protocol";

export type FillResult = { ok: true; points: Pt[] } | { ok: false; reason: "wall" | "open" | "small" };

/** Rendered pages turned into wall masks, kept until the document changes. */
const cache = new Map<number, Promise<{ walls: Uint8Array; w: number; h: number; scale: number }>>();

export function invalidateFill(): void {
  cache.clear();
}

async function wallsFor(engine: Engine, page: number, size: { width: number; height: number }) {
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

/**
 * Fill from (sx, sy) and trace the outline of what was filled, in pixels.
 * Fails if the click is on a wall, the fill escapes to the page edge (the room
 * isn't closed), or it's tiny.
 */
export function traceRegion(walls: Uint8Array, w: number, h: number, sx: number, sy: number, maxShare = 0.6): FillResult {
  sx = Math.round(sx);
  sy = Math.round(sy);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h || walls[sy * w + sx]) return { ok: false, reason: "wall" };
  const fill = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let top = 0;
  stack[top++] = sy * w + sx;
  fill[sy * w + sx] = 1;
  let count = 0;
  const limit = w * h * maxShare;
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
  if (count < 30) return { ok: false, reason: "small" };
  const outline = simplify(traceOutline(fill, w, h), 1.2);
  return outline.length >= 3 ? { ok: true, points: outline } : { ok: false, reason: "small" };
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

/** The outline of the room around a point on a page, in page coordinates. */
export async function dynamicFill(engine: Engine, page: number, size: { width: number; height: number }, at: Pt): Promise<FillResult> {
  const { walls, w, h, scale } = await wallsFor(engine, page, size);
  const r = traceRegion(walls, w, h, at[0] * scale, at[1] * scale);
  if (!r.ok) return r;
  // Pixel centres sit half a pixel inside the fill; the walls were thickened by one.
  return { ok: true, points: r.points.map(([x, y]) => [(x + 0.5) / scale, (y + 0.5) / scale] as Pt) };
}
