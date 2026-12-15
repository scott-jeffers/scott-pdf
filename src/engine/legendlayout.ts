// How a legend is laid out: shared by the engine (which draws it into the PDF) and the
// page (the placement preview and the Edit legend dialog), so all three match.
// Coordinates are in points from the legend's top-left corner, y down.

import { DEFAULT_FORMAT, UNIT_FEET, formatArea, formatLength, readable, type LabelFormat } from "./measurefmt";

/** One kind of markup on the page: what a legend row is made from. */
export interface LegendRow {
  /** Stable id for the row (name, unit and colour), so names and order stick to it. */
  key: string;
  /** The name it gets unless renamed (its subject, or the kind of markup). */
  label: string;
  /** Sample to draw: the PDF annotation type, or Count. */
  type: string;
  color: number[];
  fill: number[] | null;
  n: number;
  /** Sum of the measurements (in `unit`), 0 for plain markups. */
  total: number;
  /** The measurements' unit ("sq ft", "ft", "items"…), "" for plain markups. */
  unit: string;
  /** Kind of measurement (area, distance…), if it is one. */
  kind?: string;
  /** How the first of these measurements writes its numbers (null: older measurement). */
  format?: LabelFormat | null;
  /** Measurements of one type (takeoff item), whatever their colours. */
  typed?: boolean;
}

export type LegendColumns = "both" | "count" | "total" | "none";

/** What a legend shows and how; kept with the legend in the PDF. */
export interface LegendOptions {
  /** Count, total, both or neither: every row's unless it chooses its own. */
  columns: LegendColumns;
  /** A row of column headings under the title. */
  headings: boolean;
  /** Text size in points: everything else scales with it. */
  size: number;
  /** How totals are written; missing: as each measurement's own label writes it. */
  format?: Partial<LabelFormat>;
  /** Per row (by key): a new name, hidden, or its own columns. */
  rows: Record<string, { label?: string; hidden?: boolean; columns?: LegendColumns }>;
  /** Row keys in the order chosen; rows not listed follow, A to Z. */
  order: string[];
}

export const DEFAULT_LEGEND: LegendOptions = { columns: "both", headings: true, size: 8, rows: {}, order: [] };

export function readLegendOptions(json: string | null | undefined): LegendOptions {
  if (!json) return { ...DEFAULT_LEGEND };
  try {
    const o = JSON.parse(json) as Partial<LegendOptions>;
    return { ...DEFAULT_LEGEND, ...o, rows: o.rows ?? {}, order: o.order ?? [] };
  } catch {
    return { ...DEFAULT_LEGEND };
  }
}

export interface ShownRow extends LegendRow {
  name: string;
  hidden: boolean;
  /** What this row shows: its own choice, else the legend's. */
  columns: LegendColumns;
}

/** Every row in the legend's order, with its name and whether it's hidden. */
export function orderRows(rows: LegendRow[], opts: LegendOptions): ShownRow[] {
  const at = new Map(opts.order.map((k, i) => [k, i]));
  const sorted = [...rows].sort((a, b) => {
    const ia = at.get(a.key) ?? Infinity;
    const ib = at.get(b.key) ?? Infinity;
    return ia !== ib ? ia - ib : defaultOrder(a, b);
  });
  return sorted.map((r) => {
    const o = opts.rows[r.key];
    return { ...r, name: o?.label?.trim() || r.label, hidden: !!o?.hidden, columns: o?.columns ?? opts.columns };
  });
}

/**
 * Rows not put in order by hand: measurements first, kept together by kind (and unit),
 * each kind's types A to Z, then its untyped measurements, then its total; then other
 * markups A to Z.
 */
function defaultOrder(a: LegendRow, b: LegendRow): number {
  const ga = a.kind ? `0|${a.kind}|${a.unit}` : "1";
  const gb = b.kind ? `0|${b.kind}|${b.unit}` : "1";
  if (ga !== gb) return ga < gb ? -1 : 1;
  const rank = (r: LegendRow) => (r.type === "Total" ? 2 : r.typed || !r.kind ? 0 : 1);
  return rank(a) - rank(b) || a.label.localeCompare(b.label);
}

const AREA_RE = /^sq (\w+)$/;

/** A row's total as its label (or the legend's format) writes it; "" when it has none. */
export function totalText(row: LegendRow, opts: LegendOptions): string {
  if (!row.unit || row.unit === "items" || row.kind === "count" || row.kind === "angle") return "";
  const own = row.format ?? null;
  const fmt: LabelFormat | null = opts.format ? { ...DEFAULT_FORMAT, ...(own ?? {}), ...opts.format } : own;
  const area = row.unit.match(AREA_RE);
  if (area && area[1] in UNIT_FEET) return formatArea(row.total, { unitsPerPoint: 1, unit: area[1], label: "" }, fmt);
  if (row.unit in UNIT_FEET) return formatLength(row.total, { unitsPerPoint: 1, unit: row.unit, label: "" }, fmt);
  return `${readable(row.total, fmt?.decimals ?? 2)} ${row.unit}`;
}

