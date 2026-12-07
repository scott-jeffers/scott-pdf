// Editing existing text, conversion to and from other formats, and PDF/A.

import * as mupdf from "mupdf";
import type { PageStructure, PdfaReport, TextRun } from "./protocol";

// ---- Reading text with styles ------------------------------------------------

interface CharInfo {
  c: string;
  quad: mupdf.Quad;
  origin: mupdf.Point;
  font: mupdf.Font;
  size: number;
  color: number[];
}

interface LineInfo {
  chars: CharInfo[];
  bbox: mupdf.Rect;
  dir: mupdf.Point;
}

function readLines(page: mupdf.Page, images?: (bbox: mupdf.Rect, image: mupdf.Image) => void): { blocks: LineInfo[][] } {
  const st = page.toStructuredText(images ? "preserve-images,preserve-whitespace" : "preserve-whitespace");
  const blocks: LineInfo[][] = [];
  let block: LineInfo[] | null = null;
  let line: LineInfo | null = null;
  st.walk({
    onImageBlock(bbox, _t, image) {
      images?.(bbox, image);
    },
    beginTextBlock() {
      block = [];
    },
    beginLine(bbox, _w, dir) {
      line = { chars: [], bbox, dir };
    },
    onChar(c, origin, font, size, quad, color) {
      line?.chars.push({ c, quad, origin, font, size, color });
    },
    endLine() {
      if (line && block && line.chars.length) block.push(line);
      line = null;
    },
    endTextBlock() {
      if (block && block.length) blocks.push(block);
      block = null;
    },
  });
  st.destroy();
  return { blocks };
}

function rgbOf(color: number[]): [number, number, number] {
  if (color.length === 1) return [color[0], color[0], color[0]];
  if (color.length === 4) return [(1 - color[0]) * (1 - color[3]), (1 - color[1]) * (1 - color[3]), (1 - color[2]) * (1 - color[3])];
  if (color.length >= 3) return [color[0], color[1], color[2]];
  return [0, 0, 0];
}

function familyOf(font: mupdf.Font): "serif" | "sans" | "mono" {
  const name = font.getName().toLowerCase();
  if (font.isMono() || /courier|mono|consol/.test(name)) return "mono";
  if (font.isSerif() || /times|serif|roman|georgia|garamond|cambria|minion/.test(name)) return "serif";
  return "sans";
}

/** The line of text under a point, with its style, for editing. */
export function textAt(doc: mupdf.PDFDocument, index: number, x: number, y: number): TextRun | null {
  const page = doc.loadPage(index);
  const [ox, oy] = page.getBounds();
  const px = x + ox;
  const py = y + oy;
  const { blocks } = readLines(page);
  page.destroy();
  let best: LineInfo | null = null;
  let bestDist = Infinity;
  for (const b of blocks)
    for (const l of b) {
      const [x0, y0, x1, y1] = l.bbox;
      const dx = px < x0 ? x0 - px : px > x1 ? px - x1 : 0;
      const dy = py < y0 ? y0 - py : py > y1 ? py - y1 : 0;
      const d = Math.hypot(dx, dy);
      if (d < bestDist) {
        bestDist = d;
        best = l;
      }
    }
  if (!best || bestDist > 4) return null;
  return runFromLine(best, ox, oy);
}

function runFromLine(line: LineInfo, ox: number, oy: number): TextRun {
  const first = line.chars.find((c) => c.c.trim()) ?? line.chars[0];
  const [x0, y0, x1, y1] = line.bbox;
  return {
    text: line.chars.map((c) => c.c).join("").replace(/\s+$/, ""),
    rect: { x: x0 - ox, y: y0 - oy, width: x1 - x0, height: y1 - y0 },
    x: first.origin[0] - ox,
    baseline: first.origin[1] - oy,
    size: Math.round(first.size * 10) / 10,
    family: familyOf(first.font),
    bold: first.font.isBold() || /bold|black|heavy|semibold/i.test(first.font.getName()),
    italic: first.font.isItalic() || /italic|oblique/i.test(first.font.getName()),
    color: rgbOf(first.color),
    horizontal: Math.abs(line.dir[1]) < 0.01 && line.dir[0] > 0,
  };
}

export function searchRegex(find: string, matchCase: boolean, wholeWord: boolean): RegExp {
  const esc = find.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(wholeWord ? `(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])` : esc, matchCase ? "gu" : "giu");
}

