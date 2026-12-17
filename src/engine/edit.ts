// Document-changing operations. Each function changes a PDFDocument in place;
// the worker wraps every call in a journal operation so it can be undone.

import * as mupdf from "mupdf";
import { now } from "./clock";
import type { AnnotSpec, EditOp, Metadata, PageScale, Permission, Viewport, Pt, RGB, SaveOptions, StampSpec } from "./protocol";
import { addLegend, readSpaces, refreshLegends, updateLegend, writeSpaces } from "./legend";
import { customLabels as readLabels, linkSheets, writeLabels } from "./sheets";
import { DEFAULT_SCALE, measureOf, readFormat, scaleAt, type LabelFormat, type MeasureExtras, type MeasureKind } from "./measurefmt";
import { boxAround, buildTemplate, labelSpot, labelText, layoutLabel, parseTemplate } from "./measurelabel";
import { addAnnot, cutoutsOf, deleteAnnots, finishAppearance, reorderAnnot, importAnnot, rotateAnnots, setCutouts, updateAnnot } from "./annots";
import { compareDocs } from "./compare";
import { setAccessibilityBasics } from "./reports";
import { findReplace, makePdfa, searchRegex } from "./convert";
import { replaceBlock, replaceLine, writeParagraph, type TextWriter } from "./textedit";
import { addFields, copyAnnotsWithin, copyPageAnnots, rearrangeKeepingForm } from "./pagecopy";
import { countRecoverable, flatten, unflatten } from "./unflatten";
import { addAttachment, addLink, deleteLink, detectFields, imageRectFor, placeImage, removeImages, setLayers, flattenLayers } from "./extras";
import { addField, applyRedactions, deleteField, fillForm, markRedactions, resetForm, sanitize, setField, updateField, recalculate } from "./forms";
import { wordsToAdd } from "./ocrprep";

type Rect = [number, number, number, number];

// ---- Page boxes -------------------------------------------------------------

function pageObject(doc: mupdf.PDFDocument, index: number): mupdf.PDFObject {
  return doc.findPage(index);
}

function readRect(obj: mupdf.PDFObject): Rect | null {
  if (!obj || obj.isNull() || !obj.isArray() || obj.length < 4) return null;
  const r = [0, 1, 2, 3].map((i) => obj.get(i).asNumber());
  return [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];
}

function mediaBox(page: mupdf.PDFObject): Rect {
  return readRect(page.getInheritable("MediaBox")) ?? [0, 0, 612, 792];
}

/** The visible area of the page in PDF user space (CropBox clipped to MediaBox). */
function visibleBox(page: mupdf.PDFObject): Rect {
  const media = mediaBox(page);
  const crop = readRect(page.getInheritable("CropBox"));
  if (!crop) return media;
  return [Math.max(media[0], crop[0]), Math.max(media[1], crop[1]), Math.min(media[2], crop[2]), Math.min(media[3], crop[3])];
}