// ---- Text widths ---------------------------------------------------------------------

// Helvetica advance widths (1/1000 em) for ASCII 32–126 (checked against MuPDF's font in the unit tests).
const ASCII_W = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667,
  556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500,
  500, 500, 334, 260, 334, 584,
];
const OTHER_W: Record<string, number> = { "°": 400, "²": 333, "³": 333, "·": 278, "×": 584, "½": 834, "¼": 834, "¾": 834, "Ø": 778, "ø": 611, "–": 556, "—": 1000, "‘": 222, "’": 222, "“": 333, "”": 333, "•": 350, " ": 278, "é": 556, "è": 556, "ü": 556, "ö": 556, "ä": 556, "…": 1000 };

/** Width of Helvetica text, in points. */
export function textWidth(t: string, size: number): number {
  let w = 0;
  for (const c of t) {
    const code = c.charCodeAt(0);
    w += code >= 32 && code <= 126 ? ASCII_W[code - 32] : OTHER_W[c] ?? 556;
  }
  return (w * size) / 1000;
}

// ---- Layout ----------------------------------------------------------------------------

export type LegendPrim =
  | { t: "rect"; x: number; y: number; w: number; h: number; stroke: number[] | null; fill: number[] | null; lw: number }
  | { t: "line"; x1: number; y1: number; x2: number; y2: number; stroke: number[]; lw: number }
  | { t: "circle"; cx: number; cy: number; r: number; stroke: number[]; fill: number[] | null; lw: number }
  /** Text from its baseline's left end. */
  | { t: "text"; x: number; y: number; size: number; color: number[]; text: string };

export interface LegendLayout {
  width: number;
  height: number;
  prims: LegendPrim[];
}

const MAX_NAME = 60;
const clip = (s: string) => (s.length > MAX_NAME ? s.slice(0, MAX_NAME - 1) + "…" : s);

