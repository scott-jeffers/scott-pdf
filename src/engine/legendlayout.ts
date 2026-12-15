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

/** A group of rows (and other groups) in a legend, with an optional subtotal under them. */
export interface LegendGroup {
  /** Starts with "group:", so it never clashes with a row key. */
  id: string;
  name: string;
  /** The group it sits in; none: the top level. */
  parent?: string;
  /** Write the name as a bold heading above its rows. */
  heading?: boolean;
  /** A subtotal row under its rows (on unless false). */
  subtotal?: boolean;
  /** What the subtotal row says; empty: "<name> subtotal". */
  subLabel?: string;
  /** Subtotal row in bold. */
  bold?: boolean;
}

/** Per row (by key): a new name, hidden, its own columns, a note, bold, and its group. */
export interface LegendRowOpts {
  label?: string;
  hidden?: boolean;
  columns?: LegendColumns;
  note?: string;
  bold?: boolean;
  group?: string;
}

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
  /** Per row (by key): a new name, hidden, its own columns, a note, bold, its group. */
  rows: Record<string, LegendRowOpts>;
  /** Row keys and group ids in the order chosen; rows not listed follow, A to Z. */
  order: string[];
  /** A smaller line under the title. */
  subtitle?: string;
  titleColor?: number[];
  titleBold?: boolean;
  groups?: LegendGroup[];
  /** A grand total under everything, with this name; missing: none. */
  grand?: string;
  /** Small text under the table, wrapped to its width. */
  footnote?: string;
  footColor?: number[];
  /** Lines between top-level groups and above the grand total (on unless false). */
  dividers?: boolean;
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
  note: string;
  bold: boolean;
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
    return { ...r, name: o?.label?.trim() || r.label, hidden: !!o?.hidden, columns: o?.columns ?? opts.columns, note: o?.note?.trim() ?? "", bold: !!o?.bold };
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

// Helvetica-Bold, the same way.
const ASCII_B = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722,
  611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556,
  556, 500, 389, 280, 389, 584,
];
const OTHER_B: Record<string, number> = { ...OTHER_W, "‘": 278, "’": 278, "“": 500, "”": 500, "ü": 611, "ö": 611 };

/** Width of Helvetica (or Helvetica-Bold) text, in points. */
export function textWidth(t: string, size: number, bold = false): number {
  const ascii = bold ? ASCII_B : ASCII_W;
  const other = bold ? OTHER_B : OTHER_W;
  let w = 0;
  for (const c of t) {
    const code = c.charCodeAt(0);
    w += code >= 32 && code <= 126 ? ascii[code - 32] : other[c] ?? 556;
  }
  return (w * size) / 1000;
}

