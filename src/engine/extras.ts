// Links, attachments, layers, page images, image watermarks and form-field detection.

import * as mupdf from "mupdf";
import type { ImageInfo, LayerInfo, StampPosition } from "./protocol";

type R = { x: number; y: number; width: number; height: number };

function origin(page: mupdf.Page): [number, number] {
  const [x0, y0] = page.getBounds();
  return [x0, y0];
}

// ---- Links ----------------------------------------------------------------------

export function addLink(doc: mupdf.PDFDocument, index: number, rect: R, uri: string | null, target: number | null): void {
  const page = doc.loadPage(index);
  const [ox, oy] = origin(page);
  const link = uri ?? `#page=${(target ?? 0) + 1}`;
  page.createLink([rect.x + ox, rect.y + oy, rect.x + ox + rect.width, rect.y + oy + rect.height], link);
  page.update();
  page.destroy();
}

export function deleteLink(doc: mupdf.PDFDocument, index: number, linkIndex: number): void {
  const page = doc.loadPage(index);
  const link = page.getLinks()[linkIndex];
  if (link) page.deleteLink(link);
  page.update();
  page.destroy();
}

// ---- Attachments -------------------------------------------------------------------

export function listAttachments(doc: mupdf.PDFDocument): { name: string; size: number; mime: string }[] {
  const files = doc.getEmbeddedFiles();
  return Object.entries(files).map(([name, spec]) => {
    let size = 0;
    let mime = "";
    try {
      size = doc.getEmbeddedFileContents(spec)?.getLength() ?? 0;
      mime = doc.getFilespecParams(spec).mimetype ?? "";
    } catch {
      /* damaged entry */
    }
    return { name, size, mime };
  });
}

export function getAttachment(doc: mupdf.PDFDocument, name: string): ArrayBuffer {
  const spec = doc.getEmbeddedFiles()[name];
  const buf = spec ? doc.getEmbeddedFileContents(spec) : null;
  if (!buf) throw new Error("That attachment couldn't be read.");
  return buf.asUint8Array().slice().buffer;
}

export function addAttachment(doc: mupdf.PDFDocument, name: string, mime: string, data: ArrayBuffer): void {
  const now = new Date();
  const spec = doc.addEmbeddedFile(name, mime || "application/octet-stream", new Uint8Array(data), now, now, false);
  doc.insertEmbeddedFile(name, spec);
}

// ---- Layers ---------------------------------------------------------------------------

export function listLayers(doc: mupdf.PDFDocument): LayerInfo[] {
  const n = doc.countLayers();
  const out: LayerInfo[] = [];
  for (let i = 0; i < n; i++) out.push({ index: i, name: doc.getLayerName(i) || `Layer ${i + 1}`, visible: doc.isLayerVisible(i) });
  return out;
}

/** Show or hide layers, and record it as the document's default view. */
export function setLayers(doc: mupdf.PDFDocument, visible: Record<number, boolean>): void {
  for (const [i, v] of Object.entries(visible)) doc.setLayerVisible(Number(i), v);
  // Persist: rewrite /OCProperties/D/OFF from the current state.
  const oc = doc.getTrailer().get("Root").get("OCProperties");
  if (oc.isNull()) return;
  const ocgs = oc.get("OCGs");
  const d = oc.get("D");
  if (!ocgs.isArray() || d.isNull()) return;
  const off = doc.newArray();
  const n = doc.countLayers();
  // Layer indices follow the OCGs array order in MuPDF.
  for (let i = 0; i < Math.min(n, ocgs.length); i++) if (!doc.isLayerVisible(i)) off.push(ocgs.get(i));
  d.put("OFF", off);
  d.delete("ON");
}

// ---- Images on pages --------------------------------------------------------------------

export function listImages(doc: mupdf.PDFDocument, index: number): ImageInfo[] {
  const page = doc.loadPage(index);
  const [ox, oy] = origin(page);
  const out: ImageInfo[] = [];
  const st = page.toStructuredText("preserve-images");
  st.walk({
    onImageBlock(bbox) {
      out.push({ index: out.length, x: bbox[0] - ox, y: bbox[1] - oy, width: bbox[2] - bbox[0], height: bbox[3] - bbox[1] });
    },
  });
  st.destroy();
  page.destroy();
  return out;
}

