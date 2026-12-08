// Reading and writing annotations (markup). Coordinates are PDF points
// relative to the top-left of the page as displayed, like everything else
// the engine hands to the interface.

import * as mupdf from "mupdf";
import { now } from "./clock";
import type { AnnotData, AnnotSpec, Pt, XfdfAnnot } from "./protocol";

/** Annotation types ScottPDF can draw and edit. Others are listed but left alone. */
const EDITABLE = new Set(["Text", "FreeText", "Line", "Square", "Circle", "Polygon", "PolyLine", "Highlight", "Underline", "Squiggly", "StrikeOut", "Ink", "Stamp", "Caret", "FileAttachment", "Redact"]);

function origin(page: mupdf.PDFPage): Pt {
  const [x0, y0] = page.getBounds();
  return [x0, y0];
}

function rgb(c: mupdf.AnnotColor): [number, number, number] | null {
  if (!c || c.length === 0) return null;
  if (c.length === 1) return [c[0], c[0], c[0]];
  if (c.length === 4) return [(1 - c[0]) * (1 - c[3]), (1 - c[1]) * (1 - c[3]), (1 - c[2]) * (1 - c[3])];
  return [c[0], c[1], c[2]];
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

export function annotId(annot: mupdf.PDFAnnotation): number {
  const obj = annot.getObject();
  return obj.isIndirect() ? obj.asIndirect() : -1;
}

export function readAnnots(doc: mupdf.PDFDocument, index: number): AnnotData[] {
  const page = doc.loadPage(index);
  const [ox, oy] = origin(page);
  const rel = ([x, y]: Pt): Pt => [x - ox, y - oy];
  const out: AnnotData[] = [];
  // Loaded pages can be cached; trust the page's /Annots array for what exists.
  const listed = new Set<number>();
  const arr = doc.findPage(index).get("Annots");
  if (arr.isArray()) arr.forEach((o) => o.isIndirect() && listed.add(o.asIndirect()));
  for (const a of page.getAnnotations()) {
    if (!listed.has(annotId(a))) continue;
    const type = a.getType();
    if (type === "Popup" || type === "Link" || type === "Widget") continue;
    const [x0, y0, x1, y1] = a.getBounds();
    const obj = a.getObject();
    const irt = obj.get("IRT");
    const data: AnnotData = {
      id: annotId(a),
      page: index,
      type,
      editable: EDITABLE.has(type),
      rect: { x: x0 - ox, y: y0 - oy, width: x1 - x0, height: y1 - y0 },
      color: safe(() => rgb(a.getColor()), null),
      interior: safe(() => (a.hasInteriorColor() ? rgb(a.getInteriorColor()) : null), null),
      opacity: safe(() => a.getOpacity(), 1),
      borderWidth: safe(() => (a.hasBorder() ? a.getBorderWidth() : 0), 0),
      contents: safe(() => a.getContents(), ""),
      author: safe(() => (a.hasAuthor() ? a.getAuthor() : ""), ""),
      modified: safe(() => a.getModificationDate().toISOString(), ""),
      replyTo: irt && irt.isIndirect() ? irt.asIndirect() : null,
      state: obj.get("State").isString() ? obj.get("State").asString() : null,
    };
    if (a.hasQuadPoints()) data.quads = a.getQuadPoints().map((q) => q.map((v, i) => v - (i % 2 ? oy : ox)));
    if (a.hasVertices()) data.vertices = a.getVertices().map(rel);
    if (a.hasInkList()) data.ink = a.getInkList().map((s) => s.map(rel));
    if (a.hasLine()) {
      data.line = a.getLine().map(rel) as [Pt, Pt];
      const ends = a.getLineEndingStyles();
      data.lineEnds = [ends.start, ends.end];
    }
    if (a.hasBorderEffect()) data.cloudy = a.getBorderEffect() === "Cloudy";
    if (a.hasIcon()) data.icon = a.getIcon();
    if (type === "FreeText") {
      const da = safe(() => a.getDefaultAppearance(), null);
      if (da) {
        data.fontSize = da.size;
        data.font = da.font;
        data.textColor = rgb(da.color as mupdf.AnnotColor);
      }
    }
    out.push(data);
  }
  page.destroy();
  return out;
}

function findAnnot(page: mupdf.PDFPage, id: number): mupdf.PDFAnnotation {
  const a = page.getAnnotations().find((x) => annotId(x) === id);
  if (!a) throw new Error("That annotation no longer exists.");
  return a;
}

/** Apply the fields of a spec to an annotation. */
function applySpec(doc: mupdf.PDFDocument, a: mupdf.PDFAnnotation, page: mupdf.PDFPage, spec: AnnotSpec): void {
  const [ox, oy] = origin(page);
  const abs = ([x, y]: Pt): Pt => [x + ox, y + oy];
  if (spec.contents !== undefined) a.setContents(spec.contents);
  if (spec.author !== undefined && spec.author) a.setAuthor(spec.author);
  if (spec.icon !== undefined && a.hasIcon()) a.setIcon(spec.icon);
  if (spec.quads) a.setQuadPoints(spec.quads.map((q) => q.map((v, i) => v + (i % 2 ? oy : ox)) as mupdf.Quad));
  if (spec.line) a.setLine(abs(spec.line[0]), abs(spec.line[1]));
  if (spec.lineEnds && a.hasLineEndingStyles()) a.setLineEndingStyles(spec.lineEnds[0] as mupdf.PDFAnnotationLineEndingStyle, spec.lineEnds[1] as mupdf.PDFAnnotationLineEndingStyle);
  if (spec.vertices) a.setVertices(spec.vertices.map(abs));
  if (spec.ink) a.setInkList(spec.ink.map((s) => s.map(abs)));
  if (spec.rect) a.setRect([spec.rect.x + ox, spec.rect.y + oy, spec.rect.x + ox + spec.rect.width, spec.rect.y + oy + spec.rect.height]);
  if (spec.color !== undefined && spec.type !== "FreeText") a.setColor(spec.color ?? []);
  if (spec.interior !== undefined && a.hasInteriorColor()) a.setInteriorColor(spec.interior ?? []);
  if (spec.opacity !== undefined) a.setOpacity(spec.opacity);
  if (spec.borderWidth !== undefined && a.hasBorder()) a.setBorderWidth(spec.borderWidth);
  if (spec.cloudy !== undefined && a.hasBorderEffect()) {
    a.setBorderEffect(spec.cloudy ? "Cloudy" : "None");
    if (spec.cloudy) a.setBorderEffectIntensity(1);
  }
  if (a.getType() === "FreeText" && (spec.fontSize !== undefined || spec.textColor !== undefined || spec.color !== undefined || spec.font !== undefined)) {
    const cur = safe(() => a.getDefaultAppearance(), { font: "Helv", size: 12, color: [0, 0, 0] as mupdf.AnnotColor });
    const color = spec.textColor ?? spec.color ?? (cur.color as [number, number, number]);
    // Text boxes can use the three standard families every PDF app has.
    const font = spec.font ?? (["Helv", "TiRo", "Cour"].includes(cur.font) ? cur.font : "Helv");
    a.setDefaultAppearance(font, spec.fontSize ?? cur.size, color as mupdf.AnnotColor);
  }
  if (spec.callout && a.getType() === "FreeText") {
    a.setIntent("FreeTextCallout");
    a.setCalloutLine(spec.callout.map(abs));
    a.setCalloutStyle("OpenArrow");
    a.setBorderWidth(1);
  }
  if (spec.replyTo !== undefined && spec.replyTo !== null) {
    a.getObject().put("IRT", doc.newIndirect(spec.replyTo));
  }
  if (spec.state !== undefined && spec.state !== null) {
    a.getObject().put("State", doc.newString(spec.state));
    a.getObject().put("StateModel", doc.newString("Review"));
  }
  a.setModificationDate(now());
  a.update();
}

export function addAnnot(doc: mupdf.PDFDocument, index: number, spec: AnnotSpec): number {
  const page = doc.loadPage(index);
  const a = page.createAnnotation(spec.type as mupdf.PDFAnnotationType);
  a.setCreationDate(now());
  if (spec.type === "Stamp" && spec.image) {
    a.setStampImage(new mupdf.Image(new Uint8Array(spec.image)));
  }
  if (spec.replyTo) {
    // Replies are hidden Text annotations in the same place as their parent.
    a.setFlags(a.getFlags() | 2);
  }
  applySpec(doc, a, page, spec);
  const id = annotId(a);
  page.update();
  page.destroy();
  return id;
}

export function updateAnnot(doc: mupdf.PDFDocument, index: number, id: number, spec: Partial<AnnotSpec>, move?: { dx: number; dy: number }): void {
  const page = doc.loadPage(index);
  const a = findAnnot(page, id);
  if (move && (move.dx || move.dy)) {
    moveAnnot(a, move.dx, move.dy);
    // Measurement labels and other attached text move along.
    for (const other of page.getAnnotations()) {
      const irt = other.getObject().get("IRT");
      if (other.getType() === "FreeText" && irt.isIndirect() && irt.asIndirect() === id) {
        moveAnnot(other, move.dx, move.dy);
        other.update();
      }
    }
  }
  applySpec(doc, a, page, { type: a.getType(), ...spec } as AnnotSpec);
  page.update();
  page.destroy();
}

function moveAnnot(a: mupdf.PDFAnnotation, dx: number, dy: number): void {
  const shift = ([x, y]: Pt): Pt => [x + dx, y + dy];
  if (a.hasQuadPoints()) a.setQuadPoints(a.getQuadPoints().map((q) => q.map((v, i) => v + (i % 2 ? dy : dx)) as mupdf.Quad));
  if (a.hasVertices()) a.setVertices(a.getVertices().map(shift));
  if (a.hasInkList()) a.setInkList(a.getInkList().map((s) => s.map(shift)));
  if (a.hasLine()) {
    const [p, q] = a.getLine();
    a.setLine(shift(p), shift(q));
  }
  if (a.getType() === "FreeText") {
    const line = safe(() => a.getCalloutLine(), null);
    if (line && line.length) a.setCalloutLine(line.map(shift));
  }
  if (a.hasRect()) {
    const [x0, y0, x1, y1] = a.getRect();
    a.setRect([x0 + dx, y0 + dy, x1 + dx, y1 + dy]);
  }
  const popup = safe(() => a.getPopup(), null);
  if (popup && popup[2] > popup[0]) a.setPopup([popup[0] + dx, popup[1] + dy, popup[2] + dx, popup[3] + dy]);
}

export function deleteAnnots(doc: mupdf.PDFDocument, items: { page: number; id: number }[]): void {
  const byPage = new Map<number, number[]>();
  for (const { page, id } of items) byPage.set(page, [...(byPage.get(page) ?? []), id]);
  for (const [index, ids] of byPage) {
    const page = doc.loadPage(index);
    const annots = page.getAnnotations();
    const doomed = new Set(ids);
    // Replies go with the comment they answer.
    for (const a of annots) {
      const irt = a.getObject().get("IRT");
      if (irt.isIndirect() && doomed.has(irt.asIndirect())) doomed.add(annotId(a));
    }
    // Look each one up afresh: deleting shifts MuPDF's list of annotations.
    for (const id of doomed) {
      const a = page.getAnnotations().find((x) => annotId(x) === id);
      if (a) page.deleteAnnotation(a);
    }
    page.update();
    page.destroy();
  }
}

/** Move a markup to the top (drawn last) or bottom of the page's markup list. */
export function reorderAnnot(doc: mupdf.PDFDocument, index: number, id: number, to: "front" | "back"): void {
  const pageObj = doc.findPage(index);
  const annots = pageObj.get("Annots");
  if (!annots.isArray()) return;
  const refs: mupdf.PDFObject[] = [];
  let target: mupdf.PDFObject | null = null;
  for (let i = 0; i < annots.length; i++) {
    const ref = annots.get(i);
    if (ref.isIndirect() && ref.asIndirect() === id) target = ref;
    else refs.push(ref);
  }
  if (!target) return;
  const out = doc.newArray();
  if (to === "back") out.push(target);
  for (const r of refs) out.push(r);
  if (to === "front") out.push(target);
  pageObj.put("Annots", out);
}

/** Quads covering the text between two points, for highlight/underline/strikeout. */
export function textQuads(doc: mupdf.PDFDocument, index: number, from: Pt, to: Pt): number[][] {
  const page = doc.loadPage(index);
  const [ox, oy] = origin(page);
  const st = page.toStructuredText("preserve-whitespace");
  let a: Pt = [from[0] + ox, from[1] + oy];
  let b: Pt = [to[0] + ox, to[1] + oy];
  let quads = st.highlight(a, b, 1000);
  if (!quads.length) {
    // A drag in the gap between lines: move each end onto the nearest line close by.
    const lines: mupdf.Rect[] = [];
    st.walk({ beginLine: (bbox) => void lines.push(bbox) });
    const snap = (p: Pt): Pt => {
      let best: mupdf.Rect | null = null;
      let bestD = 12; // points: farther than this, it wasn't meant for any line
      for (const r of lines) {
        const dx = p[0] < r[0] ? r[0] - p[0] : p[0] > r[2] ? p[0] - r[2] : 0;
        const dy = p[1] < r[1] ? r[1] - p[1] : p[1] > r[3] ? p[1] - r[3] : 0;
        if (dx > 40) continue;
        if (dy < bestD) {
          bestD = dy;
          best = r;
        }
      }
      return best ? [p[0], (best[1] + best[3]) / 2] : p;
    };
    a = snap(a);
    b = snap(b);
    quads = st.highlight(a, b, 1000);
  }
  st.destroy();
  page.destroy();
  return quads.map((q) => q.map((v, i) => v - (i % 2 ? oy : ox)));
}

// ---- XFDF (raw PDF coordinates) ----------------------------------------------

const RAW_TYPES = new Set(["Text", "FreeText", "Line", "Square", "Circle", "Polygon", "PolyLine", "Highlight", "Underline", "Squiggly", "StrikeOut", "Ink", "Stamp"]);

function nums(obj: mupdf.PDFObject): number[] {
  const out: number[] = [];
  if (obj.isArray()) obj.forEach((v) => out.push(v.asNumber()));
  return out;
}

export function exportAnnots(doc: mupdf.PDFDocument): XfdfAnnot[] {
  const out: XfdfAnnot[] = [];
  const n = doc.countPages();
  for (let p = 0; p < n; p++) {
    const arr = doc.findPage(p).get("Annots");
    if (!arr.isArray()) continue;
    arr.forEach((ref) => {
      const o = ref.resolve();
      const type = o.get("Subtype").isName() ? o.get("Subtype").asName() : "";
      if (!RAW_TYPES.has(type) || !o.get("IRT").isNull()) return;
      const c = nums(o.get("C"));
      const ic = nums(o.get("IC"));
      const item: XfdfAnnot = { page: p, type, rect: nums(o.get("Rect")) };
      if (c.length === 3) item.color = c as [number, number, number];
      if (ic.length === 3) item.interior = ic as [number, number, number];
      if (o.get("CA").isNumber()) item.opacity = o.get("CA").asNumber();
      const bs = o.get("BS");
      if (bs.isDictionary() && bs.get("W").isNumber()) item.width = bs.get("W").asNumber();
      if (o.get("Contents").isString()) item.contents = o.get("Contents").asString();
      if (o.get("T").isString()) item.author = o.get("T").asString();
      if (o.get("M").isString()) item.date = o.get("M").asString();
      if (o.get("QuadPoints").isArray()) item.quads = nums(o.get("QuadPoints"));
      if (o.get("Vertices").isArray()) item.vertices = nums(o.get("Vertices"));
      if (o.get("L").isArray()) item.line = nums(o.get("L"));
      if (o.get("InkList").isArray()) {
        item.ink = [];
        o.get("InkList").forEach((s) => item.ink!.push(nums(s)));
      }
      const le = o.get("LE");
      if (le.isArray() && le.length === 2) item.lineEnds = [le.get(0).asName(), le.get(1).asName()];
      if (o.get("Name").isName()) item.icon = o.get("Name").asName();
      const be = o.get("BE");
      if (be.isDictionary() && be.get("S").isName() && be.get("S").asName() === "C") item.cloudy = true;
      out.push(item);
    });
  }
  return out;
}

export function importAnnot(doc: mupdf.PDFDocument, item: XfdfAnnot): void {
  if (!RAW_TYPES.has(item.type) || item.page < 0 || item.page >= doc.countPages()) return;
  const page = doc.loadPage(item.page);
  const a = page.createAnnotation(item.type as mupdf.PDFAnnotationType);
  const o = a.getObject();
  const arr = (v: number[]) => {
    const x = doc.newArray();
    for (const n of v) x.push(n);
    return x;
  };
  o.put("Rect", arr(item.rect));
  if (item.color) o.put("C", arr(item.color));
  if (item.interior) o.put("IC", arr(item.interior));
  if (item.opacity !== undefined) o.put("CA", item.opacity);
  if (item.width !== undefined) {
    const bs = doc.newDictionary();
    bs.put("W", item.width);
    o.put("BS", bs);
  }
  if (item.contents) o.put("Contents", doc.newString(item.contents));
  if (item.author) o.put("T", doc.newString(item.author));
  if (item.date) o.put("M", doc.newString(item.date));
  if (item.quads) o.put("QuadPoints", arr(item.quads));
  if (item.vertices) o.put("Vertices", arr(item.vertices));
  if (item.line) o.put("L", arr(item.line));
  if (item.ink) {
    const ink = doc.newArray();
    for (const s of item.ink) ink.push(arr(s));
    o.put("InkList", ink);
  }
  if (item.lineEnds) {
    const le = doc.newArray();
    le.push(doc.newName(item.lineEnds[0]));
    le.push(doc.newName(item.lineEnds[1]));
    o.put("LE", le);
  }
  if (item.icon) o.put("Name", doc.newName(item.icon));
  if (item.cloudy) {
    const be = doc.newDictionary();
    be.put("S", doc.newName("C"));
    be.put("I", 1);
    o.put("BE", be);
  }
  if (item.type === "FreeText") a.setDefaultAppearance("Helv", item.fontSize ?? 12, (item.color ?? [0, 0, 0]) as mupdf.AnnotColor);
  a.update();
  page.update();
  page.destroy();
}
