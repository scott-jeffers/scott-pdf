// Reading and writing annotations (markup). Coordinates are PDF points
// relative to the top-left of the page as displayed, like everything else
// the engine hands to the interface.

import * as mupdf from "mupdf";
import { now } from "./clock";
import type { AnnotData, AnnotSpec, Pt, XfdfAnnot } from "./protocol";
import { readFormat } from "./measurefmt";
import { readLegendOptions } from "./legendlayout";

/** Annotation types ScottPDF can draw and edit. Others are listed but left alone. */
const EDITABLE = new Set(["Text", "FreeText", "Line", "Square", "Circle", "Polygon", "PolyLine", "Highlight", "Underline", "Squiggly", "StrikeOut", "Ink", "Stamp", "Caret", "FileAttachment", "Redact"]);

function origin(page: mupdf.PDFPage): Pt {
  const [x0, y0] = page.getBounds();
  return [x0, y0];
}

/**
 * A callout's leader line in page space ([tip, knee, box edge] or [tip, box edge]), or null.
 * Read from /CL ourselves: mupdf.js 1.28's getCalloutLine() reads the points at the wrong
 * offsets, so its second point is garbage and the third is lost.
 */
function calloutLine(page: mupdf.PDFPage, a: mupdf.PDFAnnotation): Pt[] | null {
  if (a.getType() !== "FreeText" || safe(() => a.getIntent(), "") !== "FreeTextCallout") return null;
  const cl = a.getObject().get("CL");
  if (!cl.isArray() || cl.length < 4) return null;
  const [m0, m1, m2, m3, m4, m5] = page.getTransform();
  const out: Pt[] = [];
  for (let i = 0; i + 1 < cl.length && out.length < 3; i += 2) {
    const x = cl.get(i).asNumber();
    const y = cl.get(i + 1).asNumber();
    out.push([m0 * x + m2 * y + m4, m1 * x + m3 * y + m5]);
  }
  return out;
}

/**
 * A callout's line after its box changes from `from` to `to`: the tip stays put, the end on
 * the box keeps its place on the box (a corner stays that corner, a side's middle stays that
 * side's middle), and the bend moves with the end so the step off the box keeps its shape.
 */