export function imagePng(doc: mupdf.PDFDocument, index: number, imageIndex: number): ArrayBuffer {
  const page = doc.loadPage(index);
  let png: Uint8Array | null = null;
  let k = 0;
  const st = page.toStructuredText("preserve-images");
  st.walk({
    onImageBlock(_bbox, _t, image) {
      if (k++ !== imageIndex || png) return;
      let pix = image.toPixmap();
      if (pix.getColorSpace()?.getNumberOfComponents() === 4) pix = pix.convertToColorSpace(mupdf.ColorSpace.DeviceRGB, true);
      png = pix.asPNG().slice();
    },
  });
  st.destroy();
  page.destroy();
  if (!png) throw new Error("That image couldn't be read.");
  return (png as Uint8Array).buffer as ArrayBuffer;
}

/** Remove images (only images) inside a rectangle. */
export function removeImages(doc: mupdf.PDFDocument, index: number, rect: R): void {
  const pageObj = doc.findPage(index);
  // Keep the person's own redaction marks out of this.
  const annots = pageObj.get("Annots");
  const parked: mupdf.PDFObject[] = [];
  if (annots.isArray())
    for (let i = annots.length - 1; i >= 0; i--) {
      const st = annots.get(i).get("Subtype");
      if (st.isName() && st.asName() === "Redact") {
        parked.push(annots.get(i));
        annots.delete(i);
      }
    }
  const page = doc.loadPage(index);
  const [ox, oy] = origin(page);
  const red = page.createAnnotation("Redact");
  red.setRect([rect.x + ox + 1, rect.y + oy + 1, rect.x + ox + rect.width - 1, rect.y + oy + rect.height - 1]);
  red.update();
  page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_REMOVE, mupdf.PDFPage.REDACT_LINE_ART_NONE, mupdf.PDFPage.REDACT_TEXT_NONE);
  page.destroy();
  if (parked.length) {
    let after = doc.findPage(index).get("Annots");
    if (!after.isArray()) {
      doc.findPage(index).put("Annots", doc.newArray());
      after = doc.findPage(index).get("Annots");
    }
    for (const a of parked.reverse()) after.push(a);
  }
}

/** Draw an image into the page content at a display-space rectangle. */
export function placeImage(
  doc: mupdf.PDFDocument,
  index: number,
  rect: R,
  data: ArrayBuffer,
  opacity: number,
  helpers: { pageObject(i: number): mupdf.PDFObject; visibleBox(p: mupdf.PDFObject): [number, number, number, number]; rotation(p: mupdf.PDFObject): number; wrap(p: mupdf.PDFObject, after: string): void; fmt(n: number): string },
): void {
  const page = helpers.pageObject(index);
  const image = doc.addImage(new mupdf.Image(new Uint8Array(data)));
  const key = `SPDFIm${image.isIndirect() ? image.asIndirect() : 0}`;
  const gs = doc.addObject(doc.newDictionary());
  gs.put("Type", doc.newName("ExtGState"));
  gs.put("ca", opacity);
  gs.put("CA", opacity);
  const gsKey = `SPDFIg${gs.asIndirect()}`;
  let res = page.get("Resources");
  if (res.isNull()) {
    const inherited = page.getInheritable("Resources");
    const own = doc.newDictionary();
    if (!inherited.isNull()) inherited.forEach((v, k) => own.put(k as string, v));
    page.put("Resources", own);
    res = page.get("Resources");
  }
  for (const [kind, k, v] of [["XObject", key, image], ["ExtGState", gsKey, gs]] as const) {
    let dict = res.get(kind);
    if (dict.isNull()) {
      res.put(kind, doc.newDictionary());
      dict = res.get(kind);
    }
    dict.put(k, v);
  }
  const [x0, y0, x1, y1] = helpers.visibleBox(page);
  const rot = helpers.rotation(page);
  const H = rot % 180 === 0 ? y1 - y0 : x1 - x0;
  const base = rot === 90 ? [0, 1, -1, 0, x1, y0] : rot === 180 ? [-1, 0, 0, -1, x1, y1] : rot === 270 ? [0, -1, 1, 0, x0, y1] : [1, 0, 0, 1, x0, y0];
  const f = helpers.fmt;
  helpers.wrap(page, `q /${gsKey} gs ${base.map(f).join(" ")} cm ${f(rect.width)} 0 0 ${f(rect.height)} ${f(rect.x)} ${f(H - rect.y - rect.height)} cm /${key} Do Q\n`);
}