/** Search with options; returns rectangles per match, page-relative. */
export function searchPage(doc: mupdf.Document, index: number, re: RegExp): { x: number; y: number; width: number; height: number }[][] {
  const page = doc.loadPage(index);
  const [ox, oy] = page.getBounds();
  const { blocks } = readLines(page);
  page.destroy();
  const hits: { x: number; y: number; width: number; height: number }[][] = [];
  for (const b of blocks)
    for (const l of b) {
      const text = l.chars.map((c) => c.c).join("");
      const offsets: number[] = [];
      let o = 0;
      for (const c of l.chars) {
        offsets.push(o);
        o += c.c.length;
      }
      re.lastIndex = 0;
      for (const m of text.matchAll(re)) {
        const start = m.index!;
        const end = start + m[0].length;
        const chars = l.chars.filter((_, k) => offsets[k] >= start && offsets[k] < end);
        if (!chars.length) continue;
        const xs = chars.flatMap((c) => [c.quad[0], c.quad[2], c.quad[4], c.quad[6]]);
        const ys = chars.flatMap((c) => [c.quad[1], c.quad[3], c.quad[5], c.quad[7]]);
        const x0 = Math.min(...xs);
        const y0 = Math.min(...ys);
        hits.push([{ x: x0 - ox, y: y0 - oy, width: Math.max(...xs) - x0, height: Math.max(...ys) - y0 }]);
      }
    }
  return hits;
}

/** Replace every match line by line. Returns the number of replacements. */
export function findReplace(
  doc: mupdf.PDFDocument,
  pages: number[],
  re: RegExp,
  replacement: string,
  helpers: Parameters<typeof replaceText>[4],
): number {
  let count = 0;
  for (const i of pages) {
    const page = doc.loadPage(i);
    const [ox, oy] = page.getBounds();
    const { blocks } = readLines(page);
    page.destroy();
    const runs: { run: TextRun; text: string }[] = [];
    for (const b of blocks)
      for (const l of b) {
        const run = runFromLine(l, ox, oy);
        if (!run.horizontal) continue;
        re.lastIndex = 0;
        const matches = run.text.match(re);
        if (!matches) continue;
        count += matches.length;
        re.lastIndex = 0;
        runs.push({ run, text: run.text.replace(re, replacement) });
      }
    for (const r of runs) replaceText(doc, i, r.run, r.text, helpers);
  }
  return count;
}

// ---- Replacing text -----------------------------------------------------------

const BASE14: Record<string, string[]> = {
  sans: ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"],
  serif: ["Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic"],
  mono: ["Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"],
};

export function baseFontName(run: Pick<TextRun, "family" | "bold" | "italic">): string {
  return BASE14[run.family][(run.bold ? 1 : 0) + (run.italic ? 2 : 0)];
}

/**
 * Remove the text inside `rect` (only text: images and drawings stay) and
 * write new text in its place. Other pending redaction marks are left alone.
 */
export function replaceText(
  doc: mupdf.PDFDocument,
  index: number,
  run: TextRun,
  text: string,
  helpers: { addText(page: number, x: number, baseline: number, text: string, font: string, size: number, color: [number, number, number]): void },
): void {
  const pageObj = doc.findPage(index);
  // Set aside redaction marks the person made, so only ours is applied.
  const annots = pageObj.get("Annots");
  const parked: mupdf.PDFObject[] = [];
  if (annots.isArray()) {
    for (let i = annots.length - 1; i >= 0; i--) {
      const a = annots.get(i);
      const st = a.get("Subtype");
      if (st.isName() && st.asName() === "Redact") {
        parked.push(a);
        annots.delete(i);
      }
    }
  }
  const page = doc.loadPage(index);
  const [ox, oy] = page.getBounds();
  const r = run.rect;
  const red = page.createAnnotation("Redact");
  // A hair inside the line box, so neighbouring lines are untouched.
  red.setRect([r.x + ox, r.y + oy + r.height * 0.15, r.x + ox + r.width, r.y + oy + r.height * 0.85]);
  red.update();
  page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_NONE, mupdf.PDFPage.REDACT_LINE_ART_NONE, mupdf.PDFPage.REDACT_TEXT_REMOVE);
  page.destroy();
  const after = doc.findPage(index).get("Annots");
  if (parked.length) {
    if (after.isArray()) for (const a of parked.reverse()) after.push(a);
    else {
      const arr = doc.newArray();
      for (const a of parked.reverse()) arr.push(a);
      doc.findPage(index).put("Annots", arr);
    }
  }
  if (text.trim()) helpers.addText(index, run.x, run.baseline, text, baseFontName(run), run.size, run.color);
}