function refitLine(line: Pt[], [x0, y0, x1, y1]: number[], [u0, v0, u1, v1]: number[]): Pt[] {
  const [ex, ey] = line[line.length - 1];
  const fx = x1 > x0 ? Math.min(Math.max((ex - x0) / (x1 - x0), 0), 1) : 0;
  const fy = y1 > y0 ? Math.min(Math.max((ey - y0) / (y1 - y0), 0), 1) : 0;
  const end: Pt = [u0 + fx * (u1 - u0), v0 + fy * (v1 - v0)];
  if (line.length < 3) return [line[0], end];
  return [line[0], [line[1][0] + end[0] - ex, line[1][1] + end[1] - ey], end];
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
      rotatable: canRotate(a),
      ...measureInfo(a),
      ...(obj.get("SPDFLegend").isBoolean() ? { legend: readLegendOptions(obj.get("SPDFLegendOpts").isString() ? obj.get("SPDFLegendOpts").asString() : null) } : {}),
      ...(obj.get("SPDFHatch").isName() ? { hatch: obj.get("SPDFHatch").asName() as AnnotData["hatch"] } : {}),
      ...(a.getFlags() & 128 ? { locked: true } : {}),
      ...(obj.get("SPDFGroup").isString() ? { group: obj.get("SPDFGroup").asString() } : {}),
      state: obj.get("State").isString() ? obj.get("State").asString() : null,
    };
    if (a.hasQuadPoints()) data.quads = a.getQuadPoints().map((q) => q.map((v, i) => v - (i % 2 ? oy : ox)));
    if (a.hasVertices()) data.vertices = a.getVertices().map(rel);
    if (a.hasInkList()) data.ink = a.getInkList().map((s) => s.map(rel));
    if (a.hasLine()) data.line = a.getLine().map(rel) as [Pt, Pt];
    if (a.hasLineEndingStyles() && type !== "FreeText") {
      const ends = a.getLineEndingStyles();
      data.lineEnds = [ends.start, ends.end];
    }
    if (a.hasBorder()) {
      const dash = safe(() => (a.getBorderStyle() === "Dashed" ? (a.getBorderDashPattern() as number[]) : []), [] as number[]);
      if (dash.length) data.dash = dash;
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
      const cl = safe(() => calloutLine(page, a), null);
      if (cl) {
        data.callout = cl.map(rel);
        const [tx0, ty0, tx1, ty1] = a.getRect();
        data.textRect = { x: tx0 - ox, y: ty0 - oy, width: tx1 - tx0, height: ty1 - ty0 };
        if (obj.get("SPDFPinned").isBoolean()) data.calloutPinned = true;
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
  // A turned stamp resized by its corners keeps its turn and grows in proportion.
  const turned = stampTurn(a);
  if (turned && spec.rect) {
    const [x0, y0, x1, y1] = a.getRect();
    const k = Math.min(spec.rect.width / Math.max(1, x1 - x0), spec.rect.height / Math.max(1, y1 - y0));
    const o = a.getObject();
    o.put("SPDFW", o.get("SPDFW").asNumber() * k);
    o.put("SPDFH", o.get("SPDFH").asNumber() * k);
  }
  const abs = ([x, y]: Pt): Pt => [x + ox, y + oy];
  if (spec.contents !== undefined) a.setContents(spec.contents);
  if (spec.author !== undefined && spec.author) a.setAuthor(spec.author);
  if (spec.icon !== undefined && a.hasIcon()) a.setIcon(spec.icon);
  if (spec.quads) a.setQuadPoints(spec.quads.map((q) => q.map((v, i) => v + (i % 2 ? oy : ox)) as mupdf.Quad));
  if (spec.line) a.setLine(abs(spec.line[0]), abs(spec.line[1]));
  if (spec.lineEnds && a.hasLineEndingStyles()) a.setLineEndingStyles(spec.lineEnds[0] as mupdf.PDFAnnotationLineEndingStyle, spec.lineEnds[1] as mupdf.PDFAnnotationLineEndingStyle);
  if (spec.vertices) a.setVertices(spec.vertices.map(abs));
  if (spec.ink) a.setInkList(spec.ink.map((s) => s.map(abs)));
  if (spec.rect) {
    // MuPDF redraws a callout's line from scratch when its box changes (dropping the bend),
    // so keep the tip and bend where they were and the end on the box at its place on the box.
    const line = spec.callout ? null : safe(() => calloutLine(page, a), null);
    const was = a.getRect();
    const r = [spec.rect.x + ox, spec.rect.y + oy, spec.rect.x + ox + spec.rect.width, spec.rect.y + oy + spec.rect.height];
    a.setRect(r as mupdf.Rect);
    if (line) a.setCalloutLine(refitLine(line, was, r));
  }
  if (spec.color !== undefined && spec.type !== "FreeText") a.setColor(spec.color ?? []);
  if (spec.interior !== undefined && a.hasInteriorColor()) a.setInteriorColor(spec.interior ?? []);
  if (spec.opacity !== undefined) a.setOpacity(spec.opacity);
  if (spec.borderWidth !== undefined && a.hasBorder()) a.setBorderWidth(spec.borderWidth);
  if (spec.dash !== undefined && a.hasBorder()) {
    a.clearBorderDash();
    if (spec.dash?.length) {
      a.setBorderStyle("Dashed");
      for (const d of spec.dash) a.addBorderDashItem(d);
    } else a.setBorderStyle("Solid");
  }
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
    // A new callout gets the default look; moving its arrow later keeps whatever style it has.
    const fresh = safe(() => a.getIntent(), "") !== "FreeTextCallout";
    if (fresh) a.setIntent("FreeTextCallout");
    a.setCalloutLine(spec.callout.map(abs));
    if (fresh) {
      a.setCalloutStyle("OpenArrow");
      a.setBorderWidth(1);
    }
  }
  if (spec.replyTo !== undefined && spec.replyTo !== null) {
    a.getObject().put("IRT", doc.newIndirect(spec.replyTo));
  }
  if (spec.multiply !== undefined) {
    if (spec.multiply) a.getObject().put("SPDFMultiply", true);
    else a.getObject().delete("SPDFMultiply");
  }
  if (spec.hatch !== undefined) {
    if (spec.hatch) a.getObject().put("SPDFHatch", doc.newName(spec.hatch));
    else a.getObject().delete("SPDFHatch");
  }
  if (spec.locked !== undefined) a.setFlags(spec.locked ? a.getFlags() | 128 : a.getFlags() & ~128);
  if (spec.group !== undefined) {
    if (spec.group) a.getObject().put("SPDFGroup", doc.newString(spec.group));
    else a.getObject().delete("SPDFGroup");
  }
  if (spec.state !== undefined && spec.state !== null) {
    a.getObject().put("State", doc.newString(spec.state));
    a.getObject().put("StateModel", doc.newString("Review"));
  }
  if (spec.calloutPinned !== undefined) {
    if (spec.calloutPinned) a.getObject().put("SPDFPinned", true);
    else a.getObject().delete("SPDFPinned");
  }
  a.setModificationDate(now());
  if (a.getType() === "FreeText") updateText(doc, a);
  else a.update();
  // Text boxes and callouts wrap their text; make the box tall enough to show all of it.
  if (a.getType() === "FreeText" && (spec.contents !== undefined || spec.rect || spec.fontSize !== undefined || spec.font !== undefined)) fitText(doc, page, a);
  if (turned) applyStampTurn(page, a);
  else finishAppearance(doc, page, a);
}