/** Text broken into lines no wider than `max` (at spaces, and at new lines). */
export function wrapText(t: string, size: number, max: number): string[] {
  const out: string[] = [];
  for (const para of t.split(/\r?\n/)) {
    let line = "";
    for (const word of para.split(/ +/)) {
      const next = line ? `${line} ${word}` : word;
      if (line && textWidth(next, size) > max) {
        out.push(line);
        line = word;
      } else line = next;
    }
    out.push(line);
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return out;
}

// ---- Groups ----------------------------------------------------------------------------

export type LegendNode = { kind: "row"; row: ShownRow } | { kind: "group"; group: LegendGroup; children: LegendNode[] };

/** Rows and groups as a tree, in the legend's order: what the outline shows and the legend draws. */
export function legendTree(rows: LegendRow[], opts: LegendOptions): LegendNode[] {
  const groups = opts.groups ?? [];
  const byId = new Map(groups.map((g) => [g.id, g]));
  const at = new Map(opts.order.map((k, i) => [k, i]));
  // A group inside itself (or its own child) goes to the top level.
  const parentOf = (g: LegendGroup): string | undefined => {
    let p = g.parent;
    const seen = new Set([g.id]);
    for (let q = p; q; q = byId.get(q)?.parent) {
      if (seen.has(q) || !byId.has(q)) return undefined;
      seen.add(q);
    }
    return p;
  };
  type Item = { id: string; parent?: string; node: LegendNode; rank: number; seq: number };
  const items: Item[] = [];
  orderRows(rows, opts).forEach((r, i) => {
    const g = opts.rows[r.key]?.group;
    items.push({ id: r.key, parent: g && byId.has(g) ? g : undefined, node: { kind: "row", row: r }, rank: at.get(r.key) ?? Infinity, seq: i });
  });
  groups.forEach((g, i) => items.push({ id: g.id, parent: parentOf(g), node: { kind: "group", group: g, children: [] }, rank: at.get(g.id) ?? Infinity, seq: 1e6 + i }));
  items.sort((a, b) => a.rank - b.rank || a.seq - b.seq);
  const kids = new Map<string | undefined, LegendNode[]>();
  for (const it of items) kids.set(it.parent, [...(kids.get(it.parent) ?? []), it.node]);
  for (const it of items) if (it.node.kind === "group") it.node.children = kids.get(it.id) ?? [];
  return kids.get(undefined) ?? [];
}

/** Every row in a group and the groups inside it. */
export function rowsIn(nodes: LegendNode[]): ShownRow[] {
  return nodes.flatMap((n) => (n.kind === "row" ? [n.row] : rowsIn(n.children)));
}

/** What a set of rows adds up to: one total per unit, and how many markups. */
export function sumRows(rows: ShownRow[], opts: LegendOptions): { total: string; n: number } {
  const own = rows.filter((r) => r.type !== "Total");
  const byUnit = new Map<string, LegendRow>();
  for (const r of own) {
    if (!totalText(r, opts)) continue;
    const k = `${r.kind}|${r.unit}`;
    const s = byUnit.get(k);
    byUnit.set(k, s ? { ...s, total: s.total + r.total, n: s.n + r.n } : { ...r });
  }
  return { total: [...byUnit.values()].map((r) => totalText(r, opts)).join(" · "), n: own.reduce((t, r) => t + r.n, 0) };
}

// ---- Layout ----------------------------------------------------------------------------

export type LegendPrim =
  | { t: "rect"; x: number; y: number; w: number; h: number; stroke: number[] | null; fill: number[] | null; lw: number }
  | { t: "line"; x1: number; y1: number; x2: number; y2: number; stroke: number[]; lw: number }
  | { t: "circle"; cx: number; cy: number; r: number; stroke: number[]; fill: number[] | null; lw: number }
  /** Text from its baseline's left end. */
  | { t: "text"; x: number; y: number; size: number; color: number[]; text: string; bold?: boolean };

export interface LegendLayout {
  width: number;
  height: number;
  prims: LegendPrim[];
  /** Where each part is, top to bottom: a row key, a group id, or title, subtitle, grand, footnote. */
  hits?: { ref: string; y: number; h: number }[];
}

const MAX_NAME = 60;
const clip = (s: string) => (s.length > MAX_NAME ? s.slice(0, MAX_NAME - 1) + "…" : s);

export const FOOT_RED = [0.75, 0.16, 0.12];

type Line =
  | { t: "row"; row: ShownRow }
  | { t: "head"; g: LegendGroup }
  | { t: "sub"; g: LegendGroup; rows: ShownRow[] }
  | { t: "div" }
  | { t: "grand"; rows: ShownRow[] };

/** Lay a legend out: title, optional subtitle and headings, its rows and groups, then a footnote. */
export function layoutLegend(title: string, rows: LegendRow[], opts: LegendOptions): LegendLayout {
  const s = Math.max(2, opts.size || 8);
  const k = s / 8;
  const pad = s;
  const titleSize = s * 1.15;
  const subSize = s * 0.85;
  const noteSize = s * 0.85;
  const footSize = s * 0.8;
  const rowH = s * 1.9;
  const divH = s * 0.8;
  const gap = s * 1.5;
  const sampleW = s * 2;
  const nameX = pad + s * 3;
  const grey = [0.35, 0.35, 0.35];
  const dividers = opts.dividers !== false;

  // Rows and groups, flattened to the lines drawn.
  const tree = legendTree(rows, opts);
  const lines: Line[] = [];
  const walk = (nodes: LegendNode[], top: boolean) => {
    let prevGroup: boolean | null = null;
    for (const n of nodes) {
      const shown = n.kind === "row" ? (n.row.hidden ? [] : [n.row]) : rowsIn(n.children).filter((r) => !r.hidden);
      if (!shown.length) continue;
      const isGroup = n.kind === "group";
      if (top && dividers && prevGroup !== null && (prevGroup || isGroup)) lines.push({ t: "div" });
      prevGroup = isGroup;
      if (n.kind === "row") lines.push({ t: "row", row: n.row });
      else {
        if (n.group.heading) lines.push({ t: "head", g: n.group });
        walk(n.children, false);
        if (n.group.subtotal !== false) lines.push({ t: "sub", g: n.group, rows: shown });
      }
    }
  };
  walk(tree, true);
  const visible = rowsIn(tree).filter((r) => !r.hidden);
  if (opts.grand !== undefined && visible.length) {
    if (dividers) lines.push({ t: "div" });
    lines.push({ t: "grand", rows: visible });
  }

  // What each line writes in each column.
  const colsCount = (c: LegendColumns) => c === "both" || c === "count";
  const info = lines.map((l) => {
    if (l.t === "row") {
      const r = l.row;
      const tot = totalText(r, opts);
      return {
        name: clip(r.name),
        bold: r.bold,
        count: colsCount(r.columns) ? String(r.n) : "",
        // A row showing only a total, with nothing to add up, shows its count there instead.
        qty: r.columns === "total" ? tot || String(r.n) : r.columns === "both" ? tot : "",
        note: r.note,
      };
    }
    if (l.t === "sub" || l.t === "grand") {
      const sum = sumRows(l.rows, opts);
      const c = opts.columns;
      const name = l.t === "grand" ? opts.grand?.trim() || "Grand total" : l.g.subLabel?.trim() || `${l.g.name} subtotal`;
      return { name: clip(name), bold: l.t === "grand" || !!l.g.bold, count: colsCount(c) ? String(sum.n) : "", qty: c === "total" ? sum.total || String(sum.n) : c === "both" ? sum.total : "", note: "" };
    }
    if (l.t === "head") return { name: clip(l.g.name), bold: true, count: "", qty: "", note: "" };
    return { name: "", bold: false, count: "", qty: "", note: "" };
  });
  const showCount = info.some((i) => i.count);
  const showTotal = info.some((i) => i.qty);
  const showNote = info.some((i) => i.note);
  const headings = opts.headings && visible.length > 0 && (showCount || showTotal);
  const headSize = s * 0.85;
  const nameW = Math.max(0, ...info.map((i) => textWidth(i.name, s, i.bold)));
  const countW = showCount ? Math.max(headings ? textWidth("Count", headSize) : 0, ...info.map((i) => textWidth(i.count, s, i.bold))) : 0;
  const totalW = showTotal ? Math.max(headings ? textWidth("Total", headSize) : 0, ...info.map((i) => textWidth(i.qty, s, i.bold))) : 0;
  const noteW = showNote ? Math.max(...info.map((i) => textWidth(i.note, noteSize))) : 0;
  const empty = !visible.length ? (rows.length ? "All rows are hidden" : "No markups on this page yet") : "";
  const content = visible.length ? nameX + nameW + (showCount ? gap + countW : 0) + (showTotal ? gap + totalW : 0) + (showNote ? gap + noteW : 0) + pad : pad * 2 + textWidth(empty, s);
  const subtitle = opts.subtitle?.trim() ?? "";
  const foot = opts.footnote?.trim() ?? "";
  const titleBold = !!opts.titleBold;
  let width = Math.max(s * 16, pad * 2 + textWidth(title, titleSize, titleBold), subtitle ? pad * 2 + textWidth(subtitle, subSize) : 0, content);
  // A footnote may widen a narrow legend a little, then wraps.
  if (foot) width = Math.max(width, Math.min(pad * 2 + Math.max(...foot.split(/\n/).map((t) => textWidth(t, footSize))), s * 40));

  const prims: LegendPrim[] = [];
  const hits: { ref: string; y: number; h: number }[] = [];
  prims.push({ t: "rect", x: 0.5 * k, y: 0.5 * k, w: width - k, h: 0, stroke: grey, fill: [1, 1, 1], lw: 0.75 * k });
  const titleBase = pad + s;
  prims.push({ t: "text", x: pad, y: titleBase, size: titleSize, color: opts.titleColor?.length === 3 ? opts.titleColor : [0.1, 0.1, 0.1], text: title, ...(titleBold ? { bold: true } : {}) });
  hits.push({ ref: "title", y: 0, h: titleBase + s * 0.3 });
  let rule = pad + s * 1.5;
  if (subtitle) {
    const subBase = titleBase + s * 1.25;
    prims.push({ t: "text", x: pad, y: subBase, size: subSize, color: [0.4, 0.4, 0.4], text: subtitle });
    hits.push({ ref: "subtitle", y: titleBase + s * 0.3, h: s * 1.25 });
    rule = subBase + s * 0.55;
  }
  prims.push({ t: "line", x1: pad, y1: rule, x2: width - pad, y2: rule, stroke: [0.8, 0.8, 0.8], lw: 0.5 * k });
  let y = rule + s * 0.3;
  const noteX = width - pad - noteW;
  const totalRight = width - pad - (showNote ? noteW + gap : 0);
  const countRight = totalRight - (showTotal ? totalW + gap : 0);
  if (headings) {
    const base = y + s * 1.1;
    const c = [0.45, 0.45, 0.45];
    if (showCount) prims.push({ t: "text", x: countRight - textWidth("Count", headSize), y: base, size: headSize, color: c, text: "Count" });
    if (showTotal) prims.push({ t: "text", x: totalRight - textWidth("Total", headSize), y: base, size: headSize, color: c, text: "Total" });
    y += s * 1.5;
  }
  if (empty) {
    prims.push({ t: "text", x: pad, y: y + rowH / 2 + s / 3, size: s, color: [0.5, 0.5, 0.5], text: empty });
    y += rowH;
  }
  lines.forEach((l, i) => {
    if (l.t === "div") {
      prims.push({ t: "line", x1: pad, y1: y + divH / 2, x2: width - pad, y2: y + divH / 2, stroke: [0.7, 0.7, 0.7], lw: 0.5 * k });
      y += divH;
      return;
    }
    const it = info[i];
    const mid = y + rowH / 2;
    const base = mid + s / 3;
    if (l.t === "row") {
      const row = l.row;
      const c = row.color.length >= 3 ? row.color : [0, 0, 0];
      const sx = pad;
      if (row.type === "Total") prims.push({ t: "line", x1: nameX, y1: y + k, x2: width - pad, y2: y + k, stroke: [0.6, 0.6, 0.6], lw: 0.5 * k });
      else if (row.type === "Line" || row.type === "PolyLine" || row.type === "Ink") prims.push({ t: "line", x1: sx, y1: mid, x2: sx + sampleW, y2: mid, stroke: c, lw: 1.4 * k });
      else if (row.type === "Circle" || row.type === "Count") prims.push({ t: "circle", cx: sx + 4 * k * 2, cy: mid, r: 4.5 * k, stroke: c, fill: row.fill || row.type === "Count" ? row.fill ?? c : [1, 1, 1], lw: k });
      else if (row.type === "Highlight") prims.push({ t: "rect", x: sx, y: mid - 4 * k, w: sampleW, h: 8 * k, stroke: null, fill: c, lw: 0 });
      else if (row.type === "FreeText" || row.type === "Text" || row.type === "Stamp") prims.push({ t: "text", x: sx + 3 * k, y: mid + 3 * k, size: s + k, color: c, text: "A" });
      else prims.push({ t: "rect", x: sx + k, y: mid - 4.5 * k, w: 14 * k, h: 9 * k, stroke: c, fill: row.fill ?? [1, 1, 1], lw: 1.2 * k });
    }
    const b = it.bold ? { bold: true } : {};
    const ink = l.t === "head" || l.t === "grand" || l.t === "sub" ? [0.08, 0.08, 0.08] : [0.12, 0.12, 0.12];
    prims.push({ t: "text", x: nameX, y: base, size: s, color: ink, text: it.name, ...b });
    if (showCount && it.count) prims.push({ t: "text", x: countRight - textWidth(it.count, s, it.bold), y: base, size: s, color: [0.25, 0.25, 0.25], text: it.count, ...b });
    if (showTotal && it.qty) prims.push({ t: "text", x: totalRight - textWidth(it.qty, s, it.bold), y: base, size: s, color: [0.25, 0.25, 0.25], text: it.qty, ...b });
    if (showNote && it.note) prims.push({ t: "text", x: noteX, y: base, size: noteSize, color: [0.45, 0.45, 0.45], text: it.note });
    hits.push({ ref: l.t === "row" ? l.row.key : l.t === "grand" ? "grand" : l.g.id, y, h: rowH });
    y += rowH;
  });
  if (!lines.length && !empty) y += rowH;
  if (foot) {
    const fl = wrapText(foot, footSize, width - pad * 2);
    const lh = footSize * 1.3;
    const top = y + s * 0.3;
    fl.forEach((t, i) => prims.push({ t: "text", x: pad, y: top + lh * i + footSize, size: footSize, color: opts.footColor?.length === 3 ? opts.footColor : FOOT_RED, text: t }));
    hits.push({ ref: "footnote", y, h: s * 0.3 + lh * fl.length });
    y = top + lh * fl.length;
  }
  const height = y + pad;
  // The frame goes round everything.
  const frame = prims[0] as Extract<LegendPrim, { t: "rect" }>;
  frame.h = height - k;
  return { width, height, prims, hits };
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
        return `<text x="${n2(x + p.x)}" y="${n2(y + p.y)}" font-family="Helvetica, Arial, 'Liberation Sans', sans-serif"${p.bold ? ' font-weight="bold"' : ""} font-size="${n2(p.size)}" fill="${hex(p.color)}" stroke="none" xml:space="preserve">${xml(p.text)}</text>`;
    }
  });
  return out.join("");
}
