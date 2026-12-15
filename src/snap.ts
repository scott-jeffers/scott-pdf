// Snapping while drawing and measuring, to the page's own line work and to
// existing markups: ends and corners, midpoints, intersections, centres of
// circles, perpendicular from the last point, and points along lines. Ortho
// keeps lines horizontal or vertical; Shift locks to 15° steps; Alt turns
// snapping off for a moment.

import type { Engine } from "./engine/client";
import type { Pt } from "./engine/protocol";

export type SnapKind = "point" | "mid" | "intersection" | "center" | "perpendicular" | "line" | "angle" | "none";

/** What snapping looks for; each can be switched off. */
export interface SnapSettings {
  ends: boolean;
  mids: boolean;
  intersections: boolean;
  centers: boolean;
  perpendicular: boolean;
  lines: boolean;
  ortho: boolean;
  /** Lines found in scanned drawings (which have no real lines to snap to). */
  scans: boolean;
  /** Draw the lines found in scans faintly while a snapping tool is in use. */
  showScans: boolean;
}
const DEFAULTS: SnapSettings = { ends: true, mids: true, intersections: true, centers: true, perpendicular: true, lines: true, ortho: false, scans: true, showScans: false };
const SETTINGS_KEY = "scottpdf.snapSettings";

/** What each snap is called, for the marker's label and the settings menu. */
export const SNAP_NAMES: Record<Exclude<SnapKind, "none">, string> = {
  point: "Endpoint",
  mid: "Midpoint",
  intersection: "Intersection",
  center: "Centre",
  perpendicular: "Perpendicular",
  line: "On line",
  angle: "Angle",
};

interface VectorLines {
  /** The content version (from the engine) that `content` was read at. */
  version: number;
  content: Index | null;
  marks: Index | null;
  stale: boolean;
  /** A read is under way. */
  asked: number;
  /** Bumped on every change, to spot one made while a read was under way. */
  edits: number;
}

interface Index {
  points: number[];
  mids: number[];
  centers: number[];
  midCells: Map<string, number[]>;
  centerCells: Map<string, number[]>;
  segments: number[];
  cells: Map<string, number[]>; // cell → point indices
  segCells: Map<string, number[]>; // cell → segment indices
  longSegs: number[]; // segments spanning many cells
}

const CELL = 24;
const KEY = "scottpdf.snap";

export class Snapper {
  enabled = localStorage.getItem(KEY) !== "off";
  settings: SnapSettings = (() => {
    try {
      return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") as Partial<SnapSettings>) };
    } catch {
      return { ...DEFAULTS };
    }
  })();