const BASE14: Record<string, string> = { Helv: "Helvetica", TiRo: "Times-Roman", Cour: "Courier" };
const fonts: Record<string, mupdf.Font> = {};

/**
 * Redraw a text box. MuPDF only wraps text at spaces, so a word wider than the box (a long
 * part number, a URL, "yyyyyyyy…") ran out past its right edge. For the drawing only, such
 * words get line breaks where they reach the edge; the text itself (/Contents) stays as typed.
 */
function updateText(doc: mupdf.PDFDocument, a: mupdf.PDFAnnotation): void {
  const text = safe(() => a.getContents(), "");
  const broken = text ? safe(() => breakLongWords(a, text), text) : text;
  if (broken === text) {
    a.update();
    return;
  }
  a.setContents(broken);
  a.update();
  // Put the typed text back without redrawing (a raw write doesn't mark the markup changed).
  a.getObject().put("Contents", doc.newString(text));
}

function breakLongWords(a: mupdf.PDFAnnotation, text: string): string {
  const [x0, , x1] = a.getRect();
  const bw = safe(() => (a.hasBorder() ? a.getBorderWidth() : 0), 0);
  // A little narrower than MuPDF's own limit, so each piece surely fits on its line.
  const room = x1 - x0 - 2 * bw - 6;
  if (room <= 0) return text;
  const da = safe(() => a.getDefaultAppearance(), { font: "Helv", size: 12, color: [0] as mupdf.AnnotColor });
  const size = da.size || 12;
  const name = BASE14[da.font] ?? "Helvetica";
  const font = (fonts[name] ??= new mupdf.Font(name));
  const width = (ch: string) => font.advanceGlyph(font.encodeCharacter(ch.codePointAt(0)!)) * size;
  const breakWord = (word: string): string => {
    let out = "";
    let w = 0;
    for (const ch of word) {
      const cw = width(ch);
      if (w + cw > room && w > 0) {
        out += "\n";
        w = 0;
      }
      out += ch;
      w += cw;
    }
    return out;
  };
  return text
    .split("\n")
    .map((line) => line.split(" ").map((word) => (word.length > 1 ? breakWord(word) : word)).join(" "))
    .join("\n");
}

/**
 * Fit a text box's (or callout's) height to its wrapped text, as Bluebeam's auto-size does:
 * the width is whatever was set, and the box grows or shrinks from its top edge as text is
 * added or deleted. MuPDF wraps the text at the box's width but cuts off whatever falls below
 * its bottom edge, so we let MuPDF lay the text out in a very tall box, see where the last
 * line ends, and size the box to that.
 */
function fitText(doc: mupdf.PDFDocument, page: mupdf.PDFPage, a: mupdf.PDFAnnotation): void {
  const o = a.getObject();
  if (o.get("Rotate").isNumber() && o.get("Rotate").asNumber() % 360 !== 0) return;
  // Measurement labels are placed and sized by their measurement.
  if (o.get("IRT").isIndirect()) return;
  const text = safe(() => a.getContents(), "");
  if (!text.trim()) return;
  const [x0, y0, x1, y1] = a.getRect();
  const line = safe(() => calloutLine(page, a), null);
  const setBox = (bottom: number) => {
    a.setRect([x0, y0, x1, bottom]);
    // Changing the box redraws a callout's line without its bend: put it back.
    if (line) a.setCalloutLine(refitLine(line, [x0, y0, x1, y1], [x0, y0, x1, bottom]));
    updateText(doc, a);
  };
  setBox(y0 + 10000);
  let bottom = y0;
  const st = a.toDisplayList().toStructuredText("preserve-whitespace");
  for (const b of JSON.parse(st.asJSON()).blocks ?? []) for (const l of b.lines ?? []) bottom = Math.max(bottom, l.bbox.y + l.bbox.h);
  st.destroy?.();
  setBox(Math.max(y0 + 8, Math.ceil(bottom + 2)));
}