function rotation(page: mupdf.PDFObject): number {
  const r = page.getInheritable("Rotate");
  const deg = r && r.isNumber() ? r.asNumber() : 0;
  return (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
}

function rectArray(doc: mupdf.PDFDocument, r: Rect): mupdf.PDFObject {
  const arr = doc.newArray();
  for (const v of r) arr.push(Math.round(v * 1000) / 1000);
  return arr;
}

// ---- Operations -------------------------------------------------------------

/** The id of the annotation or field the last add created. */
export let lastCreatedId: number | undefined;
/** A count reported by the last operation (matches marked, fields filled…). */
export let lastCount: number | undefined;
/** A structured report from the last operation (compare). */
export let lastReport: unknown;

const ANNOT_NAMES: Record<string, string> = {
  Text: "note", FreeText: "text box", Line: "line", Square: "rectangle", Circle: "ellipse", Polygon: "polygon",
  PolyLine: "polyline", Highlight: "highlight", Underline: "underline", StrikeOut: "strikeout", Squiggly: "squiggly underline",
  Ink: "drawing", Stamp: "stamp",
};

/** What to call a new markup in Undo: callouts, arrows and clouds by their own names. */
function specName(s: AnnotSpec): string {
  if (s.type === "FreeText" && s.callout?.length) return "callout";
  if (s.type === "Line" && s.lineEnds?.some((e) => /Arrow/.test(e))) return "arrow";
  if (s.cloudy) return "cloud";
  return ANNOT_NAMES[s.type] ?? "markup";
}

export function applyEdit(doc: mupdf.PDFDocument, op: EditOp): string {
  const label = applyOp(doc, op);
  // Legends show what's on their page, so they follow every change.
  refreshLegends(doc);
  return label;
}

function applyOp(doc: mupdf.PDFDocument, op: EditOp): string {
  docRef = doc;
  lastCreatedId = undefined;
  lastCount = undefined;
  lastReport = undefined;
  switch (op.op) {
    case "text-replace": {
      replaceLine(doc, op.page, op.run, op.text, textWriter(doc));
      return "Edit text";
    }
    case "text-block-replace": {
      const r = replaceBlock(doc, op.page, op.block, op.text, textWriter(doc));
      lastReport = r;
      return "Edit text";
    }
    case "text-add": {
      if (op.match) {
        const r = writeParagraph(
          doc,
          op.page,
          op.text,
          { x: op.x, width: Infinity, firstBaseline: op.baseline, lineGap: op.size * 1.2, align: "left", wrap: false },
          { size: op.size, color: op.color, ...op.match },
          textWriter(doc),
        );
        lastReport = r;
      } else addPageText(doc, op.page, op.x, op.baseline, op.text, op.font, op.size, op.color);
      return "Add text";
    }
    case "outline-set": {
      const it = doc.outlineIterator();
      let guard = 0;
      while (it.item() && guard++ < 100000) it.delete();
      const insertAll = (items: typeof op.items) => {
        for (const item of items) {
          it.insert({ title: item.title, uri: `#page=${item.page + 1}`, open: true });
          if (item.children.length) {
            it.prev();
            it.down();
            insertAll(item.children);
            it.up();
            it.next();
          }
        }
      };
      insertAll(op.items);
      return "Edit bookmarks";
    }
    case "find-replace": {
      const pages = op.pages ?? [...Array(doc.countPages()).keys()];
      lastCount = findReplace(doc, pages, searchRegex(op.find, op.matchCase, op.wholeWord), op.replace, (d, i, run, text) => replaceLine(d, i, run, text, textWriter(doc)));
      if (!lastCount) throw new Error(`“${op.find}” wasn't found.`);
      return "Replace text";
    }
    case "link-add":
      addLink(doc, op.page, op.rect, op.uri, op.target);
      return "Add link";
    case "link-delete":
      deleteLink(doc, op.page, op.index);
      return "Delete link";
    case "attachment-add":
      addAttachment(doc, op.name, op.mime, op.data);
      return "Attach file";
    case "attachment-delete":
      doc.deleteEmbeddedFile(op.name);
      return "Remove attachment";
    case "layers":
      setLayers(doc, op.visible);
      return "Change layers";
    case "layers-flatten":
      lastCount = flattenLayers(doc);
      return "Flatten layers";
    case "image-delete":
      removeImages(doc, op.page, op.rect);
      return "Delete image";
    case "image-place":
      if (op.replace) removeImages(doc, op.page, op.replace);
      placeImage(doc, op.page, op.rect, op.data, op.opacity, imageHelpers);
      return op.replace ? "Move image" : "Add image";
    case "image-stamp": {
      for (const i of op.pages) {
        const page = doc.loadPage(i);
        const [x0, y0, x1, y1] = page.getBounds();
        page.destroy();
        const rect = imageRectFor(x1 - x0, y1 - y0, op.imgWidth, op.imgHeight, op.scale, op.position, 36);
        placeImage(doc, i, rect, op.data, op.opacity, imageHelpers);
      }
      return "Add image watermark";
    }
    case "detect-fields": {
      let n = 0;
      for (const i of op.pages) for (const f of detectFields(doc, i)) {
        addField(doc, i, { kind: f.kind, rect: f.rect });
        n++;
      }
      lastCount = n;
      if (!n) throw new Error("No fill-in lines or boxes were found.");
      return "Detect form fields";
    }
    case "a11y-basics":
      setAccessibilityBasics(doc, op.lang, op.title);
      return "Set language and title";
    case "pdfa": {
      lastReport = makePdfa(doc);
      return "Convert to PDF/A";
    }
    case "ocr-text": {
      lastCount = 0;
      let alreadyText = 0;
      for (const p of op.pages) {
        const { words, alreadyText: had } = wordsToAdd(doc, p.page, p.words);
        if (words.length) addInvisibleText(doc, p.page, words);
        lastCount += words.length;
        alreadyText += had;
      }
      lastReport = { alreadyText };
      return "Recognize text";
    }
    case "compare": {
      const other = openPdf(op.data, op.password);
      const report = compareDocs(doc, other, op.color);
      other.destroy();
      lastReport = report;
      lastCount = report.regions;
      if (!report.regions) {
        const extra = report.pagesOnlyHere || report.pagesOnlyThere ? " (apart from the page count)" : "";
        throw new Error(`No differences found in the ${report.pagesCompared} pages compared${extra}.`);
      }
      return "Compare versions";
    }
    case "field-set":
      setField(doc, op.page, op.id, op.value);
      recalculate(doc);
      return "Fill form field";
    case "field-add":
      lastCreatedId = addField(doc, op.page, op.field);
      return "Add form field";
    case "field-update":
      updateField(doc, op.page, op.id, op.field);
      recalculate(doc);
      return op.field.rect && Object.keys(op.field).length === 1 ? "Move form field" : "Edit form field";
    case "field-delete":
      deleteField(doc, op.page, op.id);
      recalculate(doc);
      return "Delete form field";
    case "form-fill":
      lastCount = fillForm(doc, op.values);
      recalculate(doc);
      return "Import form data";
    case "form-reset":
      resetForm(doc);
      recalculate(doc);
      return "Clear form";
    case "redact-mark":
      lastCount = markRedactions(doc, op.search);
      if (!lastCount) throw new Error("Nothing matched, so nothing was marked.");
      return "Mark for redaction";
    case "redact-apply":
      lastCount = applyRedactions(doc, op.blackBoxes);
      if (!lastCount) throw new Error("There are no marked redactions to apply.");
      return "Apply redactions";
    case "set-scale":
      for (const i of op.pages) {
        const page = pageObject(doc, i);
        if (!op.scale) page.delete("SPDFScale");
        else {
          const arr = doc.newArray();
          arr.push(op.scale.unitsPerPoint);
          arr.push(doc.newString(op.scale.unit));
          arr.push(doc.newString(op.scale.label));
          page.put("SPDFScale", arr);
        }
      }
      refreshMeasurements(doc, op.pages);
      return op.scale ? "Set scale" : "Remove scale";
    case "slip-sheet": {
      const src = openPdf(op.data);
      const labels = readLabels(doc);
      const map = doc.newGraftMap();
      for (const { target, source } of op.pairs) {
        if (source < 0 || source >= src.countPages() || target < 0 || target >= doc.countPages()) continue;
        map.graftPage(target, src, source);
        // The new drawing's own links come with it.
        copyPageAnnots(map, src, source, doc, target, new Map([[source, target]]));
        const fresh = doc.findPage(target);
        const old = doc.findPage(target + 1);
        // Markups move to the new page; links and form fields belong to the old drawing.
        const annots = old.get("Annots");
        const keep = doc.newArray();
        if (annots.isArray()) {
          annots.forEach((ref) => {
            const o = ref.resolve();
            const type = o.get("Subtype").isName() ? o.get("Subtype").asName() : "";
            if (type === "Link" || type === "Widget") return;
            o.put("P", fresh);
            keep.push(ref);
          });
        }
        const had = fresh.get("Annots");
        if (had.isArray()) had.forEach((ref) => {
          const t = ref.resolve().get("Subtype");
          if (!(t.isName() && t.asName() === "Widget")) keep.push(ref);
        });
        if (keep.length) fresh.put("Annots", keep);
        for (const k of ["SPDFScale", "SPDFViewports"]) if (!old.get(k).isNull()) fresh.put(k, old.get(k));
        doc.deletePage(target + 1);
      }
      src.destroy();
      if (labels) writeLabels(doc, labels);
      lastCount = op.pairs.length;
      return op.pairs.length === 1 ? "Slip sheet" : "Slip sheets";
    }
    case "space-add":
    case "space-update":
    case "space-delete": {
      const page = pageObject(doc, op.page);
      const list = readSpaces(page);
      if (op.op === "space-add") list.push(op.space);
      else if (!list[op.index]) throw new Error("That space no longer exists.");
      else if (op.op === "space-update") list[op.index] = op.space;
      else list.splice(op.index, 1);
      writeSpaces(doc, page, list);
      return op.op === "space-add" ? "Add space" : op.op === "space-update" ? "Change space" : "Delete space";
    }
    case "legend-add":
      lastCreatedId = addLegend(doc, op.page, op.at, op.title);
      return "Add legend";
    case "legend-update":
      updateLegend(doc, op.page, op.id, op.title, op.options, op.at);
      return op.at ? "Resize legend" : "Edit legend";
    case "page-labels":
      writeLabels(doc, op.labels);
      return "Name sheets";
    case "link-sheets":
      lastCount = linkSheets(doc, op.sheets, op.external);
      if (!lastCount) throw new Error("No references to other sheets were found to link.");
      return "Link sheets";
    case "viewport-add":
    case "viewport-update":
    case "viewport-delete": {
      const page = pageObject(doc, op.page);
      const list = readViewports(page);
      if (op.op === "viewport-add") list.push(op.viewport);
      else if (!list[op.index]) throw new Error("That viewport no longer exists.");
      else if (op.op === "viewport-update") list[op.index] = op.viewport;
      else list.splice(op.index, 1);
      writeViewports(doc, page, list);
      refreshMeasurements(doc, [op.page]);
      return op.op === "viewport-add" ? "Add viewport" : op.op === "viewport-update" ? "Change viewport" : "Delete viewport";
    }
    case "measure-meta": {
      const byPage = new Map<number, number[]>();
      for (const it of op.items) byPage.set(it.page, [...(byPage.get(it.page) ?? []), it.id]);
      let n = 0;
      for (const [index, ids] of byPage) {
        const page = doc.loadPage(index);
        for (const a of page.getAnnotations()) {
          const o = a.getObject();
          if (!o.isIndirect() || !ids.includes(o.asIndirect())) continue;
          if (op.subject !== undefined) o.put("Subj", doc.newString(op.subject || "Measurement"));
          if (op.cost !== undefined) {
            if (op.cost && op.cost > 0) o.put("SPDFCost", op.cost);
            else o.delete("SPDFCost");
          }
          if (op.color) {
            a.setColor(op.color);
            if (a.hasInteriorColor() && a.getInteriorColor().length) a.setInteriorColor(op.color);
            a.update();
            finishAppearance(doc, page, a);
          }
          n++;
        }
      }
      lastCount = n;
      return op.subject !== undefined ? "Change takeoff item" : "Set unit cost";
    }
    case "measure-props": {
      const page = doc.loadPage(op.page);
      const a = page.getAnnotations().find((x) => x.getObject().isIndirect() && x.getObject().asIndirect() === op.id);
      if (!a) throw new Error("That measurement no longer exists.");
      const o = a.getObject();
      const put = (k: string, v: number | string | null) => (v === null || v === "" ? o.delete(k) : o.put(k, typeof v === "string" ? doc.newString(v) : v));
      put("SPDFDepth", op.depth && op.depth > 0 ? op.depth : null);
      put("SPDFSlope", op.slope && op.slope > 1 ? op.slope : null);
      put("SPDFSlopeText", op.slope && op.slope > 1 ? op.slopeText : null);
      // An area with a depth is a volume, and back again without one.
      const m = o.get("SPDFMeasure");
      if (m.isArray() && m.length >= 3) {
        const kind = m.get(2).asString();
        if (kind === "area" && op.depth) m.put(2, doc.newString("volume"));
        if (kind === "volume" && !op.depth) m.put(2, doc.newString("area"));
      }
      page.destroy();
      refreshMeasurements(doc, [op.page], op.id);
      return "Measurement properties";
    }
    case "measure-cutout": {
      const page = doc.loadPage(op.page);
      const a = page.getAnnotations().find((x) => x.getObject().isIndirect() && x.getObject().asIndirect() === op.id);
      if (!a) throw new Error("That area no longer exists.");
      const [ox, oy] = page.getBounds();
      setCutouts(doc, page, a, [...cutoutsOf(page, a), op.points.map(([x, y]) => [x + ox, y + oy] as Pt)]);
      page.destroy();
      refreshMeasurements(doc, [op.page], op.id);
      return "Cut out of area";
    }
    case "measure-kind": {
      const page = doc.loadPage(op.page);
      const [ox, oy] = page.getBounds();
      const a = page.getAnnotations().find((x) => x.getObject().isIndirect() && x.getObject().asIndirect() === op.id);
      if (!a) throw new Error("That measurement no longer exists.");
      const o = a.getObject();
      const m = o.get("SPDFMeasure");
      const from = m.isArray() && m.length >= 3 ? m.get(2).asString() : "";
      let pts = (measurePoints(a, from) ?? []).map(([x, y]) => [x - ox, y - oy] as Pt);
      if (!["area", "volume", "perimeter", "distance"].includes(from) || pts.length < 2) throw new Error("This measurement can't be switched.");
      const same = (p: Pt, q: Pt) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.01;
      const wasClosed = from === "area" || from === "volume";
      // A perimeter of a closed shape goes all the way round; an area drops the closing point again.
      if (op.kind === "perimeter" && wasClosed && pts.length > 2) pts = [...pts, pts[0]];
      if (op.kind === "area" && !wasClosed && pts.length > 3 && same(pts[0], pts[pts.length - 1])) pts = pts.slice(0, -1);
      if (op.kind === "area" && pts.length < 3) throw new Error("An area needs at least three corners.");
      if (op.kind === "distance" && pts.length !== 2) throw new Error("A length is a single straight line.");
      const str = (k: string) => (o.get(k).isString() ? o.get(k).asString() : undefined);
      const num = (k: string) => (o.get(k).isNumber() ? o.get(k).asNumber() : undefined);
      const subj = str("Subj");
      const fmtJson = str("SPDFLabelFmt");
      const { name } = parseTemplate(from, str("SPDFLabel") ?? "{value}");
      const color = (a.getColor() as RGB).length ? (a.getColor() as RGB) : ([0, 0, 0] as RGB);
      const author = a.getAuthor();
      const width = a.getBorderWidth() || 1;
      page.destroy();
      deleteAnnots(doc, [{ page: op.page, id: op.id }]);
      lastCreatedId = addMeasurement(doc, {
        op: "measure",
        page: op.page,
        kind: op.kind,
        points: pts,
        label: "",
        color,
        width,
        author: author || undefined,
        subject: subj && subj !== "Measurement" ? subj : undefined,
        cost: num("SPDFCost"),
        slope: op.kind === "area" ? num("SPDFSlope") : undefined,
        slopeText: op.kind === "area" ? str("SPDFSlopeText") : undefined,
        template: buildTemplate(op.kind, "value", name, ""),
        format: fmtJson ? readFormat(fmtJson) ?? undefined : undefined,
      });
      return `Measure as ${op.kind === "distance" ? "length" : op.kind}`;
    }
    case "measure-label": {
      const page = doc.loadPage(op.page);
      const a = page.getAnnotations().find((x) => x.getObject().isIndirect() && x.getObject().asIndirect() === op.id);
      page.destroy();
      if (!a) throw new Error("That measurement no longer exists.");
      a.getObject().put("SPDFLabel", doc.newString(op.template));
      if (op.format) a.getObject().put("SPDFLabelFmt", doc.newString(JSON.stringify(op.format)));
      refreshMeasurements(doc, [op.page], op.id);
      return "Edit label";
    }
    case "annot-add-batch":
      for (const it of op.items) lastCreatedId = addAnnot(doc, it.page, it.spec);
      lastCount = op.items.length;
      return op.label;
    case "measure-batch":
      for (const it of op.items) lastCreatedId = addMeasurement(doc, { op: "measure", ...it });
      lastCount = op.items.length;
      return op.label;
    case "annot-add-many":
      for (const spec of op.specs) lastCreatedId = addAnnot(doc, op.page, spec);
      lastCount = op.specs.length;
      return op.label ?? "Add markups";
    case "measure":
      lastCreatedId = addMeasurement(doc, op);
      return op.kind === "count" ? "Count" : `Measure ${op.kind}`;
    case "sanitize":
      lastCount = sanitize(doc, op.options).length;
      return "Sanitize document";
    case "annot-add": {
      lastCreatedId = addAnnot(doc, op.page, op.spec);
      return op.spec.replyTo ? "Add reply" : `Add ${op.spec.kindLabel ?? specName(op.spec)}`;
    }
    case "annot-update": {
      updateAnnot(doc, op.page, op.id, op.spec, op.move);
      // A reshaped measurement measures again.
      if (op.spec.line || op.spec.vertices || op.spec.rect) refreshMeasurements(doc, [op.page], op.id);
      if (op.move) return "Move markup";
      const keys = Object.keys(op.spec);
      return keys.length === 1 && (keys[0] === "vertices" || keys[0] === "line") ? "Reshape markup" : "Edit markup";
    }
    case "annot-update-many": {
      for (const it of op.items) {
        updateAnnot(doc, it.page, it.id, it.spec, it.move);
        if (it.spec.line || it.spec.vertices || it.spec.rect) refreshMeasurements(doc, [it.page], it.id);
      }
      const n = op.items.length;
      const what = n === 1 ? "markup" : `${n} markups`;
      const keys = new Set(op.items.flatMap((it) => Object.keys(it.spec)));
      if (op.items.every((it) => it.move)) return `Move ${what}`;
      if (keys.size === 1 && keys.has("hatch")) return n === 1 ? "Fill pattern" : `Fill pattern on ${n} markups`;
      if (keys.size === 1 && keys.has("locked")) return op.items.every((it) => it.spec.locked) ? `Lock ${what}` : `Unlock ${what}`;
      if (keys.size === 1 && keys.has("group")) return op.items.every((it) => it.spec.group) ? `Group ${what}` : `Ungroup ${what}`;
      return `Edit ${what}`;
    }
    case "annot-order-many": {
      for (const it of op.items) reorderAnnot(doc, it.page, it.id, op.to);
      return op.to === "front" ? "Bring markups to front" : "Send markups to back";
    }
    case "annot-order": {
      reorderAnnot(doc, op.page, op.id, op.to);
      return op.to === "front" ? "Bring markup to front" : "Send markup to back";
    }
    case "annot-rotate": {
      lastCount = rotateAnnots(doc, op.items, op.degrees);
      return op.items.length > 1 ? "Rotate markups" : "Rotate markup";
    }
    case "annot-delete": {
      deleteAnnots(doc, op.items);
      return op.items.length > 1 ? `Delete ${op.items.length} markups` : "Delete markup";
    }
    case "annot-import": {
      for (const item of op.items) importAnnot(doc, item);
      return "Import comments";
    }
    case "flatten": {
      // Count what's there first, so "nothing to flatten" can be said plainly.
      let markup = 0;
      let fields = 0;
      for (let i = 0, n = doc.countPages(); i < n; i++) {
        const page = doc.loadPage(i);
        if (op.annotations) markup += page.getAnnotations().filter((a) => !["Link", "Popup"].includes(a.getType())).length;
        if (op.forms) fields += page.getWidgets().length;
        page.destroy();
      }
      if (!markup && !fields) {
        throw new Error(op.annotations && op.forms ? "There's no markup or form field to flatten." : op.annotations ? "There's no markup to flatten." : "There are no form fields to flatten.");
      }
      flatten(doc, op.annotations, op.forms, op.recoverable !== false);
      lastCount = markup + fields;
      return "Flatten";
    }
    case "unflatten": {
      if (!countRecoverable(doc)) {
        throw new Error("There's no flattened markup here that can be brought back. Unflatten works on markup flattened in ScottPDF with “Allow unflatten” on. Other apps don't keep a copy of the markups they flatten, only their drawing.");
      }
      lastCount = unflatten(doc);
      return "Unflatten";
    }
    case "rotate": {
      for (const i of op.pages) {
        const page = pageObject(doc, i);
        page.put("Rotate", (((rotation(page) + op.degrees) % 360) + 360) % 360);
      }
      return op.degrees === 90 ? "Rotate right" : op.degrees === -90 ? "Rotate left" : "Rotate";
    }
    case "rearrange": {
      if (!op.order.length) throw new Error("A document needs at least one page.");
      const labels = readLabels(doc);
      rearrange(doc, op.order);
      // Sheet labels follow their pages.
      if (labels) writeLabels(doc, op.order.map((i) => labels[i] ?? null));
      return op.label;
    }
    case "insert-blank": {
      const labels = readLabels(doc);
      if (labels) labels.splice(op.at, 0, ...Array<string | null>(op.count).fill(null));
      for (let k = 0; k < op.count; k++) {
        const obj = doc.addPage([0, 0, op.width, op.height], 0, {}, "");
        doc.insertPage(op.at + k, obj);
      }
      if (labels) writeLabels(doc, labels);
      return op.count > 1 ? "Insert blank pages" : "Insert blank page";
    }
    case "insert-file": {
      const src = op.kind === "image" ? imagesToPdf([op.data]) : openPdf(op.data, op.password);
      const map = doc.newGraftMap();
      const n = src.countPages();
      const labels = readLabels(doc);
      const srcLabels = op.kind === "image" ? null : readLabels(src);
      for (let i = 0; i < n; i++) map.graftPage(op.at + i, src, i);
      // Bring the new pages' comments, markup, links and form fields too.
      const pageMap = new Map(Array.from({ length: n }, (_, i) => [i, op.at + i] as [number, number]));
      const roots: mupdf.PDFObject[] = [];
      for (let i = 0; i < n; i++) roots.push(...copyPageAnnots(map, src, i, doc, op.at + i, pageMap));
      addFields(doc, roots, src, map);
      src.destroy();
      if (labels || srcLabels) {
        const all: (string | null)[] = labels ?? Array<string | null>(doc.countPages() - n).fill(null);
        all.splice(op.at, 0, ...Array.from({ length: n }, (_, i) => srcLabels?.[i] ?? null));
        writeLabels(doc, all);
      }
      return "Insert pages";
    }
    case "crop": {
      for (const i of op.pages) {
        const page = pageObject(doc, i);
        const [x0, y0, x1, y1] = visibleBox(page);
        // Margins are given as the reader sees the page; map them through the rotation.
        const m = op.margins;
        const [l, b, r, t] = unrotateMargins(rotation(page), m.left, m.bottom, m.right, m.top);
        const box: Rect = [x0 + l, y0 + b, x1 - r, y1 - t];
        if (box[2] - box[0] < 1 || box[3] - box[1] < 1) throw new Error("Those margins would leave nothing of the page.");
        page.put("CropBox", rectArray(doc, box));
      }
      return "Crop pages";
    }
    case "resize": {
      for (const i of op.pages) resizePage(doc, i, op.width, op.height);
      return "Resize pages";
    }
    case "metadata": {
      setMetadata(doc, op.metadata);
      return "Edit properties";
    }
    case "stamp": {
      for (const stamp of op.stamps) stampPages(doc, op.pages, stamp);
      return op.label;
    }
    case "compress-images": {
      compressImages(doc, op.maxDpi, op.quality);
      return "Compress images";
    }
  }
}

/** Margins in reading orientation → margins in unrotated user space [left, bottom, right, top]. */
function unrotateMargins(rot: number, left: number, bottom: number, right: number, top: number): [number, number, number, number] {
  switch (rot) {
    case 90:
      return [top, left, bottom, right];
    case 180:
      return [right, top, left, bottom];
    case 270:
      return [bottom, right, top, left];
    default:
      return [left, bottom, right, top];
  }
}

function rearrange(doc: mupdf.PDFDocument, order: number[]): void {
  const unique = new Set(order).size === order.length;
  if (unique) {
    rearrangeKeepingForm(doc, order);
    return;
  }
  // Duplicates: graft copies of the repeated pages, then rearrange.
  const count = doc.countPages();
  const seen = new Set<number>();
  const finalOrder: number[] = [];
  let next = count;
  const map = doc.newGraftMap();
  for (const p of order) {
    if (!seen.has(p)) {
      seen.add(p);
      finalOrder.push(p);
    } else {
      map.graftPage(-1, doc, p);
      copyAnnotsWithin(doc, p, next);
      finalOrder.push(next++);
    }
  }
  rearrangeKeepingForm(doc, finalOrder);
}

function resizePage(doc: mupdf.PDFDocument, index: number, width: number, height: number): void {
  const page = pageObject(doc, index);
  const rot = rotation(page);
  const [x0, y0, x1, y1] = visibleBox(page);
  let w = x1 - x0;
  let h = y1 - y0;
  // Target size is in reading orientation.
  let tw = width;
  let th = height;
  if (rot === 90 || rot === 270) [tw, th] = [th, tw];
  const k = Math.min(tw / w, th / h);
  w *= k;
  h *= k;
  const dx = (tw - w) / 2;
  const dy = (th - h) / 2;
  wrapContents(doc, page, `${fmt(k)} 0 0 ${fmt(k)} ${fmt(dx - x0 * k)} ${fmt(dy - y0 * k)} cm\n`, "");
  const box = rectArray(doc, [0, 0, tw, th]);
  page.put("MediaBox", box);
  page.delete("CropBox");
  page.delete("TrimBox");
  page.delete("BleedBox");
  page.delete("ArtBox");
  // Move annotations along with the content.
  const annots = page.get("Annots");
  if (annots && annots.isArray()) {
    annots.forEach((a) => {
      const r = readRect(a.get("Rect"));
      if (r) a.put("Rect", rectArray(doc, [r[0] * k + dx - x0 * k, r[1] * k + dy - y0 * k, r[2] * k + dx - x0 * k, r[3] * k + dy - y0 * k]));
    });
  }
}

/**
 * Put `before` in front of the page's existing content and `after` behind it,
 * keeping the existing content in its own graphics state.
 */
function wrapContents(doc: mupdf.PDFDocument, page: mupdf.PDFObject, before: string, after: string): void {
  const contents = page.get("Contents");
  const arr = doc.newArray();
  arr.push(doc.addStream("q\n" + before, {}));
  if (contents.isArray()) contents.forEach((c) => arr.push(c));
  else if (!contents.isNull()) arr.push(contents);
  arr.push(doc.addStream("\nQ\n" + after, {}));
  page.put("Contents", arr);
}

function fmt(n: number): string {
  return (Math.round(n * 10000) / 10000).toString();
}

// ---- Metadata ---------------------------------------------------------------

const META_KEYS: Record<keyof Metadata, string> = {
  title: "Title",
  author: "Author",
  subject: "Subject",
  keywords: "Keywords",
  creator: "Creator",
  producer: "Producer",
};

export function readMetadata(doc: mupdf.Document): Metadata {
  const get = (k: string) => doc.getMetaData("info:" + k)?.trim() ?? "";
  return {
    title: get("Title"),
    author: get("Author"),
    subject: get("Subject"),
    keywords: get("Keywords"),
    creator: get("Creator"),
    producer: get("Producer"),
  };
}

function setMetadata(doc: mupdf.PDFDocument, meta: Partial<Metadata>): void {
  for (const [key, value] of Object.entries(meta) as [keyof Metadata, string][]) {
    doc.setMetaData("info:" + META_KEYS[key], value ?? "");
  }
}

// ---- Stamps: page numbers, headers, footers, Bates, watermarks -------------

const fontCache = new Map<string, mupdf.Font>();

function loadFont(name: string): mupdf.Font {
  let font = fontCache.get(name);
  if (!font) {
    font = new mupdf.Font(name);
    fontCache.set(name, font);
  }
  return font;
}

/** Encode text for a simple Latin font, escaping PDF string syntax. */
function pdfString(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    const byte = WIN_ANSI[code] ?? (code < 256 && (code < 0x80 || code >= 0xa0) ? code : 0x3f);
    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) out += "\\" + String.fromCharCode(byte);
    else if (byte < 0x20 || byte > 0x7e) out += "\\" + byte.toString(8).padStart(3, "0");
    else out += String.fromCharCode(byte);
  }
  return out;
}

