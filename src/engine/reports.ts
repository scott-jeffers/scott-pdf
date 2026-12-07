// Checks and reports: PDF/A and accessibility checks, measurement totals,
// visual comparison documents, and HTML → PDF for summary reports.

import * as mupdf from "mupdf";
import type { CheckReport, MeasureItem } from "./protocol";

export function checkDocument(doc: mupdf.PDFDocument): CheckReport {
  const root = doc.getTrailer().get("Root");
  const pdfa: CheckReport["pdfa"] = [];
  const a11y: CheckReport["a11y"] = [];
  const item = (list: CheckReport["pdfa"], ok: boolean, text: string) => list.push({ ok, text });

  // ---- PDF/A ----
  const meta = root.get("Metadata");
  let xmp = "";
  try {
    if (meta.isStream()) xmp = meta.readStream().asString();
  } catch {
    /* unreadable */
  }
  const part = /pdfaid:part[>="']+\s*(\d)/.exec(xmp)?.[1];
  item(pdfa, !!part, part ? `Declares PDF/A-${part}${/pdfaid:conformance[>="']+\s*([ABU])/i.exec(xmp)?.[1] ?? ""}` : "Doesn't declare PDF/A in its metadata");
  item(pdfa, (doc.getMetaData("encryption") ?? "None").startsWith("None"), "Not encrypted");
  const intents = root.get("OutputIntents");
  item(pdfa, intents.isArray() && intents.length > 0, "Has a color output intent");
  const names = root.get("Names");
  item(pdfa, !names.isDictionary() || names.get("JavaScript").isNull(), "No JavaScript");
  item(pdfa, !names.isDictionary() || names.get("EmbeddedFiles").isNull(), "No attached files (allowed only in PDF/A-3)");
  const unembedded = new Set<string>();
  let annotsWithoutAppearance = 0;
  const n = doc.countPages();
  for (let i = 0; i < n; i++) {
    const page = doc.findPage(i);
    const fonts = page.getInheritable("Resources").get("Font");
    if (fonts.isDictionary())
      fonts.forEach((f) => {
        const r = f.resolve();
        const sub = r.get("Subtype").isName() ? r.get("Subtype").asName() : "";
        if (sub === "Type3") return;
        const kids = r.get("DescendantFonts");
        const desc = sub === "Type0" ? (kids.isArray() && kids.length ? kids.get(0).resolve().get("FontDescriptor") : r.get("FontDescriptor")) : r.get("FontDescriptor");
        const embedded = !desc.isNull() && (!desc.get("FontFile").isNull() || !desc.get("FontFile2").isNull() || !desc.get("FontFile3").isNull());
        if (!embedded) unembedded.add(r.get("BaseFont").isName() ? r.get("BaseFont").asName() : "unnamed");
      });
    const annots = page.get("Annots");
    if (annots.isArray())
      annots.forEach((a) => {
        const st = a.get("Subtype");
        if (st.isName() && st.asName() !== "Popup" && st.asName() !== "Link" && a.get("AP").isNull()) annotsWithoutAppearance++;
      });
  }
  item(pdfa, unembedded.size === 0, unembedded.size ? `Fonts not embedded: ${[...unembedded].slice(0, 6).join(", ")}${unembedded.size > 6 ? "…" : ""}` : "All fonts embedded");
  item(pdfa, annotsWithoutAppearance === 0, annotsWithoutAppearance ? `${annotsWithoutAppearance} markup item(s) without a fixed appearance` : "All markup has fixed appearances");

  // ---- Accessibility ----
  const markInfo = root.get("MarkInfo");
  const marked = markInfo.isDictionary() ? markInfo.get("Marked") : markInfo;
  const tagged = !root.get("StructTreeRoot").isNull() && marked.isBoolean() && marked.asBoolean();
  item(a11y, tagged, tagged ? "Tagged PDF (has a reading structure)" : "Not tagged: screen readers have to guess the reading order");
  const lang = root.get("Lang");
  item(a11y, lang.isString() && !!lang.asString().trim(), lang.isString() && lang.asString().trim() ? `Language set (${lang.asString()})` : "Document language not set");
  const title = doc.getMetaData("info:Title")?.trim();
  item(a11y, !!title, title ? `Title set (“${title}”)` : "No document title");
  const vp = root.get("ViewerPreferences");
  const shows = vp.isDictionary() && vp.get("DisplayDocTitle").isBoolean() && vp.get("DisplayDocTitle").asBoolean();
  item(a11y, shows, shows ? "Title shown in the window bar" : "Window bar shows the file name instead of the title");
  let textPages = 0;
  for (let i = 0; i < Math.min(n, 20); i++) {
    const p = doc.loadPage(i);
    const st = p.toStructuredText("");
    if (st.asText().trim().length > 20) textPages++;
    st.destroy();
    p.destroy();
  }
  item(a11y, textPages > 0, textPages ? "Has real text (not only images)" : "Looks like scanned images only: run OCR so text can be read aloud");
  const outline = root.get("Outlines");
  item(a11y, n < 10 || !outline.isNull(), n < 10 || !outline.isNull() ? "Has bookmarks for navigation" : "Long document without bookmarks");
  return { pdfa, a11y };
}

export function setAccessibilityBasics(doc: mupdf.PDFDocument, lang: string, title: string): void {
  const root = doc.getTrailer().get("Root");
  if (lang) root.put("Lang", doc.newString(lang));
  if (title) doc.setMetaData("info:Title", title);
  let vp = root.get("ViewerPreferences");
  if (!vp.isDictionary()) {
    root.put("ViewerPreferences", doc.newDictionary());
    vp = root.get("ViewerPreferences");
  }
  vp.put("DisplayDocTitle", true);
}

export function listMeasurements(doc: mupdf.PDFDocument): MeasureItem[] {
  const out: MeasureItem[] = [];
  const n = doc.countPages();
  for (let i = 0; i < n; i++) {
    const annots = doc.findPage(i).get("Annots");
    if (!annots.isArray()) continue;
    annots.forEach((a) => {
      const v = a.get("SPDFMeasure");
      if (!v.isArray() || v.length < 3) return;
      out.push({ page: i, kind: v.get(2).asString(), value: v.get(0).asNumber(), unit: v.get(1).asString(), label: a.get("Contents").isString() ? a.get("Contents").asString() : "" });
    });
  }
  return out;
}

/** Lay out HTML into PDF bytes without touching the open document. */
export function htmlToPdf(html: string): ArrayBuffer {
  const src = mupdf.Document.openDocument(new TextEncoder().encode(html), "text/html");
  src.layout(612, 792, 10);
  const buf = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(buf, "pdf", "");
  const n = src.countPages();
  for (let i = 0; i < n; i++) {
    const page = src.loadPage(i);
    const dev = writer.beginPage(page.getBounds());
    page.run(dev, mupdf.Matrix.identity);
    writer.endPage();
    page.destroy();
  }
  writer.close();
  src.destroy();
  const out = buf.asUint8Array().slice().buffer;
  buf.destroy();
  return out;
}

function grayPage(page: mupdf.Page, scale: number): { px: Uint8Array; w: number; h: number } {
  const pix = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceGray, false, true);
  const w = pix.getWidth();
  const h = pix.getHeight();
  const stride = pix.getStride();
  const src = pix.getPixels();
  const px = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) px.set(src.subarray(y * stride, y * stride + w), y * w);
  pix.destroy();
  return { px, w, h };
}