/** After MuPDF redraws a markup: put back what it doesn't know about (cutouts, turned stamps). */
export function finishAppearance(doc: mupdf.PDFDocument, page: mupdf.PDFPage, a: mupdf.PDFAnnotation): void {
  if (stampTurn(a)) applyStampTurn(page, a);
  else if (a.getObject().get("SPDFCutouts").isArray()) applyCutouts(doc, page, a);
  if (a.getObject().get("SPDFHatch").isName()) applyHatch(doc, page, a);
  if (a.getObject().get("SPDFMultiply").isBoolean()) applyMultiply(doc, a);
}

/** Make a markup's appearance multiply with the page (how a highlighter looks). */
function applyMultiply(doc: mupdf.PDFDocument, a: mupdf.PDFAnnotation): void {
  const ap = a.getObject().get("AP").get("N");
  if (!ap.isStream()) return;
  let res = ap.get("Resources");
  if (!res.isDictionary()) {
    ap.put("Resources", doc.newDictionary());
    res = ap.get("Resources");
  }
  let ext = res.get("ExtGState");
  if (!ext.isDictionary()) {
    res.put("ExtGState", doc.newDictionary());
    ext = res.get("ExtGState");
  }
  let any = false;
  ext.forEach((gs) => {
    const d = gs.resolve();
    if (d.isDictionary()) {
      d.put("BM", doc.newName("Multiply"));
      any = true;
    }
  });
  if (any) return;
  const gs = doc.newDictionary();
  gs.put("Type", doc.newName("ExtGState"));
  gs.put("BM", doc.newName("Multiply"));
  ext.put("SPDFMul", gs);
  ap.writeStream("/SPDFMul gs\n" + ap.readStream().asString());
}

/** Draw a hatch pattern inside a closed shape, on top of what MuPDF drew. */
function applyHatch(_doc: mupdf.PDFDocument, page: mupdf.PDFPage, a: mupdf.PDFAnnotation): void {
  const o = a.getObject();
  const type = a.getType();
  if (type !== "Square" && type !== "Circle" && type !== "Polygon") return;
  const ap = o.get("AP").get("N");
  if (!ap.isStream()) return;
  const pattern = o.get("SPDFHatch").asName();
  const f = (n: number) => String(Math.round(n * 1000) / 1000);
  const w = safe(() => a.getBorderWidth(), 1);
  const r = o.get("Rect");
  const [x0, y0, x1, y1] = [0, 1, 2, 3].map((i) => r.get(i).asNumber());
  const inset = w / 2;
  // The outline to clip to, in PDF space.
  let clip: string;
  if (type === "Polygon" && a.hasVertices()) {
    const inv = mupdf.Matrix.invert(page.getTransform());
    const pdf = ([x, y]: Pt): Pt => [inv[0] * x + inv[2] * y + inv[4], inv[1] * x + inv[3] * y + inv[5]];
    const ring = (pts: Pt[]) => pts.map((p, i) => `${pdf(p).map(f).join(" ")} ${i ? "l" : "m"}`).join(" ") + " h";
    clip = [a.getVertices() as Pt[], ...cutoutsOf(page, a)].map(ring).join(" ");
  } else if (type === "Circle") {
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const rx = (x1 - x0) / 2 - inset;
    const ry = (y1 - y0) / 2 - inset;
    const k = 0.5523;
    clip = `${f(cx + rx)} ${f(cy)} m ${f(cx + rx)} ${f(cy + ry * k)} ${f(cx + rx * k)} ${f(cy + ry)} ${f(cx)} ${f(cy + ry)} c ${f(cx - rx * k)} ${f(cy + ry)} ${f(cx - rx)} ${f(cy + ry * k)} ${f(cx - rx)} ${f(cy)} c ${f(cx - rx)} ${f(cy - ry * k)} ${f(cx - rx * k)} ${f(cy - ry)} ${f(cx)} ${f(cy - ry)} c ${f(cx + rx * k)} ${f(cy - ry)} ${f(cx + rx)} ${f(cy - ry * k)} ${f(cx + rx)} ${f(cy)} c h`;
  } else clip = `${f(x0 + inset)} ${f(y0 + inset)} ${f(x1 - x0 - 2 * inset)} ${f(y1 - y0 - 2 * inset)} re`;
  const gap = Math.max(4, Math.min(10, Math.min(x1 - x0, y1 - y0) / 6));
  const lines: string[] = [];
  const W = x1 - x0;
  const H = y1 - y0;
  const span = W + H;
  if (pattern === "horizontal" || pattern === "grid") for (let y = y0 + gap / 2; y < y1; y += gap) lines.push(`${f(x0)} ${f(y)} m ${f(x1)} ${f(y)} l`);
  if (pattern === "vertical" || pattern === "grid") for (let x = x0 + gap / 2; x < x1; x += gap) lines.push(`${f(x)} ${f(y0)} m ${f(x)} ${f(y1)} l`);
  if (pattern === "diagonal" || pattern === "crosshatch") for (let t = gap / 2; t < span; t += gap) lines.push(`${f(x0 + t - H)} ${f(y0)} m ${f(x0 + t)} ${f(y1)} l`);
  if (pattern === "back-diagonal" || pattern === "crosshatch") for (let t = gap / 2; t < span; t += gap) lines.push(`${f(x0 + t)} ${f(y0)} m ${f(x0 + t - H)} ${f(y1)} l`);
  let dots = "";
  if (pattern === "dots") {
    const s = 0.7;
    for (let y = y0 + gap / 2; y < y1; y += gap) for (let x = x0 + gap / 2 + ((Math.round((y - y0) / gap) % 2) * gap) / 2; x < x1; x += gap) dots += `${f(x - s)} ${f(y - s)} ${f(2 * s)} ${f(2 * s)} re `;
  }
  const c = (a.getColor() as number[]) ?? [0, 0, 0];
  const rgb = c.length >= 3 ? c.slice(0, 3).map(f).join(" ") : "0 0 0";
  const hatch = `\nq ${clip} W* n ${rgb} RG ${rgb} rg 0.6 w ${lines.length ? lines.join(" ") + " S" : ""} ${dots ? dots + "f" : ""} Q\n`;
  const old = ap.readStream().asString();
  // Keep the opacity MuPDF set up, if any, by drawing inside the same graphics state.
  ap.writeStream(old + hatch);
}