// Unicode → WinAnsi for the characters that differ from Latin-1.
const WIN_ANSI: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87,
  0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91,
  0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98,
  0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};

function textWidth(font: mupdf.Font, text: string, size: number): number {
  let w = 0;
  for (const ch of text) w += font.advanceGlyph(font.encodeCharacter(ch.codePointAt(0)!));
  return w * size;
}

export function expandStampText(spec: StampSpec, pageIndexInRun: number, total: number): string {
  const n = spec.startNumber + pageIndexInRun;
  const date = now().toLocaleDateString();
  return spec.text
    .replaceAll("{n}", String(n))
    .replaceAll("{total}", String(total + spec.startNumber - 1))
    .replaceAll("{bates}", spec.batesPrefix + String(n).padStart(spec.batesDigits, "0"))
    .replaceAll("{date}", date);
}

function stampPages(doc: mupdf.PDFDocument, pages: number[], spec: StampSpec): void {
  const font = loadFont(spec.font);
  const fontRef = doc.addSimpleFont(font, "Latin");
  const gs = doc.addObject(doc.newDictionary());
  gs.put("Type", doc.newName("ExtGState"));
  gs.put("ca", spec.opacity);
  gs.put("CA", spec.opacity);
  // Unique names, so a second stamp never overrides the first one's settings.
  const fontKey = `SPDFF${fontRef.isIndirect() ? fontRef.asIndirect() : 0}`;
  const gsKey = `SPDFG${gs.asIndirect()}`;

  pages.forEach((index, i) => {
    const page = pageObject(doc, index);
    const text = expandStampText(spec, i, pages.length);
    if (!text) return;
    const [x0, y0, x1, y1] = visibleBox(page);
    const rot = rotation(page);
    // Reading-orientation size of the page.
    const W = rot % 180 === 0 ? x1 - x0 : y1 - y0;
    const H = rot % 180 === 0 ? y1 - y0 : x1 - x0;
    const tw = textWidth(font, text, spec.size);
    const m = spec.margin;
    const [v, h] = spec.position === "center" ? ["middle", "center"] : spec.position.split("-");
    const mx = spec.marginX ?? m;
    const anchorX = h === "left" ? mx : h === "right" ? W - mx : W / 2;
    const anchorY = v === "top" ? H - m - spec.size * 0.75 : v === "bottom" ? m : H / 2;
    const alignX = h === "left" ? 0 : h === "right" ? -tw : -tw / 2;
    const alignY = v === "middle" ? -spec.size * 0.35 : 0;

    // Matrix from reading space (origin bottom-left as the reader sees it) to user space.
    const base =
      rot === 90 ? [0, 1, -1, 0, x1, y0] : rot === 180 ? [-1, 0, 0, -1, x1, y1] : rot === 270 ? [0, -1, 1, 0, x0, y1] : [1, 0, 0, 1, x0, y0];
    const a = (spec.rotation * Math.PI) / 180;
    const cos = Math.cos(a);
    const sin = Math.sin(a);

    const [r, g, b] = spec.color;
    const content =
      `q /${gsKey} gs ${base.map(fmt).join(" ")} cm ` +
      `${fmt(cos)} ${fmt(sin)} ${fmt(-sin)} ${fmt(cos)} ${fmt(anchorX)} ${fmt(anchorY)} cm ` +
      `BT /${fontKey} ${fmt(spec.size)} Tf ${fmt(r)} ${fmt(g)} ${fmt(b)} rg ${fmt(alignX)} ${fmt(alignY)} Td (${pdfString(text)}) Tj ET Q\n`;

    // Make sure the page has its own Resources with our font and graphics state.
    let res = page.get("Resources");
    if (res.isNull()) {
      // Copy inherited resources onto the page so we can add to them.
      const inherited = page.getInheritable("Resources");
      const own = doc.newDictionary();
      if (!inherited.isNull()) inherited.forEach((val, key) => own.put(key as string, val));
      page.put("Resources", own);
      res = page.get("Resources");
    }
    let fonts = res.get("Font");
    if (fonts.isNull()) {
      res.put("Font", doc.newDictionary());
      fonts = res.get("Font");
    }
    fonts.put(fontKey, fontRef);
    let states = res.get("ExtGState");
    if (states.isNull()) {
      res.put("ExtGState", doc.newDictionary());
      states = res.get("ExtGState");
    }
    states.put(gsKey, gs);
    wrapContents(doc, page, "", content);
  });
}