/**
 * A comparison document: "overlay" draws the other version in red and this
 * version in blue on one page (shared parts look black); "side-by-side" puts
 * them next to each other.
 */
export function visualCompare(doc: mupdf.PDFDocument, other: mupdf.Document, mode: "overlay" | "side-by-side"): ArrayBuffer {
  const out = new mupdf.PDFDocument();
  const n = Math.max(doc.countPages(), other.countPages());
  const scale = 1.5;
  for (let i = 0; i < n; i++) {
    const a = i < doc.countPages() ? grayPage(doc.loadPage(i), scale) : null;
    const b = i < other.countPages() ? grayPage(other.loadPage(i), scale) : null;
    const w = mode === "overlay" ? Math.max(a?.w ?? 0, b?.w ?? 0) : (b?.w ?? a!.w) + (a?.w ?? b!.w) + 20;
    const h = Math.max(a?.h ?? 0, b?.h ?? 0);
    const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], false);
    pix.clear(255);
    const dst = pix.getPixels();
    const stride = pix.getStride();
    const put = (img: { px: Uint8Array; w: number; h: number }, x0: number, tint: [number, number, number] | null) => {
      for (let y = 0; y < img.h; y++)
        for (let x = 0; x < img.w; x++) {
          const g = img.px[y * img.w + x];
          const o = y * stride + (x + x0) * 3;
          if (!tint) {
            dst[o] = dst[o + 1] = dst[o + 2] = g;
          } else if (g < 250) {
            // Darken toward the tint; where both versions have ink it goes dark.
            const k = 1 - g / 255;
            for (let c = 0; c < 3; c++) dst[o + c] = Math.round(dst[o + c] * (1 - k * (1 - tint[c] / 255)));
          }
        }
    };
    if (mode === "overlay") {
      if (b) put(b, 0, [220, 40, 40]); // other version: red
      if (a) put(a, 0, [40, 90, 230]); // this version: blue
    } else {
      if (b) put(b, 0, null);
      if (a) put(a, (b?.w ?? a.w) + 20, null);
    }
    const img = new mupdf.Image(pix);
    const ref = out.addImage(img);
    const pw = w / scale;
    const ph = h / scale;
    out.insertPage(-1, out.addPage([0, 0, pw, ph], 0, { XObject: { Im0: ref } }, `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`));
    pix.destroy();
  }
  const buf = out.saveToBuffer("garbage=3,compress=yes,objstms=yes");
  const bytes = buf.asUint8Array().slice().buffer;
  buf.destroy();
  out.destroy();
  return bytes;
}