/** Holes cut out of an area measurement, in page (fitz) space. */
export function cutoutsOf(page: mupdf.PDFPage, a: mupdf.PDFAnnotation): Pt[][] {
  const arr = a.getObject().get("SPDFCutouts");
  if (!arr.isArray()) return [];
  const t = page.getTransform();
  const out: Pt[][] = [];
  for (let i = 0; i < arr.length; i++) {
    const h = arr.get(i);
    const pts: Pt[] = [];
    for (let k = 0; k + 1 < h.length; k += 2) {
      const x = h.get(k).asNumber();
      const y = h.get(k + 1).asNumber();
      pts.push([t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]]);
    }
    out.push(pts);
  }
  return out;
}

/** Store holes (page space) on an area, kept in PDF space so they survive page changes. */
export function setCutouts(doc: mupdf.PDFDocument, page: mupdf.PDFPage, a: mupdf.PDFAnnotation, holes: Pt[][]): void {
  const inv = mupdf.Matrix.invert(page.getTransform());
  const arr = doc.newArray();
  for (const h of holes) {
    const ha = doc.newArray();
    for (const [x, y] of h) {
      ha.push(inv[0] * x + inv[2] * y + inv[4]);
      ha.push(inv[1] * x + inv[3] * y + inv[5]);
    }
    arr.push(ha);
  }
  if (holes.length) a.getObject().put("SPDFCutouts", arr);
  else a.getObject().delete("SPDFCutouts");
}

