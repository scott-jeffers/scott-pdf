// Spaces (named rooms or areas on a sheet) and legends (a live key of the
// markups on a sheet, redrawn whenever they change).

import * as mupdf from "mupdf";
import type { Pt, Space } from "./protocol";
import { readFormat } from "./measurefmt";
import { layoutLegend, readLegendOptions, type LegendOptions, type LegendRow } from "./legendlayout";

// ---- Spaces ----------------------------------------------------------------------

/** Spaces on a page: [[x y x y …] name [r g b]] … in page coordinates. */
export function readSpaces(page: mupdf.PDFObject): Space[] {
  const arr = page.get("SPDFSpaces");
  const out: Space[] = [];
  if (!arr.isArray()) return out;
  for (let i = 0; i < arr.length; i++) {
    const s = arr.get(i);
    if (!s.isArray() || s.length < 3) continue;
    const ptsArr = s.get(0);
    const points: Pt[] = [];
    for (let k = 0; k + 1 < ptsArr.length; k += 2) points.push([ptsArr.get(k).asNumber(), ptsArr.get(k + 1).asNumber()]);
    const c = s.get(2);
    out.push({ points, name: s.get(1).asString(), color: [c.get(0).asNumber(), c.get(1).asNumber(), c.get(2).asNumber()] });
  }
  return out;
}

export function writeSpaces(doc: mupdf.PDFDocument, page: mupdf.PDFObject, list: Space[]): void {
  if (!list.length) return void page.delete("SPDFSpaces");
  const arr = doc.newArray();
  for (const s of list) {
    const e = doc.newArray();
    const pts = doc.newArray();
    for (const [x, y] of s.points) {
      pts.push(x);
      pts.push(y);
    }
    e.push(pts);
    e.push(doc.newString(s.name));
    const c = doc.newArray();
    for (const v of s.color) c.push(v);
    e.push(c);
    arr.push(e);
  }
  page.put("SPDFSpaces", arr);
}

// ---- Legends ---------------------------------------------------------------------

const TYPE_NAMES: Record<string, string> = {
  Square: "Rectangle",
  Circle: "Ellipse",
  Polygon: "Polygon",
  PolyLine: "Polyline",
  Line: "Line",
  Ink: "Pen",
  FreeText: "Text",
  Text: "Note",
  Stamp: "Stamp",
  Highlight: "Highlight",
  Underline: "Underline",
  StrikeOut: "Strikeout",
  Squiggly: "Squiggly",
  Caret: "Caret",
};
const MEASURE_NAMES: Record<string, string> = { distance: "Length", perimeter: "Perimeter", area: "Area", volume: "Volume", count: "Count", angle: "Angle", radius: "Radius", diameter: "Diameter", arc: "Arc" };

const f = (n: number) => String(Math.round(n * 100) / 100);

// Windows-1252 codes for the characters Helvetica (WinAnsiEncoding) has beyond Latin-1.
const CP1252: Record<string, number> = { "€": 0x80, "‚": 0x82, "„": 0x84, "…": 0x85, "•": 0x95, "–": 0x96, "—": 0x97, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "™": 0x99 };

/** A PDF string in WinAnsi, so ², °, × and · come out as themselves. */
function pdfText(t: string): string {
  let out = "";
  for (const c of t) {
    const code = c.charCodeAt(0);
    if (c === "(" || c === ")" || c === "\\") out += "\\" + c;
    else if (code >= 32 && code <= 126) out += c;
    else {
      const b = CP1252[c] ?? (code >= 0xa0 && code <= 0xff ? code : 0x3f);
      out += b === 0x3f ? "?" : "\\" + b.toString(8).padStart(3, "0");
    }
  }
  return out;
}

const isLegend = (o: mupdf.PDFObject) => o.get("SPDFLegend").isBoolean();