// ---- Image compression -----------------------------------------------------

function compressImages(doc: mupdf.PDFDocument, maxDpi: number, quality: number): void {
  const done = new Map<number, mupdf.PDFObject | null>();
  const count = doc.countPages();
  for (let p = 0; p < count; p++) {
    const page = pageObject(doc, p);
    const [x0, y0, x1, y1] = visibleBox(page);
    const pageInches = Math.max(x1 - x0, y1 - y0) / 72;
    const xobjects = page.getInheritable("Resources").get("XObject");
    if (xobjects.isNull()) continue;
    xobjects.forEach((ref, key) => {
      if (!ref.isIndirect()) return;
      const num = ref.asIndirect();
      if (!done.has(num)) done.set(num, recompress(doc, ref, pageInches, maxDpi, quality));
      const replacement = done.get(num);
      if (replacement) xobjects.put(key as string, replacement);
    });
  }
}

function recompress(doc: mupdf.PDFDocument, ref: mupdf.PDFObject, pageInches: number, maxDpi: number, quality: number): mupdf.PDFObject | null {
  const obj = ref.resolve();
  if (obj.get("Subtype").isNull() || obj.get("Subtype").asName() !== "Image") return null;
  if (obj.get("ImageMask").isBoolean() && obj.get("ImageMask").asBoolean()) return null;
  if (!obj.get("SMask").isNull() || !obj.get("Mask").isNull()) return null;
  let image: mupdf.Image;
  try {
    image = doc.loadImage(ref);
  } catch {
    return null;
  }
  const cs = image.getColorSpace();
  const n = cs?.getNumberOfComponents() ?? 0;
  if (!cs || (n !== 1 && n !== 3) || image.getBitsPerComponent() < 8) return null;
  const w = image.getWidth();
  const h = image.getHeight();
  // Assume the image could fill the page; never go below the target resolution for that.
  const maxPixels = Math.max(16, Math.round(pageInches * maxDpi));
  const k = Math.min(1, maxPixels / Math.max(w, h));
  const oldSize = obj.isStream() ? ref.readRawStream().getLength() : Infinity;
  let pix = image.toPixmap();
  if (pix.getColorSpace()?.getNumberOfComponents() !== n || pix.getAlpha()) {
    pix = pix.convertToColorSpace(n === 1 ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB, false);
  }
  if (k < 0.98) {
    const nw = Math.max(1, Math.round(w * k));
    const nh = Math.max(1, Math.round(h * k));
    pix = pix.warp([[0, 0], [w, 0], [w, h], [0, h]], nw, nh);
  }
  const jpeg = pix.asJPEG(quality);
  if (jpeg.length >= oldSize * 0.95) return null; // not worth it
  return doc.addImage(new mupdf.Image(jpeg));
}