  setSetting(key: keyof SnapSettings, on: boolean): void {
    this.settings = { ...this.settings, [key]: on };
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      /* storage unavailable */
    }
  }
  /**
   * Each page's line work: its own drawing (kept across markup edits, which don't change it)
   * and its markups. `stale` once the page changed; the old lines still snap until the new ones come.
   */
  private pages = new Map<number, VectorLines>();
  /** Line work found in each page's scanned pictures (none on other pages). */
  private scans = new Map<number, Index | "loading">();
  /** Whether the latest snap() landed on line work found in a scan (for the marker's label). */
  lastFromScan = false;
  /** Called when a page's scanned lines are ready. */
  onScanReady: ((page: number) => void) | null = null;

  constructor(private engine: Engine) {}

  /** Lines found in a page's scans, once ready (x0,y0,x1,y1 quadruples). */
  scanSegments(page: number): number[] | null {
    const idx = this.scans.get(page);
    return idx && idx !== "loading" && idx.segments.length ? idx.segments : null;
  }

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
    // Scanned lines stay: the engine remembers them per page until the page's
    // drawing itself changes, so asking again after an edit is quick, and
    // keeping the old ones meanwhile means snapping and the overlay never drop out.
    for (const [p, v] of this.pages) {
      if (pages && !pages.includes(p)) continue;
      v.stale = true;
      v.asked = 0;
      v.edits++;
    }
    if (!pages) this.scanStale = new Set(this.scans.keys());
    else for (const p of pages) if (this.scans.has(p)) this.scanStale.add(p);
  }
  private scanStale = new Set<number>();

  /**
   * Start loading a page's line work so snapping is ready when drawing starts.
   * `scans` also looks for lines in the page's scanned pictures; that takes a
   * moment the first time, so it's asked for only on the page being worked on.
   */
  prepare(page: number, scans = true): void {
    let v = this.pages.get(page);
    if (!v) this.pages.set(page, (v = { version: 0, content: null, marks: null, stale: true, asked: 0, edits: 0 }));
    if (v.stale && !v.asked) {
      const entry = v;
      const edits = entry.edits;
      entry.asked = 1;
      // Only the markups are read again when the page's own drawing hasn't changed.
      this.engine
        .call("page-geometry", { page, have: entry.content ? entry.version : undefined })
        .then((g) => {
          if (this.pages.get(page) !== entry) return;
          if (g.content) {
            entry.content = index(g.content.points, g.content.segments, g.content.centers);
            entry.version = g.version;
          }
          entry.marks = index(g.marks.points, g.marks.segments, g.marks.centers);
          // Changed again while this was being read: read it once more next time.
          entry.stale = entry.edits !== edits;
          entry.asked = 0;
        })
        .catch(() => {
          entry.asked = 0;
        });
    }
    if (!scans || !this.settings.scans || !this.enabled) return;
    const had = this.scans.get(page);
    if (had && !this.scanStale.has(page)) return;
    this.scanStale.delete(page);
    if (!had) this.scans.set(page, "loading");
    this.engine
      .call("page-scan-lines", { page })
      .then((g) => {
        const before = this.scans.get(page);
        const had = before && before !== "loading" ? before.segments : [];
        if (before !== "loading" && sameNumbers(had, g.segments)) return;
        this.scans.set(page, index(g.points, g.segments, []));
        if (had.length || g.segments.length) this.onScanReady?.(page);
      })
      .catch(() => {
        if (this.scans.get(page) === "loading") this.scans.delete(page);
      });
  }

  /**
   * The point to use for a pointer position. `radius` is in page points.
   * `from` is the previous point (for angle snapping with Shift);
   * `extra` are other points to snap to (e.g. the shape's own first point).
   */
  snap(page: number, p: Pt, radius: number, opts: { from?: Pt; angle?: boolean; extra?: Pt[] } = {}): { pt: Pt; kind: SnapKind } {
    if (!this.enabled) return { pt: p, kind: "none" };
    const set = this.settings;
    let target = p;
    let kind: SnapKind = "none";
    if (opts.from && (opts.angle || set.ortho)) {
      const [fx, fy] = opts.from;
      const len = Math.hypot(p[0] - fx, p[1] - fy);
      // Shift: 15° steps. Ortho: horizontal or vertical.
      const step = opts.angle ? Math.PI / 12 : Math.PI / 2;
      const ang = Math.round(Math.atan2(p[1] - fy, p[0] - fx) / step) * step;
      target = [fx + Math.cos(ang) * len, fy + Math.sin(ang) * len];
      kind = "angle";
    }
    this.lastFromScan = false;
    const lines = this.pages.get(page);
    const vector = [lines?.content, lines?.marks].filter((x): x is Index => !!x);
    const sidx = set.scans ? this.scans.get(page) : undefined;
    const scan = sidx && sidx !== "loading" && sidx.segments.length ? sidx : null;
    const all = scan ? [...vector, scan] : vector;
    let best: Pt | null = null;
    let bestKind: SnapKind = "none";
    let bestScan = false;
    let bestD = radius;
    let fromScan = false;
    const consider = (q: Pt, k: SnapKind, bias = 0) => {
      // The drawing's real lines win a close call against lines read from a scan.
      const d = Math.hypot(q[0] - target[0], q[1] - target[1]) - bias + (fromScan ? radius * 0.05 : 0);
      if (d < bestD) {
        bestD = d;
        best = q;
        bestKind = k;
        bestScan = fromScan;
      }
    };
    for (const q of opts.extra ?? []) consider(q, "point", radius * 0.15);
    for (const ready of all) {
      fromScan = ready === scan;
      // Ends and corners win a close call against other kinds.
      if (set.ends) for (const i of near(ready.cells, target, radius)) consider([ready.points[i], ready.points[i + 1]], "point", radius * 0.15);
      if (set.centers) for (const i of near(ready.centerCells, target, radius)) consider([ready.centers[i], ready.centers[i + 1]], "center");
      if (set.mids) for (const i of near(ready.midCells, target, radius)) consider([ready.mids[i], ready.mids[i + 1]], "mid");
    }
    if (set.intersections)
      // The drawing and its markups together (a markup crossing a wall counts); a scan's lines apart.
      for (const group of scan ? [vector, [scan]] : [vector]) {
        fromScan = group[0] === scan;
        const segs: number[] = [];
        for (const ready of group) for (const i of nearbySegments(ready, target, radius, 160)) segs.push(ready.segments[i], ready.segments[i + 1], ready.segments[i + 2], ready.segments[i + 3]);
        const n = Math.min(segs.length, 160 * 4);
        for (let a = 0; a < n; a += 4)
          for (let b = a + 4; b < n; b += 4) {
            const q = intersect(segs, a, b);
            if (q) consider(q, "intersection", radius * 0.1);
          }
      }
    if (best) {
      this.lastFromScan = bestScan;
      return { pt: best, kind: bestKind };
    }
    if (opts.from && set.perpendicular) {
      // The foot of the perpendicular from the last point, if the pointer is near it.
      let perp: Pt | null = null;
      let perpD = radius;
      let perpScan = false;
      for (const ready of all)
        for (const s of nearbySegments(ready, target, radius, 400)) {
          const q = footOnSegment(ready.segments, s, opts.from);
          if (!q) continue;
          const d = Math.hypot(q[0] - target[0], q[1] - target[1]);
          if (d < perpD) {
            perpD = d;
            perp = q;
            perpScan = ready === scan;
          }
        }
      if (perp) {
        this.lastFromScan = perpScan;
        return { pt: perp, kind: "perpendicular" };
      }
    }
    if (kind === "angle") return { pt: target, kind };
    // Otherwise: the nearest point along a line, if close.
    if (set.lines) {
      let lineBest: Pt | null = null;
      let lineD = radius * 0.8;
      let lineScan = false;
      for (const ready of all)
        for (const s of nearbySegments(ready, target, radius, 2000)) {
          const q = closestOnSegment(ready.segments, s, target);
          const d = Math.hypot(q[0] - target[0], q[1] - target[1]);
          if (d < lineD) {
            lineD = d;
            lineBest = q;
            lineScan = ready === scan;
          }
        }
      if (lineBest) {
        this.lastFromScan = lineScan;
        return { pt: lineBest, kind: "line" };
      }
    }
    return { pt: target, kind };
  }
}