/** The kinds of markup on a page, one row each (the legend itself left out). */
export function legendRows(page: mupdf.PDFPage, legend?: mupdf.PDFAnnotation | null): LegendRow[] {
  const rows = new Map<string, LegendRow>();
  const self = legend?.getObject();
  for (const a of page.getAnnotations()) {
    const o = a.getObject();
    if (self && o.isIndirect() && self.isIndirect() && o.asIndirect() === self.asIndirect()) continue;
    const type = a.getType();
    if (type === "Popup" || type === "Link" || type === "Widget" || isLegend(o)) continue;
    if (!o.get("IRT").isNull()) continue; // replies and measurement labels
    if (a.getFlags() & 2) continue; // hidden
    const m = o.get("SPDFMeasure");
    const subj = o.get("Subj").isString() ? o.get("Subj").asString() : "";
    const color = (safe(() => a.getColor() as number[], []) ?? []).slice(0, 3);
    const fill = safe(() => (a.hasInteriorColor() && a.getInteriorColor().length ? (a.getInteriorColor() as number[]).slice(0, 3) : null), null);
    let label: string;
    let unit = "";
    let value = 0;
    let kind: string | undefined;
    let typed = false;
    if (m.isArray() && m.length >= 3) {
      kind = m.get(2).asString();
      typed = !!subj && subj !== "Measurement";
      label = typed ? subj : MEASURE_NAMES[kind] ?? kind;
      unit = m.get(1).asString();
      value = m.get(0).asNumber();
    } else {
      const cloudy = o.get("BE").isDictionary() && o.get("BE").get("S").isName() && o.get("BE").get("S").asName() === "C";
      label = subj && !/^(Rectangle|Square|Circle|Ellipse|Polygon|Line|Ink|Stamp|Highlight|Text|FreeText)$/i.test(subj) ? subj : cloudy ? "Cloud" : TYPE_NAMES[type] ?? type;
    }
    // A type is one row whatever colour each of its markups ended up with; other markups go by colour.
    const key = typed ? `${label}|${unit}|type` : `${label}|${unit}|${color.map((v) => v.toFixed(2)).join(",")}`;
    let r = rows.get(key);
    if (!r) {
      const fmt = kind ? readFormat(o.get("SPDFLabelFmt").isString() ? o.get("SPDFLabelFmt").asString() : null) : null;
      r = { key, label, type: kind === "count" ? "Count" : type, color, fill, n: 0, total: 0, unit, ...(kind ? { kind, format: fmt } : {}), ...(typed ? { typed } : {}) };
      rows.set(key, r);
    }
    r.n++;
    r.total += value;
  }
  const list = [...rows.values()].sort((a, b) => a.label.localeCompare(b.label));
  return [...list, ...typeTotals(list)];
}

/**
 * When a page has types, a total for each kind of measurement split into more than one
 * row (say three roof surfaces: "Total area"), after the rows it adds up.
 */