// ---- New documents ----------------------------------------------------------

export function openPdf(data: ArrayBuffer, password?: string): mupdf.PDFDocument {
  const d = mupdf.Document.openDocument(new Uint8Array(data), "application/pdf");
  if (d.needsPassword() && !(password && d.authenticatePassword(password))) {
    d.destroy();
    throw new Error("That PDF is password-protected.");
  }
  const pdf = d.asPDF();
  if (!pdf) throw new Error("Not a PDF file.");
  return pdf;
}

export function imagesToPdf(images: ArrayBuffer[]): mupdf.PDFDocument {
  const doc = new mupdf.PDFDocument();
  for (const data of images) {
    const image = new mupdf.Image(new Uint8Array(data));
    const xres = image.getXResolution() || 96;
    const yres = image.getYResolution() || 96;
    const w = (image.getWidth() * 72) / xres;
    const h = (image.getHeight() * 72) / yres;
    const ref = doc.addImage(image);
    const page = doc.addPage([0, 0, w, h], 0, { XObject: { Im0: ref } }, `q ${fmt(w)} 0 0 ${fmt(h)} 0 0 cm /Im0 Do Q`);
    doc.insertPage(-1, page);
  }
  return doc;
}

// ---- Saving -----------------------------------------------------------------

const PERMISSION_BITS: Record<Permission, number> = {
  print: 4,
  edit: 8,
  copy: 16,
  annotate: 32,
  form: 256,
  accessibility: 512,
  assemble: 1024,
  "print-hq": 2048,
};