/** Lay a legend out: title, optional headings, then one row per shown kind of markup. */
export function layoutLegend(title: string, rows: LegendRow[], opts: LegendOptions): LegendLayout {
  const s = Math.max(2, opts.size || 8);
  const pad = s;
  const titleSize = s * 1.15;
  const rowH = s * 1.9;
  const gap = s * 1.5;
  const sampleW = s * 2;
  const nameX = pad + s * 3;
  const grey = [0.35, 0.35, 0.35];
  const shown = orderRows(rows, opts).filter((r) => !r.hidden);
  const totals = shown.map((r) => totalText(r, opts));
  // In "total" only, a row with nothing to add up shows its count instead.
  // Each row shows its own columns. A row showing only a total, with nothing to add up,
  // shows its count there instead.
  const counts = shown.map((r) => (r.columns === "both" || r.columns === "count" ? String(r.n) : ""));
  const qty = shown.map((r, i) => (r.columns === "total" ? totals[i] || String(r.n) : r.columns === "both" ? totals[i] : ""));
  const showCount = counts.some(Boolean);
  const showTotal = qty.some(Boolean);
  const headings = opts.headings && shown.length > 0 && (showCount || showTotal);
  const headSize = s * 0.85;
  const names = shown.map((r) => clip(r.name));
  const nameW = Math.max(0, ...names.map((n) => textWidth(n, s)));
  const countW = showCount ? Math.max(headings ? textWidth("Count", headSize) : 0, ...counts.map((c) => textWidth(c, s))) : 0;
  const totalW = showTotal ? Math.max(headings ? textWidth("Total", headSize) : 0, ...qty.map((q) => textWidth(q, s))) : 0;
  const empty = !shown.length ? (rows.length ? "All rows are hidden" : "No markups on this page yet") : "";
  const content = shown.length ? nameX + nameW + (showCount ? gap + countW : 0) + (showTotal ? gap + totalW : 0) + pad : pad * 2 + textWidth(empty, s);
  const width = Math.max(s * 16, pad * 2 + textWidth(title, titleSize), content);
  const titleBase = pad + s;
  const rule = pad + s * 1.5;
  let y = pad + s * 1.8;
  const prims: LegendPrim[] = [];
  prims.push({ t: "rect", x: 0.5 * (s / 8), y: 0.5 * (s / 8), w: width - s / 8, h: 0, stroke: grey, fill: [1, 1, 1], lw: 0.75 * (s / 8) });
  prims.push({ t: "text", x: pad, y: titleBase, size: titleSize, color: [0.1, 0.1, 0.1], text: title });
  prims.push({ t: "line", x1: pad, y1: rule, x2: width - pad, y2: rule, stroke: [0.8, 0.8, 0.8], lw: 0.5 * (s / 8) });
  const countRight = width - pad - (showTotal ? totalW + gap : 0);
  const totalRight = width - pad;
  if (headings) {
    const base = y + s * 1.1;
    const c = [0.45, 0.45, 0.45];
    if (showCount) prims.push({ t: "text", x: countRight - textWidth("Count", headSize), y: base, size: headSize, color: c, text: "Count" });
    if (showTotal) prims.push({ t: "text", x: totalRight - textWidth("Total", headSize), y: base, size: headSize, color: c, text: "Total" });
    y += s * 1.5;
  }
  if (empty) prims.push({ t: "text", x: pad, y: y + rowH / 2 + s / 3, size: s, color: [0.5, 0.5, 0.5], text: empty });
  shown.forEach((row, i) => {
    const mid = y + rowH * i + rowH / 2;
    const k = s / 8;
    const c = row.color.length >= 3 ? row.color : [0, 0, 0];
    const sx = pad;
    if (row.type === "Total") prims.push({ t: "line", x1: nameX, y1: y + rowH * i + k, x2: width - pad, y2: y + rowH * i + k, stroke: [0.6, 0.6, 0.6], lw: 0.5 * k });
    else if (row.type === "Line" || row.type === "PolyLine" || row.type === "Ink") prims.push({ t: "line", x1: sx, y1: mid, x2: sx + sampleW, y2: mid, stroke: c, lw: 1.4 * k });
    else if (row.type === "Circle" || row.type === "Count") prims.push({ t: "circle", cx: sx + 4 * k * 2, cy: mid, r: 4.5 * k, stroke: c, fill: row.fill || row.type === "Count" ? row.fill ?? c : [1, 1, 1], lw: k });
    else if (row.type === "Highlight") prims.push({ t: "rect", x: sx, y: mid - 4 * k, w: sampleW, h: 8 * k, stroke: null, fill: c, lw: 0 });
    else if (row.type === "FreeText" || row.type === "Text" || row.type === "Stamp") prims.push({ t: "text", x: sx + 3 * k, y: mid + 3 * k, size: s + k, color: c, text: "A" });
    else prims.push({ t: "rect", x: sx + k, y: mid - 4.5 * k, w: 14 * k, h: 9 * k, stroke: c, fill: row.fill ?? [1, 1, 1], lw: 1.2 * k });
    const base = mid + s / 3;
    prims.push({ t: "text", x: nameX, y: base, size: s, color: [0.12, 0.12, 0.12], text: names[i] });
    if (showCount && counts[i]) {
      const t = counts[i];
      prims.push({ t: "text", x: countRight - textWidth(t, s), y: base, size: s, color: [0.25, 0.25, 0.25], text: t });
    }
    if (showTotal && qty[i]) prims.push({ t: "text", x: totalRight - textWidth(qty[i], s), y: base, size: s, color: [0.25, 0.25, 0.25], text: qty[i] });
  });
  const height = y + Math.max(1, shown.length) * rowH + pad;
  // The frame goes round everything.
  const frame = prims[0] as Extract<LegendPrim, { t: "rect" }>;
  frame.h = height - s / 8;
  return { width, height, prims };
}

const hex = (c: number[]) => "#" + c.slice(0, 3).map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("");
const xml = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const n2 = (v: number) => String(Math.round(v * 100) / 100);

/** The layout as SVG elements, at (x, y) in the SVG's own units. */
export function legendSvg(l: LegendLayout, x = 0, y = 0): string {
  const out = l.prims.map((p) => {
    switch (p.t) {
      case "rect":
        return `<rect x="${n2(x + p.x)}" y="${n2(y + p.y)}" width="${n2(p.w)}" height="${n2(p.h)}" fill="${p.fill ? hex(p.fill) : "none"}" stroke="${p.stroke ? hex(p.stroke) : "none"}" stroke-width="${n2(p.lw)}"/>`;
      case "line":
        return `<line x1="${n2(x + p.x1)}" y1="${n2(y + p.y1)}" x2="${n2(x + p.x2)}" y2="${n2(y + p.y2)}" stroke="${hex(p.stroke)}" stroke-width="${n2(p.lw)}"/>`;
      case "circle":
        return `<circle cx="${n2(x + p.cx)}" cy="${n2(y + p.cy)}" r="${n2(p.r)}" fill="${p.fill ? hex(p.fill) : "none"}" stroke="${hex(p.stroke)}" stroke-width="${n2(p.lw)}"/>`;
      case "text":
        return `<text x="${n2(x + p.x)}" y="${n2(y + p.y)}" font-family="Helvetica, Arial, 'Liberation Sans', sans-serif" font-size="${n2(p.size)}" fill="${hex(p.color)}" stroke="none" xml:space="preserve">${xml(p.text)}</text>`;
    }
  });
  return out.join("");
}
