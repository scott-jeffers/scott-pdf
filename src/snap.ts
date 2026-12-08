// Snapping while drawing and measuring: to corners and ends of the page's
// line work, to points along its lines, to existing markup points, and (with
// Shift) to 15° angle steps from the previous point.

import type { Engine } from "./engine/client";
import type { Pt } from "./engine/protocol";

export type SnapKind = "point" | "line" | "angle" | "none";

interface Index {
  points: number[];
  segments: number[];
  cells: Map<string, number[]>; // cell → point indices
  segCells: Map<string, number[]>; // cell → segment indices
  longSegs: number[]; // segments spanning many cells
}

const CELL = 24;
const KEY = "scottpdf.snap";

export class Snapper {
  enabled = localStorage.getItem(KEY) !== "off";
  private pages = new Map<number, Index | "loading">();

  constructor(private engine: Engine) {}

  setEnabled(on: boolean): void {
    this.enabled = on;
    try {
      localStorage.setItem(KEY, on ? "on" : "off");
    } catch {
      /* storage unavailable */
    }
  }

  /** Forget a page's line work (after it changes), or all pages. */
  invalidate(pages?: number[]): void {
    if (!pages) this.pages.clear();
    else for (const p of pages) this.pages.delete(p);
  }

  /** Start loading a page's line work so snapping is ready when drawing starts. */
  prepare(page: number): void {
    if (this.pages.has(page)) return;
    this.pages.set(page, "loading");
    this.engine
      .call("page-geometry", { page })
      .then((g) => this.pages.set(page, index(g.points, g.segments)))
      .catch(() => this.pages.delete(page));
  }

  /**
   * The point to use for a pointer position. `radius` is in page points.
   * `from` is the previous point (for angle snapping with Shift);
   * `extra` are other points to snap to (e.g. the shape's own first point).
   */
  snap(page: number, p: Pt, radius: number, opts: { from?: Pt; angle?: boolean; extra?: Pt[] } = {}): { pt: Pt; kind: SnapKind } {
    if (!this.enabled) return { pt: p, kind: "none" };
    let target = p;
    let kind: SnapKind = "none";
    if (opts.angle && opts.from) {
      const [fx, fy] = opts.from;
      const len = Math.hypot(p[0] - fx, p[1] - fy);
      const step = Math.PI / 12;
      const ang = Math.round(Math.atan2(p[1] - fy, p[0] - fx) / step) * step;
      target = [fx + Math.cos(ang) * len, fy + Math.sin(ang) * len];
      kind = "angle";
    }
    const idx = this.pages.get(page);
    let best: Pt | null = null;
    let bestD = radius;
    for (const q of opts.extra ?? []) {
      const d = Math.hypot(q[0] - target[0], q[1] - target[1]);
      if (d < bestD) {
        bestD = d;
        best = q;
      }
    }
    if (idx && idx !== "loading") {
      for (const i of near(idx.cells, target, radius)) {
        const d = Math.hypot(idx.points[i] - target[0], idx.points[i + 1] - target[1]);
        if (d < bestD) {
          bestD = d;
          best = [idx.points[i], idx.points[i + 1]];
        }
      }
    }
    if (best) return { pt: best, kind: "point" };
    if (kind === "angle") return { pt: target, kind };
    // Otherwise: the nearest point along a line, if close.
    if (idx && idx !== "loading") {
      let lineBest: Pt | null = null;
      let lineD = radius * 0.8;
      const seen = new Set<number>();
      for (const s of [...near(idx.segCells, target, radius), ...idx.longSegs]) {
        if (seen.has(s)) continue;
        seen.add(s);
        const q = closestOnSegment(idx.segments, s, target);
        const d = Math.hypot(q[0] - target[0], q[1] - target[1]);
        if (d < lineD) {
          lineD = d;
          lineBest = q;
        }
      }
      if (lineBest) return { pt: lineBest, kind: "line" };
    }
    return { pt: target, kind };
  }
}

function cellKey(cx: number, cy: number): string {
  return `${cx},${cy}`;
}

function* near(cells: Map<string, number[]>, p: Pt, radius: number): Generator<number> {
  const r = Math.ceil(radius / CELL);
  const cx = Math.floor(p[0] / CELL);
  const cy = Math.floor(p[1] / CELL);
  for (let x = cx - r; x <= cx + r; x++) for (let y = cy - r; y <= cy + r; y++) yield* cells.get(cellKey(x, y)) ?? [];
}

function index(points: number[], segments: number[]): Index {
  const cells = new Map<string, number[]>();
  for (let i = 0; i < points.length; i += 2) {
    const k = cellKey(Math.floor(points[i] / CELL), Math.floor(points[i + 1] / CELL));
    const list = cells.get(k);
    if (list) list.push(i);
    else cells.set(k, [i]);
  }
  const segCells = new Map<string, number[]>();
  const longSegs: number[] = [];
  for (let s = 0; s < segments.length; s += 4) {
    const x0 = Math.floor(Math.min(segments[s], segments[s + 2]) / CELL);
    const x1 = Math.floor(Math.max(segments[s], segments[s + 2]) / CELL);
    const y0 = Math.floor(Math.min(segments[s + 1], segments[s + 3]) / CELL);
    const y1 = Math.floor(Math.max(segments[s + 1], segments[s + 3]) / CELL);
    // Long diagonal lines would fill many cells; check those directly.
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64 && x1 !== x0 && y1 !== y0) {
      if (longSegs.length < 4000) longSegs.push(s);
      continue;
    }
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) {
        const k = cellKey(x, y);
        const list = segCells.get(k);
        if (list) list.push(s);
        else segCells.set(k, [s]);
      }
  }
  return { points, segments, cells, segCells, longSegs };
}

function closestOnSegment(seg: number[], s: number, p: Pt): Pt {
  const [x0, y0, x1, y1] = [seg[s], seg[s + 1], seg[s + 2], seg[s + 3]];
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - x0) * dx + (p[1] - y0) * dy) / len2)) : 0;
  return [x0 + t * dx, y0 + t * dy];
}

/** A small marker showing what was snapped to, as SVG. */
export function snapMarker(pt: Pt, kind: SnapKind, size: number): string {
  if (kind === "none") return "";
  const [x, y] = pt;
  const s = size;
  const attrs = `fill="none" stroke="#e11d48" stroke-width="${s / 5}"`;
  if (kind === "point") return `<rect x="${x - s}" y="${y - s}" width="${s * 2}" height="${s * 2}" ${attrs}/>`;
  if (kind === "line") return `<path d="M${x - s} ${y - s}L${x + s} ${y + s}M${x + s} ${y - s}L${x - s} ${y + s}" ${attrs}/>`;
  return `<circle cx="${x}" cy="${y}" r="${s}" ${attrs}/>`;
}
