// Spaces (named rooms or areas on a sheet) and legends (a live key of the
// markups on a sheet, redrawn whenever they change).

import * as mupdf from "mupdf";
import type { Pt, Space } from "./protocol";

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

interface Row {
  label: string;
  type: string;
  color: number[];
  fill: number[] | null;
  n: number;
  total: number;
  unit: string;
}

const ascii = (s: string) => s.replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/[×]/g, "x").replace(/[^\x20-\x7e]/g, "?");
const esc = (s: string) => ascii(s).replace(/([\\()])/g, "\\$1");
const f = (n: number) => String(Math.round(n * 100) / 100);
const fmt = (n: number) => (Math.abs(n) >= 100 ? n.toFixed(0) : n.toFixed(2).replace(/\.?0+$/, ""));

function rowsFor(page: mupdf.PDFPage, legend: mupdf.PDFAnnotation): Row[] {
  const rows = new Map<string, Row>();
  const self = legend.getObject();
  for (const a of page.getAnnotations()) {
    const o = a.getObject();
    if (o.isIndirect() && self.isIndirect() && o.asIndirect() === self.asIndirect()) continue;
    const type = a.getType();
    if (type === "Popup" || type === "Link" || type === "Widget" || o.get("SPDFLegend").isBoolean()) continue;
    if (!o.get("IRT").isNull()) continue; // replies and measurement labels
    if (a.getFlags() & 2) continue; // hidden
    const m = o.get("SPDFMeasure");
    const subj = o.get("Subj").isString() ? o.get("Subj").asString() : "";
    const color = (safe(() => a.getColor() as number[], []) ?? []).slice(0, 3);
    const fill = safe(() => (a.hasInteriorColor() && a.getInteriorColor().length ? (a.getInteriorColor() as number[]).slice(0, 3) : null), null);
    let label: string;
    let unit = "";
    let value = 0;
    if (m.isArray() && m.length >= 3) {
      const kind = m.get(2).asString();
      label = subj && subj !== "Measurement" ? subj : MEASURE_NAMES[kind] ?? kind;
      unit = m.get(1).asString();
      value = m.get(0).asNumber();
    } else {
      const cloudy = o.get("BE").isDictionary() && o.get("BE").get("S").isName() && o.get("BE").get("S").asName() === "C";
      label = subj && !/^(Rectangle|Square|Circle|Ellipse|Polygon|Line|Ink|Stamp|Highlight|Text|FreeText)$/i.test(subj) ? subj : cloudy ? "Cloud" : TYPE_NAMES[type] ?? type;
    }
    const key = `${label}|${unit}|${color.map((v) => v.toFixed(2)).join(",")}`;
    const r = rows.get(key) ?? { label, type: m.isArray() && m.get(2).asString() === "count" ? "Count" : type, color, fill, n: 0, total: 0, unit };
    r.n++;
    r.total += value;
    rows.set(key, r);
  }
  return [...rows.values()].sort((a, b) => a.label.localeCompare(b.label));
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/** Draw a legend's box: a title and one row per kind of markup on its page. */
function drawLegend(doc: mupdf.PDFDocument, page: mupdf.PDFPage, a: mupdf.PDFAnnotation): void {
  const o = a.getObject();
  const rows = rowsFor(page, a);
  const title = a.getContents() || "Legend";
  const size = 8;
  const rowH = size * 1.9;
  const pad = 8;
  const W = 230;
  const H = pad * 2 + size * 1.8 + Math.max(1, rows.length) * rowH;
  // Keep the top-left corner where it is (PDF space: y up, so the top is y1).
  const r = o.get("Rect");
  const x0 = r.get(0).asNumber();
  const top = r.get(3).asNumber();
  const rect = [x0, top - H, x0 + W, top];
  o.put("Rect", rect);
  const rgb = (c: number[]) => (c.length >= 3 ? c.map(f).join(" ") : "0 0 0");
  let s = `q 1 1 1 rg 0.35 0.35 0.35 RG 0.75 w ${f(x0 + 0.5)} ${f(top - H + 0.5)} ${f(W - 1)} ${f(H - 1)} re B Q\n`;
  s += `BT /Helv ${f(size * 1.15)} Tf 0.1 0.1 0.1 rg ${f(x0 + pad)} ${f(top - pad - size)} Td (${esc(title)}) Tj ET\n`;
  s += `q 0.8 0.8 0.8 RG 0.5 w ${f(x0 + pad)} ${f(top - pad - size * 1.5)} m ${f(x0 + W - pad)} ${f(top - pad - size * 1.5)} l S Q\n`;
  if (!rows.length) s += `BT /Helv ${f(size)} Tf 0.5 0.5 0.5 rg ${f(x0 + pad)} ${f(top - pad - size * 1.8 - rowH + 4)} Td (No markups on this page yet) Tj ET\n`;
  rows.forEach((row, i) => {
    const yMid = top - pad - size * 1.8 - rowH * i - rowH / 2;
    const sx = x0 + pad;
    const c = rgb(row.color);
    // A small sample of the markup.
    if (row.type === "Line" || row.type === "PolyLine" || row.type === "Ink") s += `q ${c} RG 1.4 w ${f(sx)} ${f(yMid)} m ${f(sx + 16)} ${f(yMid)} l S Q\n`;
    else if (row.type === "Circle" || row.type === "Count") s += `q ${c} RG ${row.fill || row.type === "Count" ? rgb(row.fill ?? row.color) : "1 1 1"} rg 1 w ${f(sx + 8)} ${f(yMid)} m ${circle(sx + 8, yMid, 4.5)} B Q\n`;
    else if (row.type === "Highlight") s += `q ${c} rg ${f(sx)} ${f(yMid - 4)} 16 8 re f Q\n`;
    else if (row.type === "FreeText" || row.type === "Text" || row.type === "Stamp") s += `BT /Helv ${f(size + 1)} Tf ${c} rg ${f(sx + 3)} ${f(yMid - 3)} Td (A) Tj ET\n`;
    else s += `q ${c} RG ${row.fill ? rgb(row.fill) : "1 1 1"} rg 1.2 w ${f(sx + 1)} ${f(yMid - 4.5)} 14 9 re B Q\n`;
    const qty = row.unit && row.unit !== "items" ? `${row.n} x  ${fmt(row.total)} ${row.unit}` : String(row.n);
    s += `BT /Helv ${f(size)} Tf 0.12 0.12 0.12 rg ${f(sx + 24)} ${f(yMid - size / 3)} Td (${esc(row.label.length > 34 ? row.label.slice(0, 33) + "..." : row.label)}) Tj ET\n`;
    s += `BT /Helv ${f(size)} Tf 0.25 0.25 0.25 rg ${f(x0 + W - pad - textWidth(qty, size))} ${f(yMid - size / 3)} Td (${esc(qty)}) Tj ET\n`;
  });
  const font = doc.newDictionary();
  font.put("Type", doc.newName("Font"));
  font.put("Subtype", doc.newName("Type1"));
  font.put("BaseFont", doc.newName("Helvetica"));
  font.put("Encoding", doc.newName("WinAnsiEncoding"));
  const fonts = doc.newDictionary();
  fonts.put("Helv", font);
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

/** Helvetica widths are close enough to right-align short numbers. */
function textWidth(t: string, size: number): number {
  let w = 0;
  for (const c of t) w += /[0-9]/.test(c) ? 0.556 : c === " " ? 0.278 : c === "." ? 0.278 : /[a-z]/.test(c) ? 0.5 : 0.6;
  return w * size;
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
  // PDF space for the appearance: let MuPDF place the Rect, then draw from it.
  drawLegend(doc, page, a);
  doc.getTrailer().get("Root").put("SPDFLegends", true);
  const id = o.asIndirect();
  page.update();
  page.destroy();
  return id;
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
      if (ref.resolve().get("SPDFLegend").isBoolean()) has = true;
    });
    if (!has) continue;
    const page = doc.loadPage(i);
    for (const a of page.getAnnotations()) if (a.getObject().get("SPDFLegend").isBoolean()) drawLegend(doc, page, a);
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