function sameNumbers(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function nearbySegments(idx: Index, p: Pt, radius: number, limit: number): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const s of [...near(idx.segCells, p, radius), ...idx.longSegs]) {
    if (seen.has(s)) continue;
    seen.add(s);
    // Only segments that actually pass near the pointer.
    const q = closestOnSegment(idx.segments, s, p);
    if (Math.hypot(q[0] - p[0], q[1] - p[1]) > radius * 1.5) continue;
    out.push(s);
    if (out.length >= limit) break;
  }
  return out;
}

/** Where two segments cross, if they do (not merely touch end to end). */
function intersect(seg: number[], a: number, b: number): Pt | null {
  const [x1, y1, x2, y2] = [seg[a], seg[a + 1], seg[a + 2], seg[a + 3]];
  const [x3, y3, x4, y4] = [seg[b], seg[b + 1], seg[b + 2], seg[b + 3]];
  const den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(den) < 1e-9) return null;
  const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den;
  const u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / den;
  if (t < -1e-6 || t > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) return null;
  return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
}

/** The foot of the perpendicular from `p` onto a segment, if it lands on it. */
function footOnSegment(seg: number[], s: number, p: Pt): Pt | null {
  const [x0, y0, x1, y1] = [seg[s], seg[s + 1], seg[s + 2], seg[s + 3]];
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy;
  if (!len2) return null;
  const t = ((p[0] - x0) * dx + (p[1] - y0) * dy) / len2;
  if (t <= 0.001 || t >= 0.999) return null;
  return [x0 + t * dx, y0 + t * dy];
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

function pointCells(points: number[]): Map<string, number[]> {
  const cells = new Map<string, number[]>();
  for (let i = 0; i < points.length; i += 2) {
    const k = cellKey(Math.floor(points[i] / CELL), Math.floor(points[i + 1] / CELL));
    const list = cells.get(k);
    if (list) list.push(i);
    else cells.set(k, [i]);
  }
  return cells;
}

function index(points: number[], segments: number[], centers: number[]): Index {
  const cells = pointCells(points);
  // Midpoints of lines long enough for a middle to mean something.
  const mids: number[] = [];
  for (let s = 0; s < segments.length && mids.length < 400_000; s += 4) {
    if (Math.hypot(segments[s + 2] - segments[s], segments[s + 3] - segments[s + 1]) < 6) continue;
    mids.push((segments[s] + segments[s + 2]) / 2, (segments[s + 1] + segments[s + 3]) / 2);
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
  return { points, mids, centers, midCells: pointCells(mids), centerCells: pointCells(centers), segments, cells, segCells, longSegs };
}

function closestOnSegment(seg: number[], s: number, p: Pt): Pt {
  const [x0, y0, x1, y1] = [seg[s], seg[s + 1], seg[s + 2], seg[s + 3]];
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - x0) * dx + (p[1] - y0) * dy) / len2)) : 0;
  return [x0 + t * dx, y0 + t * dy];
}