// ---- Structure for export (Word, Excel, PowerPoint, Markdown) -----------------

export function pageStructure(doc: mupdf.Document, index: number, withImages: boolean): PageStructure {
  const page = doc.loadPage(index);
  const [ox, oy, ox1, oy1] = page.getBounds();
  const images: PageStructure["blocks"] = [];
  const { blocks } = readLines(
    page,
    withImages
      ? (bbox, image) => {
          try {
            let pix = image.toPixmap();
            if (pix.getColorSpace()?.getNumberOfComponents() === 4 || pix.getAlpha()) pix = pix.convertToColorSpace(mupdf.ColorSpace.DeviceRGB, true);
            const png = pix.asPNG().slice();
            images.push({ kind: "image", x: bbox[0] - ox, y: bbox[1] - oy, width: bbox[2] - bbox[0], height: bbox[3] - bbox[1], png: png.buffer });
          } catch {
            /* unsupported image: skip */
          }
        }
      : undefined,
  );
  page.destroy();
  const out: PageStructure["blocks"] = [...images];
  for (const b of blocks) {
    const lines = b.map((l) => {
      const runs: { text: string; size: number; bold: boolean; italic: boolean; color: [number, number, number]; family: string }[] = [];
      for (const ch of l.chars) {
        const style = {
          size: Math.round(ch.size * 2) / 2,
          bold: ch.font.isBold() || /bold|black|heavy/i.test(ch.font.getName()),
          italic: ch.font.isItalic() || /italic|oblique/i.test(ch.font.getName()),
          color: rgbOf(ch.color),
          family: familyOf(ch.font),
        };
        const last = runs[runs.length - 1];
        if (last && last.size === style.size && last.bold === style.bold && last.italic === style.italic && last.color.join() === style.color.join()) last.text += ch.c;
        else runs.push({ text: ch.c, ...style });
      }
      // Cells: split where there's a big horizontal gap (for tables and spreadsheets).
      const cells: { x: number; text: string }[] = [];
      let prevRight = -Infinity;
      for (const ch of l.chars) {
        const left = Math.min(ch.quad[0], ch.quad[4]);
        const right = Math.max(ch.quad[2], ch.quad[6]);
        if (!cells.length || left - prevRight > ch.size * 1.5) cells.push({ x: left - ox, text: "" });
        cells[cells.length - 1].text += ch.c;
        if (ch.c.trim()) prevRight = right;
      }
      return {
        x: l.bbox[0] - ox,
        y: l.bbox[1] - oy,
        width: l.bbox[2] - l.bbox[0],
        height: l.bbox[3] - l.bbox[1],
        runs,
        cells: cells.map((c) => ({ x: c.x, text: c.text.trim() })).filter((c) => c.text),
      };
    });
    out.push({ kind: "text", x: b[0].bbox[0] - ox, y: b[0].bbox[1] - oy, lines });
  }
  out.sort((a, b) => a.y - b.y || a.x - b.x);
  return { width: ox1 - ox, height: oy1 - oy, blocks: out };
}

// ---- Other formats into PDF ----------------------------------------------------

/** Lay out HTML, text, Office or e-book files and write them as a PDF. */
export function reflowToPdf(data: ArrayBuffer, mime: string, width = 612, height = 792, em = 11): mupdf.PDFDocument {
  const src = mupdf.Document.openDocument(new Uint8Array(data), mime);
  try {
    src.layout(width, height, em); // reflowable formats only; fixed-layout ignores it
  } catch {
    /* not reflowable */
  }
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
  const pdf = mupdf.Document.openDocument(buf.asUint8Array().slice(), "application/pdf").asPDF()!;
  buf.destroy();
  return pdf;
}

// ---- PDF/A ---------------------------------------------------------------------

const BASE14_NAMES = new Set([
  "Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique", "Times-Roman", "Times-Bold", "Times-Italic",
  "Times-BoldItalic", "Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique", "Symbol", "ZapfDingbats",
]);