/** Draw an area with its holes truly empty: one path, filled even-odd. */
function applyCutouts(d: mupdf.PDFDocument, page: mupdf.PDFPage, a: mupdf.PDFAnnotation): void {
  const o = a.getObject();
  const holes = cutoutsOf(page, a);
  if (!holes.length || !a.hasVertices()) return;
  const inv = mupdf.Matrix.invert(page.getTransform());
  const pdf = ([x, y]: Pt): Pt => [inv[0] * x + inv[2] * y + inv[4], inv[1] * x + inv[3] * y + inv[5]];
  const f = (n: number) => String(Math.round(n * 1000) / 1000);
  const ring = (pts: Pt[]) => pts.map((p, i) => `${pdf(p).map(f).join(" ")} ${i ? "l" : "m"}`).join(" ") + " h";
  const c = a.getColor() as number[];
  const ic = (safe(() => a.getInteriorColor(), []) as number[]) ?? [];
  const w = safe(() => a.getBorderWidth(), 1);
  const op = a.getOpacity();
  const rgb = (v: number[]) => (v.length >= 3 ? v.slice(0, 3).map(f).join(" ") : "0 0 0");
  const body = `q /SGS gs ${rgb(ic.length ? ic : c)} rg ${rgb(c)} RG ${f(w)} w ${ring(a.getVertices() as Pt[])} ${holes.map(ring).join(" ")} ${ic.length ? "B*" : "S"} Q`;
  const r = o.get("Rect");
  const rect = [0, 1, 2, 3].map((i) => r.get(i).asNumber());
  const gs = d.newDictionary();
  gs.put("Type", d.newName("ExtGState"));
  gs.put("ca", op);
  gs.put("CA", op);
  const res = d.newDictionary();
  const ext = d.newDictionary();
  ext.put("SGS", gs);
  res.put("ExtGState", ext);
  const dict = d.newDictionary();
  dict.put("Type", d.newName("XObject"));
  dict.put("Subtype", d.newName("Form"));
  dict.put("BBox", rect);
  dict.put("Resources", res);
  const stream = d.addStream(body, dict);
  const ap = d.newDictionary();
  ap.put("N", stream);
  o.put("AP", ap);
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
    moveAnnot(a, move.dx, move.dy, { doc, page });
    // Measurement labels and other attached text move along.
    for (const other of page.getAnnotations()) {
      const irt = other.getObject().get("IRT");
      if (other.getType() === "FreeText" && irt.isIndirect() && irt.asIndirect() === id) {
        moveAnnot(other, move.dx, move.dy);
        other.update();
      }
    }
  }
  // Reshaping (points moved, added or removed): attached labels keep their place
  // relative to the shape's middle, so a centred label stays centred.
  const reshaped = !move && (spec.vertices || spec.line);
  const before = reshaped ? middleOf(a) : null;
  applySpec(doc, a, page, { type: a.getType(), ...spec } as AnnotSpec);
  const after = reshaped ? middleOf(a) : null;
  if (before && after && (Math.abs(after[0] - before[0]) > 0.01 || Math.abs(after[1] - before[1]) > 0.01)) {
    for (const other of page.getAnnotations()) {
      const irt = other.getObject().get("IRT");
      if (other.getType() === "FreeText" && irt.isIndirect() && irt.asIndirect() === id) {
        moveAnnot(other, after[0] - before[0], after[1] - before[1]);
        other.update();
      }
    }
  }
  page.update();
  page.destroy();
}

/** The middle of a shape made of points (their average), in page space. */
function middleOf(a: mupdf.PDFAnnotation): [number, number] | null {
  try {
    const pts = (a.hasVertices() ? a.getVertices() : a.hasLine() ? a.getLine() : []) as [number, number][];
    if (!pts.length) return null;
    return [pts.reduce((t, p) => t + p[0], 0) / pts.length, pts.reduce((t, p) => t + p[1], 0) / pts.length];
  } catch {
    return null;
  }
}

// ---- Rotating markups -------------------------------------------------------------------

/** How far a stamp has been turned (degrees clockwise), kept in the PDF so later edits keep it. */
function stampTurn(a: mupdf.PDFAnnotation): number {
  if (a.getType() !== "Stamp") return 0;
  const v = a.getObject().get("SPDFRot");
  return v.isNumber() ? v.asNumber() : 0;
}

/**
 * Draw a stamp turned: its appearance is made at the stamp's own size, then the
 * appearance's matrix turns it and the box grows to hold it. Every PDF app shows it.
 */