/** A small marker showing what was snapped to, as SVG, labelled with the kind. */
export function snapMarker(pt: Pt, kind: SnapKind, size: number, fromScan = false): string {
  if (kind === "none") return "";
  const [x, y] = pt;
  const s = size;
  const attrs = `fill="none" stroke="#e11d48" stroke-width="${s / 5}"`;
  let shape: string;
  switch (kind) {
    case "point":
      shape = `<rect x="${x - s}" y="${y - s}" width="${s * 2}" height="${s * 2}" ${attrs}/>`;
      break;
    case "mid":
      shape = `<path d="M${x} ${y - s * 1.2}L${x + s * 1.2} ${y + s}L${x - s * 1.2} ${y + s}Z" ${attrs}/>`;
      break;
    case "intersection":
      shape = `<path d="M${x - s} ${y - s}L${x + s} ${y + s}M${x + s} ${y - s}L${x - s} ${y + s}" ${attrs}/><rect x="${x - s}" y="${y - s}" width="${s * 2}" height="${s * 2}" ${attrs}/>`;
      break;
    case "center":
      shape = `<circle cx="${x}" cy="${y}" r="${s}" ${attrs}/><path d="M${x - s * 1.6} ${y}H${x + s * 1.6}M${x} ${y - s * 1.6}V${y + s * 1.6}" ${attrs}/>`;
      break;
    case "perpendicular":
      shape = `<path d="M${x - s} ${y + s}H${x + s}M${x - s} ${y + s}V${y - s}M${x - s} ${y}H${x}V${y + s}" ${attrs}/>`;
      break;
    case "line":
      shape = `<path d="M${x - s} ${y - s}L${x + s} ${y + s}M${x + s} ${y - s}L${x - s} ${y + s}" ${attrs}/>`;
      break;
    default:
      shape = `<circle cx="${x}" cy="${y}" r="${s}" ${attrs}/>`;
  }
  // Lines read from a scan are only as true as the scan: say so.
  const label = SNAP_NAMES[kind] + (fromScan ? " (scan)" : "");
  const fs = s * 2.6;
  return `${shape}<text x="${x + s * 2}" y="${y - s * 1.6}" font-size="${fs}" font-family="system-ui, sans-serif" fill="#e11d48" stroke="white" stroke-width="${fs / 5}" paint-order="stroke">${label}</text>`;
}