function isEmbedded(font: mupdf.PDFObject): boolean {
  const f = font.resolve();
  const sub = f.get("Subtype").isName() ? f.get("Subtype").asName() : "";
  if (sub === "Type3") return true;
  if (sub === "Type0") {
    const kid = f.get("DescendantFonts").get(0);
    return kid ? isEmbedded(kid) : false;
  }
  const fd = f.get("FontDescriptor");
  return !fd.isNull() && (!fd.get("FontFile").isNull() || !fd.get("FontFile2").isNull() || !fd.get("FontFile3").isNull());
}

/** A small sRGB ICC profile (v2, gamma 2.2), built here so nothing is downloaded. */
function srgbIcc(): Uint8Array {
  const tags: [string, Uint8Array][] = [];
  const be = (n: number, bytes: number) => {
    const a = new Uint8Array(bytes);
    for (let i = bytes - 1; i >= 0; i--) {
      a[i] = n & 255;
      n = Math.floor(n / 256);
    }
    return a;
  };
  const s15 = (v: number) => be((Math.round(v * 65536) + 0x100000000) % 0x100000000, 4);
  const cat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  };
  const ascii = (s: string) => new TextEncoder().encode(s);
  const xyz = (x: number, y: number, z: number) => cat(ascii("XYZ "), be(0, 4), s15(x), s15(y), s15(z));
  const curv = cat(ascii("curv"), be(0, 4), be(1, 4), be(Math.round(2.2 * 256), 2));
  const desc = (() => {
    const t = ascii("sRGB (ScottPDF)\0");
    return cat(ascii("desc"), be(0, 4), be(t.length, 4), t, be(0, 4), be(0, 4), be(0, 2), be(0, 1), new Uint8Array(67));
  })();
  tags.push(["desc", desc], ["cprt", cat(ascii("text"), be(0, 4), ascii("No copyright, use freely\0"))]);
  tags.push(["wtpt", xyz(0.9642, 1, 0.8249)], ["rXYZ", xyz(0.4361, 0.2225, 0.0139)], ["gXYZ", xyz(0.3851, 0.7169, 0.0971)], ["bXYZ", xyz(0.1431, 0.0606, 0.7141)]);
  tags.push(["rTRC", curv], ["gTRC", curv], ["bTRC", curv]);
  const tableSize = 4 + tags.length * 12;
  let offset = 128 + tableSize;
  const entries: Uint8Array[] = [];
  const datas: Uint8Array[] = [];
  const seen = new Map<Uint8Array, number>();
  for (const [sig, data] of tags) {
    let off = seen.get(data);
    if (off === undefined) {
      off = offset;
      seen.set(data, off);
      const padded = cat(data, new Uint8Array((4 - (data.length % 4)) % 4));
      datas.push(padded);
      offset += padded.length;
    }
    entries.push(cat(ascii(sig), be(off, 4), be(data.length, 4)));
  }
  const header = cat(
    be(offset, 4), be(0, 4), be(0x02100000, 4), ascii("mntr"), ascii("RGB "), ascii("XYZ "),
    be(2026, 2), be(1, 2), be(1, 2), be(0, 2), be(0, 2), be(0, 2),
    ascii("acsp"), be(0, 4), be(0, 4), be(0, 4), be(0, 4), be(0, 8), be(0, 4),
    s15(0.9642), s15(1), s15(0.8249), be(0, 4), new Uint8Array(44),
  );
  return cat(header, be(tags.length, 4), ...entries, ...datas);
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function makePdfa(doc: mupdf.PDFDocument): PdfaReport {
  const fixed: string[] = [];
  const problems: string[] = [];
  const root = doc.getTrailer().get("Root");

  // 1. Things PDF/A forbids.
  const names = root.get("Names");
  if (!names.isNull() && (!names.get("JavaScript").isNull() || !names.get("EmbeddedFiles").isNull())) {
    names.delete("JavaScript");
    names.delete("EmbeddedFiles");
    fixed.push("Removed scripts and attached files");
  }
  root.delete("AA");
  const oa = root.get("OpenAction");
  if (oa.isDictionary() && oa.get("S").isName() && oa.get("S").asName() === "JavaScript") root.delete("OpenAction");

  // 2. Fonts: embed standard fonts that aren't; report the rest.
  const n = doc.countPages();
  const replaced = new Map<number, boolean>();
  const missing = new Set<string>();
  for (let i = 0; i < n; i++) {
    const page = doc.findPage(i);
    const fonts = page.getInheritable("Resources").get("Font");
    if (!fonts.isDictionary()) continue;
    fonts.forEach((ref, key) => {
      const num = ref.isIndirect() ? ref.asIndirect() : -1;
      if (replaced.has(num) || isEmbedded(ref)) return;
      const f = ref.resolve();
      const base = f.get("BaseFont").isName() ? f.get("BaseFont").asName().replace(/^[A-Z]{6}\+/, "") : "";
      const sub = f.get("Subtype").isName() ? f.get("Subtype").asName() : "";
      const std = base.replace(/,Bold$/, "-Bold").replace(/^Arial/, "Helvetica").replace(/^TimesNewRoman(PS)?(MT)?/, "Times-Roman").replace(/^CourierNew/, "Courier");
      if (sub === "Type1" && BASE14_NAMES.has(std) && std !== "Symbol" && std !== "ZapfDingbats") {
        const embedded = doc.addSimpleFont(new mupdf.Font(std), "Latin");
        fonts.put(key as string, embedded);
        replaced.set(num, true);
      } else missing.add(base || "unnamed font");
    });
  }
  if (replaced.size) fixed.push(`Embedded ${replaced.size} standard font${replaced.size === 1 ? "" : "s"}`);
  for (const m of missing) problems.push(`Font “${m}” isn't embedded and can't be embedded automatically`);

  // 3. Annotations must print and have appearances.
  let annotFixes = 0;
  for (let i = 0; i < n; i++) {
    const page = doc.loadPage(i);
    for (const a of page.getAnnotations()) {
      const o = a.getObject();
      const t = a.getType();
      if (t === "Popup" || t === "Link") continue;
      const flags = o.get("F").isNumber() ? o.get("F").asNumber() : 0;
      if (!(flags & 4) || flags & 3) {
        o.put("F", (flags | 4) & ~3);
        annotFixes++;
      }
      if (o.get("AP").isNull()) {
        a.update();
        annotFixes++;
      }
    }
    page.destroy();
  }
  if (annotFixes) fixed.push("Made markup printable with appearances");

  // 4. Output intent with an sRGB profile.
  const icc = doc.addStream(srgbIcc(), { N: 3 });
  const intent = doc.newDictionary();
  intent.put("Type", doc.newName("OutputIntent"));
  intent.put("S", doc.newName("GTS_PDFA1"));
  intent.put("OutputConditionIdentifier", doc.newString("sRGB"));
  intent.put("Info", doc.newString("sRGB IEC61966-2.1"));
  intent.put("DestOutputProfile", icc);
  const intents = doc.newArray();
  intents.push(doc.addObject(intent));
  root.put("OutputIntents", intents);
  fixed.push("Added an sRGB output intent");

  // 5. XMP metadata declaring PDF/A-2B, matching the document info.
  const info = (k: string) => doc.getMetaData("info:" + k) ?? "";
  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  doc.setMetaData("info:Producer", "ScottPDF (MuPDF)");
  doc.setMetaData("info:ModDate", "D:" + now.replace(/[-:TZ]/g, "") + "Z");
  const title = info("Title");
  const author = info("Author");
  const xmp = `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
<pdfaid:part>2</pdfaid:part>
<pdfaid:conformance>B</pdfaid:conformance>
${title ? `<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xmlEscape(title)}</rdf:li></rdf:Alt></dc:title>` : ""}
${author ? `<dc:creator><rdf:Seq><rdf:li>${xmlEscape(author)}</rdf:li></rdf:Seq></dc:creator>` : ""}
<xmp:ModifyDate>${now}</xmp:ModifyDate>
<xmp:MetadataDate>${now}</xmp:MetadataDate>
<pdf:Producer>ScottPDF (MuPDF)</pdf:Producer>
</rdf:Description>
</rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
  const meta = doc.addRawStream(new TextEncoder().encode(xmp), { Type: doc.newName("Metadata"), Subtype: doc.newName("XML") });
  root.put("Metadata", meta);
  fixed.push("Added PDF/A-2B identification metadata");

  // 6. Transparency groups and device colours aren't checked here.
  return { fixed, problems };
}