/** How the next save should encrypt the file. */
export type EncryptionState =
  | { mode: "original" } // opened encrypted, untouched: keep exactly as it was
  | { mode: "none" }
  | { mode: "set"; userPassword: string; ownerPassword: string; permissions: Permission[] };

export function saveOptionString(opts: SaveOptions, enc: EncryptionState): string {
  const parts = [`garbage=${opts.garbage === false ? 0 : 3}`, "compress=yes"];
  if (opts.objectStreams !== false) parts.push("objstms=yes");
  if (enc.mode === "original") parts.push("encrypt=keep");
  else if (enc.mode === "none") parts.push("encrypt=none");
  else {
    const bits = enc.permissions.reduce((acc, p) => acc | PERMISSION_BITS[p], 0);
    const p = -3904 | bits; // reserved bits set, as the PDF spec requires
    parts.push("encrypt=aes-256", `permissions=${p}`);
    parts.push(`user-password=${escapeOpt(enc.userPassword)}`, `owner-password=${escapeOpt(enc.ownerPassword || enc.userPassword || randomPassword())}`);
  }
  return parts.join(",");
}

function randomPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function escapeOpt(s: string): string {
  if (/[,=]/.test(s)) throw new Error("Passwords can't contain commas or equals signs yet.");
  return s;
}

// ---- Measurements -------------------------------------------------------------

function pageScale(doc: mupdf.PDFDocument, index: number): PageScale {
  const sc = doc.findPage(index).get("SPDFScale");
  return sc.isArray() && sc.length >= 3 ? { unitsPerPoint: sc.get(0).asNumber(), unit: sc.get(1).asString(), label: sc.get(2).asString() } : DEFAULT_SCALE;
}

/** Viewports stored on a page: [[x y w h] upp unit label name] … */
export function readViewports(page: mupdf.PDFObject): Viewport[] {
  const arr = page.get("SPDFViewports");
  const out: Viewport[] = [];
  if (!arr.isArray()) return out;
  for (let i = 0; i < arr.length; i++) {
    const v = arr.get(i);
    if (!v.isArray() || v.length < 5) continue;
    const r = v.get(0);
    out.push({
      rect: { x: r.get(0).asNumber(), y: r.get(1).asNumber(), width: r.get(2).asNumber(), height: r.get(3).asNumber() },
      scale: { unitsPerPoint: v.get(1).asNumber(), unit: v.get(2).asString(), label: v.get(3).asString() },
      name: v.get(4).asString(),
    });
  }
  return out;
}

function writeViewports(doc: mupdf.PDFDocument, page: mupdf.PDFObject, list: Viewport[]): void {
  if (!list.length) return void page.delete("SPDFViewports");
  const arr = doc.newArray();
  for (const v of list) {
    const e = doc.newArray();
    const r = doc.newArray();
    for (const n of [v.rect.x, v.rect.y, v.rect.width, v.rect.height]) r.push(n);
    e.push(r);
    e.push(v.scale.unitsPerPoint);
    e.push(doc.newString(v.scale.unit));
    e.push(doc.newString(v.scale.label));
    e.push(doc.newString(v.name));
    arr.push(e);
  }
  page.put("SPDFViewports", arr);
}

/** A measurement's shape, from its markup. */
function measurePoints(a: mupdf.PDFAnnotation, kind: string): Pt[] | null {
  if (kind === "distance" && a.hasLine()) return a.getLine() as Pt[];
  if (kind === "radius" || kind === "diameter") {
    const [x0, y0, x1, y1] = a.getRect();
    return [[(x0 + x1) / 2, (y0 + y1) / 2], [x1, (y0 + y1) / 2]];
  }
  if (a.hasVertices()) return a.getVertices() as Pt[];
  return null;
}

function extrasOf(page: mupdf.PDFPage, a: mupdf.PDFAnnotation): MeasureExtras {
  const o = a.getObject();
  const num = (k: string) => (o.get(k).isNumber() ? o.get(k).asNumber() : undefined);
  return { depth: num("SPDFDepth"), slope: num("SPDFSlope"), slopeText: o.get("SPDFSlopeText").isString() ? o.get("SPDFSlopeText").asString() : undefined, holes: cutoutsOf(page, a) };
}

/** The label template: {value} stands for the calculated measurement. */
function labelTemplate(o: mupdf.PDFObject): string {
  const t = o.get("SPDFLabel");
  return t.isString() ? t.asString() : "{value}";
}

/**
 * Recalculate measurements from their shapes and their page's scale: the stored
 * value and every label made from a template (custom words around {value} stay).
 */