function applyStampTurn(page: mupdf.PDFPage, a: mupdf.PDFAnnotation): void {
  const o = a.getObject();
  const deg = stampTurn(a);
  const W = o.get("SPDFW").asNumber();
  const H = o.get("SPDFH").asNumber();
  const [x0, y0, x1, y1] = a.getRect();
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  a.setRect([cx - W / 2, cy - H / 2, cx + W / 2, cy + H / 2]);
  a.update();
  if (!deg) return;
  const r = (deg * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const ap = o.get("AP").get("N");
  // PDF space has y up, so a clockwise turn on screen is a negative angle there.
  if (ap.isStream()) ap.put("Matrix", [cos, -sin, sin, cos, 0, 0]);
  const bw = Math.abs(W * cos) + Math.abs(H * sin);
  const bh = Math.abs(W * sin) + Math.abs(H * cos);
  // Write the box directly (in PDF space), so the turned appearance isn't redrawn.
  const inv = mupdf.Matrix.invert(page.getTransform());
  const tp = ([x, y]: Pt): Pt => [inv[0] * x + inv[2] * y + inv[4], inv[1] * x + inv[3] * y + inv[5]];
  const p0 = tp([cx - bw / 2, cy - bh / 2]);
  const p1 = tp([cx + bw / 2, cy + bh / 2]);
  o.put("Rect", [Math.min(p0[0], p1[0]), Math.min(p0[1], p1[1]), Math.max(p0[0], p1[0]), Math.max(p0[1], p1[1])]);
}

const turnPoint = ([x, y]: Pt, [cx, cy]: Pt, deg: number): Pt => {
  const r = (deg * Math.PI) / 180;
  const dx = x - cx;
  const dy = y - cy;
  return [cx + dx * Math.cos(r) - dy * Math.sin(r), cy + dx * Math.sin(r) + dy * Math.cos(r)];
};

function measureInfo(a: mupdf.PDFAnnotation): { measure?: AnnotData["measure"] } {
  const o = a.getObject();
  const m = o.get("SPDFMeasure");
  if (!m.isArray() || m.length < 3) return {};
  const t = o.get("SPDFLabel");
  const num = (k: string) => (o.get(k).isNumber() ? o.get(k).asNumber() : undefined);
  const cut = o.get("SPDFCutouts");
  return {
    measure: {
      kind: m.get(2).asString(),
      template: t.isString() ? t.asString() : "{value}",
      format: readFormat(o.get("SPDFLabelFmt").isString() ? o.get("SPDFLabelFmt").asString() : null) ?? undefined,
      value: m.get(0).asNumber(),
      unit: m.get(1).asString(),
      depth: num("SPDFDepth"),
      slope: num("SPDFSlope"),
      slopeText: o.get("SPDFSlopeText").isString() ? o.get("SPDFSlopeText").asString() : undefined,
      cutouts: cut.isArray() ? cut.length : undefined,
      subject: o.get("Subj").isString() && o.get("Subj").asString() !== "Measurement" ? o.get("Subj").asString() : undefined,
      cost: num("SPDFCost"),
    },
  };
}

export function canRotate(a: mupdf.PDFAnnotation): boolean {
  const t = a.getType();
  if (a.getObject().get("SPDFCutouts").isArray()) return false;
  if (t === "FreeText") return safe(() => a.getIntent(), "") !== "FreeTextCallout";
  return ["Line", "PolyLine", "Polygon", "Ink", "Square", "Circle", "Stamp"].includes(t);
}

/**
 * Turn markups clockwise by `deg`: one by one about their own centres, or several
 * together about their shared centre. Returns how many couldn't turn that far
 * (text boxes turn in quarter turns only).
 */
export function rotateAnnots(doc: mupdf.PDFDocument, items: { page: number; id: number }[], deg: number): number {
  let skipped = 0;
  const byPage = new Map<number, number[]>();
  for (const { page, id } of items) byPage.set(page, [...(byPage.get(page) ?? []), id]);
  const quarter = ((Math.round(deg) % 360) + 360) % 90 === 0;
  for (const [index, ids] of byPage) {
    const page = doc.loadPage(index);
    const all = page.getAnnotations();
    const chosen = ids.map((id) => all.find((x) => annotId(x) === id)).filter((x): x is mupdf.PDFAnnotation => !!x && canRotate(x));
    // Lines and drawings have no box of their own: use what they cover.
    const box = (a: mupdf.PDFAnnotation): mupdf.Rect => (a.hasRect() ? a.getRect() : a.getBounds());
    const centre = (a: mupdf.PDFAnnotation): Pt => {
      const [x0, y0, x1, y1] = box(a);
      return [(x0 + x1) / 2, (y0 + y1) / 2];
    };
    // Several together turn about the middle of them all.
    let pivot: Pt | null = null;
    if (chosen.length > 1) {
      const rects = chosen.map(box);
      pivot = [(Math.min(...rects.map((r) => r[0])) + Math.max(...rects.map((r) => r[2]))) / 2, (Math.min(...rects.map((r) => r[1])) + Math.max(...rects.map((r) => r[3]))) / 2];
    }
    for (const a of chosen) {
      const type = a.getType();
      if (type === "FreeText" && !quarter) {
        skipped++;
        continue;
      }
      const own = centre(a);
      const c = pivot ?? own;
      // Box-shaped markups move their centre around the pivot, then turn in place.
      const moveCentre = () => {
        if (!pivot) return;
        const [nx, ny] = turnPoint(own, pivot, deg);
        moveAnnot(a, nx - own[0], ny - own[1]);
      };
      const turnLabels = (from: Pt) => {
        // A measurement's label goes round with its line, staying upright.
        for (const other of all) {
          const irt = other.getObject().get("IRT");
          if (other.getType() === "FreeText" && irt.isIndirect() && irt.asIndirect() === annotId(a)) {
            const lc = centre(other);
            const [nx, ny] = turnPoint(lc, from, deg);
            moveAnnot(other, nx - lc[0], ny - lc[1]);
            other.update();
          }
        }
      };
      if (type === "Line") {
        const [p, q] = a.getLine();
        a.setLine(turnPoint(p, c, deg), turnPoint(q, c, deg));
        turnLabels(c);
      } else if (type === "PolyLine" || type === "Polygon") {
        a.setVertices(a.getVertices().map((v) => turnPoint(v, c, deg)));
        turnLabels(c);
      } else if (type === "Ink") {
        a.setInkList(a.getInkList().map((s) => s.map((v) => turnPoint(v, c, deg))));
      } else if (type === "Square" || type === "Circle") {
        moveCentre();
        const [x0, y0, x1, y1] = a.getRect();
        const [cx, cy] = centre(a);
        if (quarter) {
          // A quarter turn swaps width and height; the shape stays a rectangle or ellipse.
          if (((Math.round(deg) % 180) + 180) % 180 === 90) {
            const w = x1 - x0;
            const h = y1 - y0;
            a.setRect([cx - h / 2, cy - w / 2, cx + h / 2, cy + w / 2]);
          }
        } else {
          // Any other angle: the same shape as a polygon, with its colours, comment and replies.
          const pts: Pt[] =
            type === "Square"
              ? [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
              : Array.from({ length: 64 }, (_, i) => {
                  const t = (i / 64) * Math.PI * 2;
                  return [cx + ((x1 - x0) / 2) * Math.cos(t), cy + ((y1 - y0) / 2) * Math.sin(t)] as Pt;
                });
          const poly = page.createAnnotation("Polygon");
          poly.setVertices(pts.map((p) => turnPoint(p, [cx, cy], deg)));
          const src = a.getObject();
          const dst = poly.getObject();
          for (const key of ["C", "IC", "CA", "BS", "BE", "Contents", "T", "CreationDate", "NM", "Subj", "Measure", "RC"]) {
            const v = src.get(key);
            if (!v.isNull()) dst.put(key, v);
          }
          poly.setModificationDate(now());
          poly.update();
          for (const other of all) {
            const irt = other.getObject().get("IRT");
            if (irt.isIndirect() && irt.asIndirect() === annotId(a)) other.getObject().put("IRT", poly.getObject());
          }
          page.deleteAnnotation(a);
          continue;
        }
      } else if (type === "FreeText") {
        moveCentre();
        const o = a.getObject();
        const cur = o.get("Rotate").isNumber() ? o.get("Rotate").asNumber() : 0;
        // PDF's Rotate turns text counter-clockwise; ours turns clockwise.
        o.put("Rotate", (((cur - Math.round(deg)) % 360) + 360) % 360);
        if (((Math.round(deg) % 180) + 180) % 180 === 90) {
          const [x0, y0, x1, y1] = a.getRect();
          const [cx, cy] = centre(a);
          a.setRect([cx - (y1 - y0) / 2, cy - (x1 - x0) / 2, cx + (y1 - y0) / 2, cy + (x1 - x0) / 2]);
        }
      } else if (type === "Stamp") {
        moveCentre();
        const o = a.getObject();
        if (!o.get("SPDFW").isNumber()) {
          const [x0, y0, x1, y1] = a.getRect();
          o.put("SPDFW", x1 - x0);
          o.put("SPDFH", y1 - y0);
        }
        o.put("SPDFRot", (((stampTurn(a) + deg) % 360) + 360) % 360);
        a.setModificationDate(now());
        applyStampTurn(page, a);
        continue;
      }
      a.setModificationDate(now());
      a.update();
    }
    page.update();
    page.destroy();
  }
  return skipped;
}

function moveAnnot(a: mupdf.PDFAnnotation, dx: number, dy: number, place?: { doc: mupdf.PDFDocument; page: mupdf.PDFPage }): void {
  const shift = ([x, y]: Pt): Pt => [x + dx, y + dy];
  // Read before the box moves: MuPDF redraws the line (without its bend) when the box changes.
  const callout = place ? safe(() => calloutLine(place.page, a), null) : null;
  if (place && a.getObject().get("SPDFCutouts").isArray()) setCutouts(place.doc, place.page, a, cutoutsOf(place.page, a).map((h) => h.map(shift)));
  if (a.hasQuadPoints()) a.setQuadPoints(a.getQuadPoints().map((q) => q.map((v, i) => v + (i % 2 ? dy : dx)) as mupdf.Quad));
  if (a.hasVertices()) a.setVertices(a.getVertices().map(shift));
  if (a.hasInkList()) a.setInkList(a.getInkList().map((s) => s.map(shift)));
  if (a.hasLine()) {
    const [p, q] = a.getLine();
    a.setLine(shift(p), shift(q));
  }
  if (a.hasRect()) {
    const [x0, y0, x1, y1] = a.getRect();
    a.setRect([x0 + dx, y0 + dy, x1 + dx, y1 + dy]);
  }
  if (callout) a.setCalloutLine(callout.map(shift));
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