export function imageRectFor(pageW: number, pageH: number, imgW: number, imgH: number, scale: number, position: StampPosition, margin: number): R {
  const width = pageW * scale;
  const height = (width * imgH) / imgW;
  const [v, h] = position === "center" ? ["middle", "center"] : position.split("-");
  const x = h === "left" ? margin : h === "right" ? pageW - width - margin : (pageW - width) / 2;
  const y = v === "top" ? margin : v === "bottom" ? pageH - height - margin : (pageH - height) / 2;
  return { x, y, width, height };
}

// ---- Form field detection --------------------------------------------------------------

/** Find likely fields on a flat form: underscores, underlines and empty boxes. */
export function detectFields(doc: mupdf.PDFDocument, index: number): { kind: "text" | "checkbox"; rect: R }[] {
  const page = doc.loadPage(index);
  const [ox, oy] = origin(page);
  const found: { kind: "text" | "checkbox"; rect: R }[] = [];
  const st = page.toStructuredText("preserve-whitespace,vectors");
  let run: mupdf.Quad[] = [];
  const flushRun = () => {
    if (run.length >= 5) {
      const xs = run.flatMap((q) => [q[0], q[2]]);
      const ys = run.flatMap((q) => [q[1], q[5]]);
      const bottom = Math.max(...ys);
      const h = Math.max(12, Math.min(20, bottom - Math.min(...ys) + 4));
      found.push({ kind: "text", rect: { x: Math.min(...xs) - ox, y: bottom - h - oy, width: Math.max(...xs) - Math.min(...xs), height: h } });
    }
    run = [];
  };
  st.walk({
    onChar(c, _o, _f, size, quad) {
      if (c === "_") run.push(quad);
      else {
        flushRun();
        if ("☐□❏❐❑❒▢".includes(c)) {
          const x = Math.min(quad[0], quad[4]);
          const y = Math.min(quad[1], quad[3]);
          found.push({ kind: "checkbox", rect: { x: x - ox, y: y - oy + size * 0.1, width: size * 0.8, height: size * 0.8 } });
        }
      }
    },
    endLine: flushRun,
    onVector(bbox) {
      const w = bbox[2] - bbox[0];
      const h = bbox[3] - bbox[1];
      if (h <= 2.5 && w > 60) {
        // A horizontal rule: a text field sits on it.
        found.push({ kind: "text", rect: { x: bbox[0] - ox, y: bbox[1] - oy - 16, width: w, height: 16 } });
      } else if (w >= 7 && w <= 18 && Math.abs(w - h) < 1.5) {
        found.push({ kind: "checkbox", rect: { x: bbox[0] - ox, y: bbox[1] - oy, width: w, height: h } });
      }
    },
  });
  flushRun();
  st.destroy();
  // Skip anything overlapping an existing field.
  const existing = page.getWidgets().map((w) => w.getBounds());
  page.destroy();
  const overlaps = (r: R) => existing.some(([x0, y0, x1, y1]) => r.x + ox < x1 && r.x + ox + r.width > x0 && r.y + oy < y1 && r.y + oy + r.height > y0);
  const unique: typeof found = [];
  for (const f of found) {
    if (overlaps(f.rect)) continue;
    if (unique.some((u) => Math.abs(u.rect.x - f.rect.x) < 3 && Math.abs(u.rect.y - f.rect.y) < 6)) continue;
    unique.push(f);
  }
  return unique;
}