export function refreshMeasurements(doc: mupdf.PDFDocument, pages: number[], only?: number): void {
  for (const index of pages) {
    const page = doc.loadPage(index);
    const base = pageScale(doc, index);
    const viewports = readViewports(doc.findPage(index));
    const annots = page.getAnnotations();
    for (const a of annots) {
      const o = a.getObject();
      const m = o.get("SPDFMeasure");
      if (!m.isArray() || m.length < 3) continue;
      if (only !== undefined && (!o.isIndirect() || o.asIndirect() !== only)) continue;
      const kind = m.get(2).asString();
      const pts = measurePoints(a, kind);
      if (!pts) continue;
      if (kind === "count") continue;
      const scale = scaleAt(base, viewports, pts[0]);
      const fmt = readFormat(o.get("SPDFLabelFmt").isString() ? o.get("SPDFLabelFmt").asString() : null);
      const m2 = measureOf(kind as MeasureKind, pts, scale, extrasOf(page, a), fmt);
      const v = doc.newArray();
      v.push(m2.value);
      v.push(doc.newString(m2.unit));
      v.push(doc.newString(kind));
      o.put("SPDFMeasure", v);
      // Measurements made with label options say when the page has no scale (they're at full size).
      const text = fmt ? labelText(labelTemplate(o), m2.text, m2.parts, scale === DEFAULT_SCALE, kind === "distance") : labelTemplate(o).replaceAll("{value}", m2.text);
      if (a.getContents() !== text) {
        a.setContents(text);
        a.update();
      }
      finishAppearance(doc, page, a);
      // The label on the page (areas and perimeters) shows the same text.
      for (const l of annots) {
        const irt = l.getObject().get("IRT");
        if (l.getType() !== "FreeText" || !irt.isIndirect() || !o.isIndirect() || irt.asIndirect() !== o.asIndirect()) continue;
        if (fmt) {
          placeLabel(doc, l, kind, text, pts, fmt);
          continue;
        }
        if (l.getContents() === text) continue;
        const size = safeSize(l);
        const longest = Math.max(...text.split("\n").map((x) => x.length), 1);
        const w = Math.max(40, longest * size * 0.55 + 8);
        const lines = text.split("\n").length;
        const [x0, y0, x1] = l.getRect();
        const cx = (x0 + x1) / 2;
        l.setRect([cx - w / 2, y0, cx + w / 2, y0 + Math.max(size * 1.6, lines * size * 1.25 + 4)]);
        l.setContents(text);
        l.update();
      }
    }
    page.update();
    page.destroy();
  }
}

/**
 * Size and place a measurement's label (see layoutLabel). A label still where it was put
 * automatically follows its shape; one that was moved by hand stays where it was moved to.
 */
function placeLabel(doc: mupdf.PDFDocument, l: mupdf.PDFAnnotation, kind: string, text: string, pts: Pt[], fmt: LabelFormat): void {
  const lo = l.getObject();
  const [x0, y0, x1, y1] = l.getRect();
  const now: Pt = [(x0 + x1) / 2, (y0 + y1) / 2];
  const at = lo.get("SPDFAt");
  const auto = at.isArray() && Math.hypot(at.get(0).asNumber() - now[0], at.get(1).asNumber() - now[1]) < 0.5;
  const center = auto ? labelSpot(kind, pts) : now;
  const lay = layoutLabel(kind, text, pts, fmt, center);
  const r = lay.rect;
  let da: { size: number; color: number[] } | null = null;
  try {
    da = l.getDefaultAppearance() as { size: number; color: number[] };
  } catch {
    /* no appearance string yet */
  }
  const same = l.getContents() === text && da?.size === lay.size && Math.abs(x0 - r.x) < 0.01 && Math.abs(y0 - r.y) < 0.01 && Math.abs(x1 - (r.x + r.width)) < 0.01 && Math.abs(y1 - (r.y + r.height)) < 0.01;
  if (same) return;
  l.setRect([r.x, r.y, r.x + r.width, r.y + r.height]);
  l.setDefaultAppearance("Helv", lay.size, (da?.color as [number, number, number] | undefined) ?? [0, 0, 0]);
  l.setContents(text);
  l.update();
  if (auto) {
    const p = doc.newArray();
    p.push(lay.center[0]);
    p.push(lay.center[1]);
    lo.put("SPDFAt", p);
  }
}

function safeSize(l: mupdf.PDFAnnotation): number {
  try {
    return l.getDefaultAppearance().size || 10;
  } catch {
    return 10;
  }
}

function addMeasurement(doc: mupdf.PDFDocument, op: Extract<EditOp, { op: "measure" }>): number {
  const page = doc.loadPage(op.page);
  const [ox, oy] = page.getBounds();
  const abs = (p: [number, number]): mupdf.Point => [p[0] + ox, p[1] + oy];
  const stamp = (a: mupdf.PDFAnnotation) => {
    if (op.author) a.setAuthor(op.author);
    a.setCreationDate(now());
    a.setModificationDate(now());
    a.getObject().put("Subj", doc.newString(op.subject || "Measurement"));
    if (op.cost !== undefined && op.cost > 0) a.getObject().put("SPDFCost", op.cost);
  };
  const kind = op.kind;
  let main: mupdf.PDFAnnotation;
  if (kind === "distance") {
    main = page.createAnnotation("Line");
    // MuPDF writes the length from the first point to the second: start at the left so it reads the right way up (as the preview shows it).
    const [p0, p1] = op.points[1][0] < op.points[0][0] ? [op.points[1], op.points[0]] : [op.points[0], op.points[1]];
    main.setLine(abs(p0), abs(p1));
    main.setLineEndingStyles("Butt", "Butt");
    main.getObject().put("Cap", true);
    main.getObject().put("IT", doc.newName("LineDimension"));
  } else if (kind === "count") {
    main = page.createAnnotation("Circle");
    const [x, y] = abs(op.points[0]);
    main.setRect([x - 5, y - 5, x + 5, y + 5]);
    main.setInteriorColor(op.color);
  } else if (kind === "radius" || kind === "diameter") {
    // A circle from its centre to the point on its edge.
    main = page.createAnnotation("Circle");
    const [cx, cy] = abs(op.points[0]);
    const r = Math.hypot(op.points[1][0] - op.points[0][0], op.points[1][1] - op.points[0][1]);
    main.setRect([cx - r, cy - r, cx + r, cy + r]);
  } else {
    const closed = kind === "area" || kind === "volume";
    main = page.createAnnotation(closed ? "Polygon" : "PolyLine");
    main.setVertices(op.points.map(abs));
    main.getObject().put("IT", doc.newName(closed ? "PolygonDimension" : "PolyLineDimension"));
    if (closed) {
      main.setInteriorColor(op.color.map((c) => 0.75 + c * 0.25) as [number, number, number]);
      main.setOpacity(0.55);
    }
  }
  main.setColor(op.color);
  if (kind !== "count") main.setBorderWidth(op.width);
  const o = main.getObject();
  if (op.depth) o.put("SPDFDepth", op.depth);
  if (op.slope && op.slope > 1) {
    o.put("SPDFSlope", op.slope);
    o.put("SPDFSlopeText", doc.newString(op.slopeText ?? ""));
  }
  // Keep the raw value and how to label it; refreshMeasurements fills both in.
  const v = doc.newArray();
  v.push(op.value ?? 0);
  v.push(doc.newString(op.unit ?? ""));
  v.push(doc.newString(kind));
  o.put("SPDFMeasure", v);
  o.put("SPDFLabel", doc.newString(op.template ?? "{value}"));
  if (op.format) o.put("SPDFLabelFmt", doc.newString(JSON.stringify(op.format)));
  main.setContents(op.label);
  stamp(main);
  main.update();
  const mainRef = main.getObject();

  // Everything but plain distances and counts gets a text label on the page.
  if (kind !== "distance" && kind !== "count") {
    const label = page.createAnnotation("FreeText");
    if (op.format) {
      // Where the label goes is worked out with its text (refreshMeasurements → placeLabel).
      const spot = labelSpot(kind, op.points);
      const r = boxAround(op.label, op.format.size, spot).rect;
      label.setRect([r.x + ox, r.y + oy, r.x + r.width + ox, r.y + r.height + oy]);
      const at = doc.newArray();
      at.push(spot[0] + ox);
      at.push(spot[1] + oy);
      label.getObject().put("SPDFAt", at);
    } else {
      let cx: number;
      let cy: number;
      if (kind === "area" || kind === "volume") {
        cx = op.points.reduce((a, p) => a + p[0], 0) / op.points.length;
        cy = op.points.reduce((a, p) => a + p[1], 0) / op.points.length;
      } else if (kind === "angle") {
        [cx, cy] = op.points[1];
        cy -= 14;
      } else if (kind === "radius" || kind === "diameter") {
        [cx, cy] = op.points[0];
        cy -= 12;
      } else {
        const mid = op.points[Math.floor(op.points.length / 2)];
        [cx, cy] = [mid[0], mid[1] - 10];
      }
      const size = 10;
      const w = Math.max(40, op.label.length * size * 0.55 + 8);
      label.setRect([cx + ox - w / 2, cy + oy - size, cx + ox + w / 2, cy + oy + size * 0.6]);
    }
    label.setContents(op.label);
    label.setDefaultAppearance("Helv", op.format?.size ?? 10, op.color);
    label.setBorderWidth(0);
    label.setQuadding(1); // centred on the shape
    label.getObject().put("IRT", mainRef);
    label.getObject().put("Subj", doc.newString("Measurement label"));
    stamp(label);
    label.update();
  }
  page.update();
  const id = mainRef.isIndirect() ? mainRef.asIndirect() : -1;
  page.destroy();
  // Value and label from the shape and the page's scale (the same way they're recalculated later).
  if (kind !== "count") refreshMeasurements(doc, [op.page], id);
  return id;
}