export function typeTotals(rows: LegendRow[]): LegendRow[] {
  const groups = new Map<string, LegendRow[]>();
  for (const r of rows) {
    if (!r.kind || r.kind === "angle" || r.type === "Total") continue;
    const k = `${r.kind}|${r.unit}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const out: LegendRow[] = [];
  for (const [k, g] of groups) {
    if (g.length < 2 || !g.some((r) => r.typed)) continue;
    const kind = g[0].kind!;
    out.push({
      key: `total|${k}`,
      label: `Total ${(MEASURE_NAMES[kind] ?? kind).toLowerCase()}`,
      type: "Total",
      color: [0, 0, 0],
      fill: null,
      n: g.reduce((t, r) => t + r.n, 0),
      total: g.reduce((t, r) => t + r.total, 0),
      unit: g[0].unit,
      kind,
      format: g[0].format,
    });
  }
  return out;
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

export function legendOptions(a: mupdf.PDFAnnotation): LegendOptions {
  const v = a.getObject().get("SPDFLegendOpts");
  return readLegendOptions(v.isString() ? v.asString() : null);
}

/** Draw a legend's box from its top-left corner: the layout the page previews with. */
function drawLegend(doc: mupdf.PDFDocument, page: mupdf.PDFPage, a: mupdf.PDFAnnotation): void {
  const o = a.getObject();
  const opts = legendOptions(a);
  const { width: W, height: H, prims } = layoutLegend(a.getContents() || "Legend", legendRows(page, a), opts);
  // Keep the top-left corner where it is (PDF space: y up, so the top is y1).
  const r = o.get("Rect");
  const x0 = r.get(0).asNumber();
  const top = r.get(3).asNumber();
  const rect = [x0, top - H, x0 + W, top];
  o.put("Rect", rect);
  const rgb = (c: number[]) => (c.length >= 3 ? c.slice(0, 3).map(f).join(" ") : "0 0 0");
  const X = (x: number) => f(x0 + x);
  const Y = (y: number) => f(top - y);
  let s = "";
  for (const p of prims) {
    if (p.t === "rect") {
      const paint = p.stroke && p.fill ? "B" : p.stroke ? "S" : "f";
      s += `q ${p.fill ? rgb(p.fill) + " rg " : ""}${p.stroke ? rgb(p.stroke) + " RG " + f(p.lw) + " w " : ""}${X(p.x)} ${Y(p.y + p.h)} ${f(p.w)} ${f(p.h)} re ${paint} Q\n`;
    } else if (p.t === "line") s += `q ${rgb(p.stroke)} RG ${f(p.lw)} w ${X(p.x1)} ${Y(p.y1)} m ${X(p.x2)} ${Y(p.y2)} l S Q\n`;
    else if (p.t === "circle") s += `q ${rgb(p.stroke)} RG ${p.fill ? rgb(p.fill) + " rg " : ""}${f(p.lw)} w ${circle(x0 + p.cx, top - p.cy, p.r)} ${p.fill ? "B" : "S"} Q\n`;
    else s += `BT /${p.bold ? "HeBo" : "Helv"} ${f(p.size)} Tf ${rgb(p.color)} rg ${X(p.x)} ${Y(p.y)} Td (${pdfText(p.text)}) Tj ET\n`;
  }
  const font = (name: string) => {
    const d = doc.newDictionary();
    d.put("Type", doc.newName("Font"));
    d.put("Subtype", doc.newName("Type1"));
    d.put("BaseFont", doc.newName(name));
    d.put("Encoding", doc.newName("WinAnsiEncoding"));
    return d;
  };
  const fonts = doc.newDictionary();
  fonts.put("Helv", font("Helvetica"));
  if (prims.some((p) => p.t === "text" && p.bold)) fonts.put("HeBo", font("Helvetica-Bold"));
  const res = doc.newDictionary();
  res.put("Font", fonts);
  const dict = doc.newDictionary();
  dict.put("Type", doc.newName("XObject"));
  dict.put("Subtype", doc.newName("Form"));
  dict.put("BBox", rect);
  dict.put("Resources", res);
  const ap = doc.newDictionary();
  ap.put("N", doc.addStream(s, dict));
  o.put("AP", ap);
}

function circle(cx: number, cy: number, r: number): string {
  const k = 0.5523 * r;
  return `${f(cx + r)} ${f(cy)} m ${f(cx + r)} ${f(cy + k)} ${f(cx + k)} ${f(cy + r)} ${f(cx)} ${f(cy + r)} c ${f(cx - k)} ${f(cy + r)} ${f(cx - r)} ${f(cy + k)} ${f(cx - r)} ${f(cy)} c ${f(cx - r)} ${f(cy - k)} ${f(cx - k)} ${f(cy - r)} ${f(cx)} ${f(cy - r)} c ${f(cx + k)} ${f(cy - r)} ${f(cx + r)} ${f(cy - k)} ${f(cx + r)} ${f(cy)} c h`;
}

/** Place a legend with its top-left corner at a point (page coordinates). */
export function addLegend(doc: mupdf.PDFDocument, index: number, at: Pt, title: string): number {
  const page = doc.loadPage(index);
  const [ox, oy] = page.getBounds();
  const a = page.createAnnotation("Square");
  a.setRect([at[0] + ox, at[1] + oy, at[0] + ox + 230, at[1] + oy + 40]);
  a.setContents(title);
  a.setColor([0.35, 0.35, 0.35]);
  a.setBorderWidth(0);
  const o = a.getObject();
  o.put("SPDFLegend", true);
  o.put("Subj", doc.newString("Legend"));
  a.update();
  // MuPDF pads the box for a border: put its top-left corner exactly at the point.
  putTopLeft(page, o, [at[0] + ox, at[1] + oy]);
  drawLegend(doc, page, a);
  doc.getTrailer().get("Root").put("SPDFLegends", true);
  const id = o.asIndirect();
  page.update();
  page.destroy();
  return id;
}

/** Move a legend's box so its top-left corner is at a point (MuPDF page space, y down). */
function putTopLeft(page: mupdf.PDFPage, o: mupdf.PDFObject, at: Pt): void {
  // To PDF space (y up), where the top-left corner is (x0, y1).
  const inv = mupdf.Matrix.invert(page.getTransform());
  const x = inv[0] * at[0] + inv[2] * at[1] + inv[4];
  const y = inv[1] * at[0] + inv[3] * at[1] + inv[5];
  const r = o.get("Rect");
  o.put("Rect", [x, y - (r.get(3).asNumber() - r.get(1).asNumber()), x + (r.get(2).asNumber() - r.get(0).asNumber()), y]);
}

/** Change a legend's title and options, and (optionally) put its top-left corner at a point. */
export function updateLegend(doc: mupdf.PDFDocument, index: number, id: number, title: string, opts: LegendOptions, at?: Pt): void {
  const page = doc.loadPage(index);
  const a = page.getAnnotations().find((x) => x.getObject().asIndirect() === id);
  if (!a) {
    page.destroy();
    throw new Error("That legend is no longer on the page.");
  }
  const o = a.getObject();
  a.setContents(title);
  o.put("SPDFLegendOpts", doc.newString(JSON.stringify(opts)));
  if (at) {
    const [ox, oy] = page.getBounds();
    putTopLeft(page, o, [at[0] + ox, at[1] + oy]);
  }
  drawLegend(doc, page, a);
  page.update();
  page.destroy();
}

/** The rows a legend (or a new one on this page) would list. */
export function legendRowsOf(doc: mupdf.PDFDocument, index: number, id?: number): LegendRow[] {
  const page = doc.loadPage(index);
  const a = id === undefined ? null : page.getAnnotations().find((x) => x.getObject().asIndirect() === id) ?? null;
  const rows = legendRows(page, a);
  page.destroy();
  return rows;
}

/** Redraw every legend (after markups change). Cheap when there are none. */
export function refreshLegends(doc: mupdf.PDFDocument): void {
  if (!doc.getTrailer().get("Root").get("SPDFLegends").isBoolean()) return;
  const n = doc.countPages();
  for (let i = 0; i < n; i++) {
    const arr = doc.findPage(i).get("Annots");
    if (!arr.isArray()) continue;
    let has = false;
    arr.forEach((ref) => {
      if (isLegend(ref.resolve())) has = true;
    });
    if (!has) continue;
    const page = doc.loadPage(i);
    for (const a of page.getAnnotations()) if (isLegend(a.getObject())) drawLegend(doc, page, a);
    page.destroy();
  }
}

/** Is a point inside a space's outline? */
export function inSpace(p: Pt, poly: Pt[]): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}