// ---- OCR text layer -------------------------------------------------------------

/** Add recognized words as invisible text (render mode 3) so scans become searchable. */
function addInvisibleText(doc: mupdf.PDFDocument, index: number, words: { text: string; x: number; y: number; width: number; height: number }[]): void {
  if (!words.length) return;
  const page = pageObject(doc, index);
  const font = loadFont("Helvetica");
  const fontRef = doc.addSimpleFont(font, "Latin");
  const key = `SPDFOCR${fontRef.isIndirect() ? fontRef.asIndirect() : 0}`;
  const [x0, y0, x1, y1] = visibleBox(page);
  const rot = rotation(page);
  const H = rot % 180 === 0 ? y1 - y0 : x1 - x0;
  const base = rot === 90 ? [0, 1, -1, 0, x1, y0] : rot === 180 ? [-1, 0, 0, -1, x1, y1] : rot === 270 ? [0, -1, 1, 0, x0, y1] : [1, 0, 0, 1, x0, y0];
  let content = `q ${base.map(fmt).join(" ")} cm BT 3 Tr /${key} 1 Tf\n`;
  for (const w of words) {
    const text = w.text.trim();
    if (!text) continue;
    const size = w.height * 0.9;
    const advance = textWidth(font, text, 1);
    if (advance <= 0) continue;
    const sx = w.width / advance;
    const baseline = H - (w.y + w.height) + w.height * 0.18;
    content += `${fmt(sx)} 0 0 ${fmt(size)} ${fmt(w.x)} ${fmt(baseline)} Tm (${pdfString(text)}) Tj\n`;
  }
  content += "ET Q\n";
  let res = page.get("Resources");
  if (res.isNull()) {
    const inherited = page.getInheritable("Resources");
    const own = doc.newDictionary();
    if (!inherited.isNull()) inherited.forEach((val, k) => own.put(k as string, val));
    page.put("Resources", own);
    res = page.get("Resources");
  }
  let fonts = res.get("Font");
  if (fonts.isNull()) {
    res.put("Font", doc.newDictionary());
    fonts = res.get("Font");
  }
  fonts.put(key, fontRef);
  wrapContents(doc, page, "", content);
}

// ---- Writing real page text -----------------------------------------------------

/** Put `font` in the page's resources and return its resource name. */
function pageFont(doc: mupdf.PDFDocument, page: mupdf.PDFObject, fontName: string): { key: string; font: mupdf.Font } {
  const font = loadFont(fontName);
  const ref = doc.addSimpleFont(font, "Latin");
  const key = `SPDFT${ref.isIndirect() ? ref.asIndirect() : 0}`;
  let res = page.get("Resources");
  if (res.isNull()) {
    const inherited = page.getInheritable("Resources");
    const own = doc.newDictionary();
    if (!inherited.isNull()) inherited.forEach((val, k) => own.put(k as string, val));
    page.put("Resources", own);
    res = page.get("Resources");
  }
  let fonts = res.get("Font");
  if (fonts.isNull()) {
    res.put("Font", doc.newDictionary());
    fonts = res.get("Font");
  }
  fonts.put(key, ref);
  return { key, font };
}

/**
 * Writes edited page text. Embedded fonts from the document are added once
 * per edit (as Identity-H fonts built from the same font program); standard
 * fonts are used for any letters they lack.
 */
function textWriter(doc: mupdf.PDFDocument): TextWriter {
  const embedded = new Map<string, mupdf.PDFObject | null>();
  return {
    fontKey(index, font) {
      const page = pageObject(doc, index);
      if (typeof font === "string") return pageFont(doc, page, font).key;
      let ref = embedded.get(font.getName());
      if (ref === undefined) {
        try {
          ref = doc.addFont(font);
        } catch {
          ref = null; // e.g. Type 3 or unusual font programs
        }
        embedded.set(font.getName(), ref);
      }
      if (!ref) return null;
      const key = `SPDFE${ref.isIndirect() ? ref.asIndirect() : 0}`;
      let res = page.get("Resources");
      if (res.isNull()) {
        const inherited = page.getInheritable("Resources");
        const own = doc.newDictionary();
        if (!inherited.isNull()) inherited.forEach((val, k) => own.put(k as string, val));
        page.put("Resources", own);
        res = page.get("Resources");
      }
      let fonts = res.get("Font");
      if (fonts.isNull()) {
        res.put("Font", doc.newDictionary());
        fonts = res.get("Font");
      }
      fonts.put(key, ref);
      return key;
    },
    write(index, content) {
      const page = pageObject(doc, index);
      const [x0, y0, x1, y1] = visibleBox(page);
      const rot = rotation(page);
      const base = rot === 90 ? [0, 1, -1, 0, x1, y0] : rot === 180 ? [-1, 0, 0, -1, x1, y1] : rot === 270 ? [0, -1, 1, 0, x0, y1] : [1, 0, 0, 1, x0, y0];
      wrapContents(doc, page, "", `q ${base.map(fmt).join(" ")} cm\n${content}Q\n`);
    },
    pageHeight(index) {
      const page = pageObject(doc, index);
      const [x0, y0, x1, y1] = visibleBox(page);
      return rotation(page) % 180 === 0 ? y1 - y0 : x1 - x0;
    },
    standardFont: (name) => loadFont(name),
  };
}

/** Write text into the page content (not an annotation). Multiple lines allowed. */
function addPageText(doc: mupdf.PDFDocument, index: number, x: number, baseline: number, text: string, fontName: string, size: number, color: [number, number, number]): void {
  const page = pageObject(doc, index);
  const { key } = pageFont(doc, page, fontName);
  const [x0, y0, x1, y1] = visibleBox(page);
  const rot = rotation(page);
  const H = rot % 180 === 0 ? y1 - y0 : x1 - x0;
  const base = rot === 90 ? [0, 1, -1, 0, x1, y0] : rot === 180 ? [-1, 0, 0, -1, x1, y1] : rot === 270 ? [0, -1, 1, 0, x0, y1] : [1, 0, 0, 1, x0, y0];
  const leading = size * 1.2;
  let content = `q ${base.map(fmt).join(" ")} cm BT /${key} ${fmt(size)} Tf ${color.map(fmt).join(" ")} rg ${fmt(leading)} TL ${fmt(x)} ${fmt(H - baseline)} Td\n`;
  text.split("\n").forEach((line, i) => {
    content += `${i ? "T* " : ""}(${pdfString(line)}) Tj\n`;
  });
  content += "ET Q\n";
  wrapContents(doc, page, "", content);
}

const imageHelpers = {
  pageObject: (i: number) => pageObject(docRef!, i),
  visibleBox,
  rotation,
  wrap: (p: mupdf.PDFObject, after: string) => wrapContents(docRef!, p, "", after),
  fmt,
};
let docRef: mupdf.PDFDocument | null = null;
