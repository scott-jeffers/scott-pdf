// Editing existing page text: whole paragraphs, re-flowed, in the PDF's own
// embedded font where it has the letters needed (a similar standard font
// fills in any it lacks).

import * as mupdf from "mupdf";
import type { TextBlock, TextRun } from "./protocol";

export interface TextWriter {
  /** Resource key for a font on a page: an embedded font from the document, or a standard font by name. */
  fontKey(index: number, font: mupdf.Font | string): string | null;
  /** Append content to a page, in reading space (top-left origin, y down already flipped by the caller's matrix). */
  write(index: number, content: string): void;
  /** Height of the page in reading space, to flip y. */
  pageHeight(index: number): number;
  standardFont(name: string): mupdf.Font;
}

interface Char {
  c: string;
  quad: mupdf.Quad;
  origin: mupdf.Point;
  font: mupdf.Font;
  size: number;
  color: number[];
  /** Drawn invisibly (text render mode 3), like the recognized-text layer over a scan. */
  hidden?: boolean;
}

interface Line {
  chars: Char[];
  bbox: mupdf.Rect;
  dir: mupdf.Point;
}

function readBlocks(page: mupdf.PDFPage): Line[][] {
  const st = page.toStructuredText("preserve-whitespace");
  const blocks: Line[][] = [];
  let block: Line[] | null = null;
  let line: Line | null = null;
  st.walk({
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
      if (line && block && line.chars.some((c) => c.c.trim())) block.push(line);
      line = null;
    },
    endTextBlock() {
      if (block?.length) blocks.push(block);
      block = null;
    },
  });
  st.destroy();
  markHidden(page, blocks);
  return blocks;
}

/** Flag the characters that are drawn invisibly (OCR text sits invisibly over the scanned picture). */
function markHidden(page: mupdf.PDFPage, blocks: Line[][]): void {
  const at = new Set<string>();
  const key = (x: number, y: number) => `${Math.round(x * 10)}|${Math.round(y * 10)}`;
  const dev = new mupdf.Device({
    ignoreText(text, ctm) {
      text.walk({
        showGlyph(_f, trm) {
          const [a, b, c, d, e, f] = ctm;
          at.add(key(trm[4] * a + trm[5] * c + e, trm[4] * b + trm[5] * d + f));
        },
      });
    },
  });
  page.run(dev, mupdf.Matrix.identity);
  dev.close();
  if (!at.size) return;
  for (const b of blocks) for (const l of b) for (const ch of l.chars) if (at.has(key(ch.origin[0], ch.origin[1]))) ch.hidden = true;
}

/**
 * Where the scanned lettering under a recognized line sits: its baseline, and
 * the font size whose capital (or x-) height matches it. Null if unclear.
 */
/**
 * Stroke width ÷ text size above which scanned lettering counts as bold. Rendered and
 * rescanned at 150–300 dpi, Helvetica and Times measure 0.084–0.107 and their bold
 * faces 0.131–0.171.
 */
const BOLD_WEIGHT = 0.12;

export function scannedInk(page: mupdf.PDFPage, bbox: mupdf.Rect, baseline: number, text: string): { baseline: number; size: number; weight: number } | null {
  const scale = 4;
  const [x0, y0, x1, y1] = bbox;
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [Math.floor(x0 * scale), Math.floor(y0 * scale), Math.ceil(x1 * scale), Math.ceil(y1 * scale)], false);
  pix.clear(255);
  const dev = new mupdf.DrawDevice(mupdf.Matrix.scale(scale, scale), pix);
  page.run(dev, mupdf.Matrix.identity);
  dev.close();
  const w = pix.getWidth();
  const h = pix.getHeight();
  const px = pix.getPixels();
  const rows: number[] = [];
  for (let j = 0; j < h; j++) {
    let n = 0;
    for (let i = 0; i < w; i++) if (px[j * w + i] < 128) n++;
    rows.push(n > w * 0.6 ? 0 : n); // an underline or a drawing line, not lettering
  }
  const ref = [...rows].sort((a, b) => a - b)[Math.floor(rows.length * 0.9)] ?? 0;
  if (ref < 2) {
    pix.destroy();
    return null;
  }
  // Lettering of a label above or below can reach into the box. Take the band
  // of rows whose ink spans the phrase's width best (then the one nearest the
  // recognized baseline, which is only rough).
  const on = rows.map((n) => n >= ref * 0.15);
  const b0 = (baseline - y0) * scale;
  let top = -1;
  let end = -1;
  let best = -Infinity;
  for (let j = 0; j < h; ) {
    if (!on[j]) {
      j++;
      continue;
    }
    let k = j;
    while (k < h && (on[k] || on[k + 1])) k++;
    let cols = 0;
    for (let i = 0; i < w; i++) {
      for (let r = j; r < k; r++)
        if (px[r * w + i] < 128) {
          cols++;
          break;
        }
    }
    const d = b0 < j ? j - b0 : b0 > k ? b0 - k : 0;
    const score = Math.round((cols / w) * 10) - d / (h || 1);
    if (score > best) {
      best = score;
      top = j;
      end = k;
    }
    j = k + 1;
  }
  // The tops of capitals and ascenders can be too sparse to pass (a phrase with one
  // capital): rows of ink right above the band, up to an ascender's height, belong to it.
  if (top > 0) {
    const reach = Math.ceil((end - top) * 0.6);
    let j = top;
    while (j > 0 && top - (j - 1) <= reach && rows[j - 1] > 0) j--;
    top = j;
  }
  // Stroke weight: the typical width of a dark run across the lettering (mostly the
  // stems), so bold scanned lettering can stay bold when it's retyped.
  const runs: number[] = [];
  for (let j = Math.max(0, top); j < end; j++) {
    let run = 0;
    for (let i = 0; i <= w; i++) {
      if (i < w && px[j * w + i] < 128) run++;
      else if (run) {
        runs.push(run);
        run = 0;
      }
    }
  }
  runs.sort((a, b) => a - b);
  const stroke = runs.length ? runs[Math.floor(runs.length / 2)] / scale : 0;
  pix.destroy();
  // Tops of capitals are sparse; descenders are sparser than the body of the letters.
  let bottom = -1;
  for (let j = end - 1; j >= top && top >= 0; j--)
    if (rows[j] >= ref * 0.35) {
      bottom = j + 1;
      break;
    }
  const inkH = (bottom - top) / scale;
  if (top < 0 || bottom <= top || inkH < 2 || inkH > (y1 - y0) * 1.05) return null;
  const tall = /[A-Z0-9bdfhklt]/.test(text);
  const size = inkH / (tall ? 0.72 : 0.52);
  return { baseline: Math.floor(y0 * scale) / scale + bottom / scale, size, weight: stroke / size };
}

/**
 * Recognized (OCR) text is laid out word by word over a drawing, so MuPDF often
 * puts far-apart labels on one line, and stacks unrelated labels into one block.
 * Split lines at wide gaps and keep just the phrase under the point.
 */
function ocrPhrase(block: Line[], px: number, py: number): { lines: Line[]; dist: number } {
  const segs: Line[] = [];
  for (const l of block) {
    let cur: Char[] = [];
    let lastRight = -Infinity;
    const flush = () => {
      while (cur.length && !cur[cur.length - 1].c.trim()) cur.pop();
      if (cur.length) {
        const xs = cur.flatMap((c) => [c.quad[0], c.quad[2], c.quad[4], c.quad[6]]);
        segs.push({ chars: cur, bbox: [Math.min(...xs), l.bbox[1], Math.max(...xs), l.bbox[3]], dir: l.dir });
      }
      cur = [];
    };
    for (const ch of l.chars) {
      if (!ch.c.trim()) {
        if (cur.length) cur.push(ch);
        continue;
      }
      const left = Math.min(ch.quad[0], ch.quad[4]);
      if (cur.length && left - lastRight > ch.size * 1.2) flush();
      cur.push(ch);
      lastRight = Math.max(ch.quad[2], ch.quad[6]);
    }
    flush();
  }
  const distTo = (l: Line) => {
    const [x0, y0, x1, y1] = l.bbox;
    return Math.hypot(px < x0 ? x0 - px : px > x1 ? px - x1 : 0, py < y0 ? y0 - py : py > y1 ? py - y1 : 0);
  };
  let hit = segs[0];
  for (const s of segs) if (distTo(s) < distTo(hit)) hit = s;
  if (!hit) return { lines: [], dist: Infinity };
  return { lines: [hit], dist: distTo(hit) };
}

const rgbOf = (color: number[]): [number, number, number] =>
  color.length === 1
    ? [color[0], color[0], color[0]]
    : color.length === 4
      ? [(1 - color[0]) * (1 - color[3]), (1 - color[1]) * (1 - color[3]), (1 - color[2]) * (1 - color[3])]
      : color.length >= 3
        ? [color[0], color[1], color[2]]
        : [0, 0, 0];

function familyOf(font: mupdf.Font): "serif" | "sans" | "mono" {
  const name = font.getName().toLowerCase();
  if (font.isMono() || /courier|mono|consol/.test(name)) return "mono";
  if (font.isSerif() || /times|serif|roman|georgia|garamond|cambria|minion/.test(name)) return "serif";
  return "sans";
}

const BASE14: Record<string, string[]> = {
  sans: ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"],
  serif: ["Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic"],
  mono: ["Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"],
};

export function standardFontFor(style: { family: "serif" | "sans" | "mono"; bold: boolean; italic: boolean }): string {
  return BASE14[style.family][(style.bold ? 1 : 0) + (style.italic ? 2 : 0)];
}

const isBold = (f: mupdf.Font) => f.isBold() || /bold|black|heavy|semibold/i.test(f.getName());
const isItalic = (f: mupdf.Font) => f.isItalic() || /italic|oblique/i.test(f.getName());

function lineText(l: Line): string {
  return l.chars
    .map((c) => c.c)
    .join("")
    .replace(/\s+$/, "");
}

/** The paragraph (text block) under a point, with its dominant style and layout. */
export function blockAt(doc: mupdf.PDFDocument, index: number, x: number, y: number): TextBlock | null {
  const page = doc.loadPage(index);
  const [ox, oy] = page.getBounds();
  const blocks = readBlocks(page);
  page.destroy();
  const px = x + ox;
  const py = y + oy;
  let best: Line[] | null = null;
  let bestDist = Infinity;
  for (const b of blocks) {
    for (const l of b) {
      const [x0, y0, x1, y1] = l.bbox;
      const d = Math.hypot(px < x0 ? x0 - px : px > x1 ? px - x1 : 0, py < y0 ? y0 - py : py > y1 ? py - y1 : 0);
      if (d < bestDist) {
        bestDist = d;
        best = b;
      }
    }
  }
  if (!best || bestDist > 4) return null;
  let lines: Line[] = best;
  // Recognized text: edit just the phrase under the click; it's replaced by visible text.
  const shown = best.flatMap((l) => l.chars).filter((c) => c.c.trim());
  const ocr = shown.length > 0 && shown.filter((c) => c.hidden).length > shown.length / 2;
  if (ocr) {
    const phrase = ocrPhrase(best, px, py);
    if (phrase.dist > 4) return null;
    lines = phrase.lines;
  }
  const horizontal = lines.every((l) => Math.abs(l.dir[1]) < 0.01 && l.dir[0] > 0);

  // Dominant style: the font, size and colour used by the most characters.
  const tally = new Map<string, { n: number; ch: Char }>();
  for (const l of lines)
    for (const ch of l.chars) {
      if (!ch.c.trim()) continue;
      const k = `${ch.font.getName()}|${Math.round(ch.size * 10)}|${ch.color.join()}`;
      const t = tally.get(k);
      if (t) t.n++;
      else tally.set(k, { n: 1, ch });
    }
  const main = [...tally.values()].sort((a, b) => b.n - a.n)[0]?.ch ?? lines[0].chars[0];
  const mixed = tally.size > 1;

  const x0 = Math.min(...lines.map((l) => l.bbox[0]));
  const x1 = Math.max(...lines.map((l) => l.bbox[2]));
  const y0 = Math.min(...lines.map((l) => l.bbox[1]));
  const y1 = Math.max(...lines.map((l) => l.bbox[3]));
  const baselines = lines.map((l) => (l.chars.find((c) => c.c.trim()) ?? l.chars[0]).origin[1]);
  const gaps = baselines.slice(1).map((b, i) => b - baselines[i]).filter((g) => g > 0);
  const sortedGaps = [...gaps].sort((a, b) => a - b);
  const lineGap = sortedGaps.length ? sortedGaps[Math.floor(sortedGaps.length / 2)] : main.size * 1.2;

  // Alignment from the line edges.
  const width = x1 - x0;
  const lefts = lines.map((l) => l.bbox[0] - x0);
  const rights = lines.map((l) => x1 - l.bbox[2]);
  const tol = Math.max(2, main.size * 0.3);
  let align: TextBlock["align"] = "left";
  if (lines.length > 1) {
    const allLeft = lefts.every((d) => d < tol);
    const bodyRight = rights.slice(0, -1).every((d) => d < tol);
    const centred = lines.every((_, i) => Math.abs(lefts[i] - rights[i]) < tol);
    if (allLeft && bodyRight && lines.length > 2) align = "justify";
    else if (!allLeft && centred) align = "center";
    else if (!allLeft && rights.every((d) => d < tol)) align = "right";
  }

  // Join lines into one paragraph; a much larger gap starts a new paragraph.
  let text = "";
  lines.forEach((l, i) => {
    const t = lineText(l);
    if (i === 0) text = t;
    else {
      const gap = baselines[i] - baselines[i - 1];
      if (gap > lineGap * 1.6) text += "\n" + t;
      else if (/[A-Za-z]-$/.test(text) && /^[a-z]/.test(t)) text = text.slice(0, -1) + t; // re-join a hyphenated word
      else text += " " + t;
    }
  });

  const fontName = main.font.getName();
  let stretch = 1;
  let size = main.size;
  let firstBaseline = baselines[0];
  let bold = isBold(main.font);
  if (ocr) {
    // OCR word boxes are rough, so size and place the new text from the scanned
    // lettering itself.
    const pg = doc.loadPage(index);
    const ink = scannedInk(pg, lines[0].bbox, baselines[0], lineText(lines[0]));
    pg.destroy();
    if (ink) {
      size = ink.size;
      firstBaseline = ink.baseline;
      // Recognized words come in one plain font: judge bold from the scanned strokes.
      bold = ink.weight > BOLD_WEIGHT;
    }
    // Drawings often use narrow lettering: narrow the font to match each line's width.
    const font = new mupdf.Font(standardFontFor({ family: familyOf(main.font), bold, italic: false }));
    for (const l of lines) {
      const t = lineText(l);
      const natural = [...t].reduce((a, ch) => a + font.advanceGlyph(font.encodeCharacter(ch.codePointAt(0)!), 0), 0) * size;
      const room = l.bbox[2] - l.bbox[0];
      if (natural > room && room > 0) stretch = Math.min(stretch, room / natural);
    }
    stretch = Math.round(Math.max(0.6, stretch) * 100) / 100;
  }
  const rect = ocr ? { x: x0 - ox, y: firstBaseline - oy - size * 0.95, width, height: size * 1.2 } : { x: x0 - ox, y: y0 - oy, width, height: y1 - y0 };
  const bgPage = doc.loadPage(index);
  const backdrop = backdropColor(bgPage, rect.x + ox - 2, rect.y + oy - 2, rect.width + 4, rect.height + 4);
  bgPage.destroy();
  return {
    text,
    backdrop,
    // Recognized text: the box where the scanned lettering is, as the editor shows it.
    rect,
    lines: lines.map((l) => ({ x: l.bbox[0] - ox, y: l.bbox[1] - oy, width: l.bbox[2] - l.bbox[0], height: l.bbox[3] - l.bbox[1] })),
    x: x0 - ox,
    firstBaseline: firstBaseline - oy,
    lineGap: ocr ? size * 1.2 : lineGap,
    size: Math.round(size * 100) / 100,
    ...(stretch < 1 ? { stretch } : {}),
    color: rgbOf(main.color),
    family: familyOf(main.font),
    bold,
    italic: isItalic(main.font),
    // Recognized text is retyped in a standard font (its invisible OCR font has no weight).
    fontName: ocr ? "" : fontName,
    displayFont: ocr ? standardFontFor({ family: familyOf(main.font), bold, italic: false }) : fontName.replace(/^[A-Z]{6}\+/, ""),
    align,
    mixedStyles: mixed && !ocr, // recognized words each have their own stretch, not a style
    horizontal,
    ocr,
  };
}

/** Find an embedded font on a page by name. */
function findFont(doc: mupdf.PDFDocument, index: number, name: string): mupdf.Font | null {
  // Usually on the same page; otherwise look through the rest of the document.
  const n = doc.countPages();
  for (let k = 0; k < n; k++) {
    const f = findFontOnPage(doc, (index + k) % n, name);
    if (f) return f;
  }
  return null;
}

function findFontOnPage(doc: mupdf.PDFDocument, index: number, name: string): mupdf.Font | null {
  const page = doc.loadPage(index);
  let found: mupdf.Font | null = null;
  const st = page.toStructuredText("preserve-whitespace");
  st.walk({
    onChar(_c, _o, font) {
      if (!found && font.getName() === name) found = font;
    },
  });
  st.destroy();
  page.destroy();
  return found;
}

/**
 * Remove the text inside these rectangles (text only: images and drawings
 * stay). Redaction marks the person made are set aside and put back.
 */
export function removeText(doc: mupdf.PDFDocument, index: number, rects: { x: number; y: number; width: number; height: number }[]): void {
  const pageObj = doc.findPage(index);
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
  for (const r of rects) {
    const red = page.createAnnotation("Redact");
    // A hair inside each line box, so neighbouring lines are untouched.
    red.setRect([r.x + ox, r.y + oy + r.height * 0.15, r.x + ox + r.width, r.y + oy + r.height * 0.85]);
    red.update();
  }
  page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_NONE, mupdf.PDFPage.REDACT_LINE_ART_NONE, mupdf.PDFPage.REDACT_TEXT_REMOVE);
  page.destroy();
  if (parked.length) {
    const after = doc.findPage(index).get("Annots");
    if (after.isArray()) for (const a of parked.reverse()) after.push(a);
    else {
      const arr = doc.newArray();
      for (const a of parked.reverse()) arr.push(a);
      doc.findPage(index).put("Annots", arr);
    }
  }
}

const fmt = (n: number) => (Math.abs(n) < 1e-6 ? "0" : String(Math.round(n * 1000) / 1000));

/** WinAnsi byte for a character in a standard font, or null. */
function winAnsi(cp: number): number | null {
  if (cp >= 32 && cp < 127) return cp;
  if (cp >= 160 && cp <= 255) return cp;
  const extra: Record<number, number> = {
    0x20ac: 0x80, 0x201a: 0x82, 0x192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x2c6: 0x88, 0x2030: 0x89,
    0x160: 0x8a, 0x2039: 0x8b, 0x152: 0x8c, 0x17d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95,
    0x2013: 0x96, 0x2014: 0x97, 0x2dc: 0x98, 0x2122: 0x99, 0x161: 0x9a, 0x203a: 0x9b, 0x153: 0x9c, 0x17e: 0x9e, 0x178: 0x9f,
  };
  return extra[cp] ?? null;
}

interface Glyph {
  ch: string;
  /** Which font: the document's own (0) or the standard stand-in (1). */
  f: 0 | 1;
  code: string;
  advance: number;
}

export interface WriteStyle {
  size: number;
  color: [number, number, number];
  /** Embedded font name to reuse, if any. */
  fontName?: string;
  family: "serif" | "sans" | "mono";
  bold: boolean;
  italic: boolean;
  /** Horizontal scale of the letters (1 = normal). */
  stretch?: number;
}

/** Lay out and write text. Returns how many characters had to use the stand-in font. */
export function writeParagraph(
  doc: mupdf.PDFDocument,
  index: number,
  text: string,
  box: { x: number; width: number; firstBaseline: number; lineGap: number; align: TextBlock["align"]; wrap: boolean },
  style: WriteStyle,
  w: TextWriter,
): { substituted: number; lines: number } {
  const own = style.fontName ? findFont(doc, index, style.fontName) : null;
  const ownKey = own ? w.fontKey(index, own) : null;
  const stdName = standardFontFor(style);
  const std = w.standardFont(stdName);
  let stdKey: string | null = null;
  let substituted = 0;
  const hs = style.stretch ?? 1;

  const glyph = (ch: string): Glyph => {
    const cp = ch.codePointAt(0)!;
    if (own && ownKey) {
      const gid = own.encodeCharacter(cp);
      if (gid > 0 || (ch === " " && gid >= 0 && own.encodeCharacter(32) > 0)) {
        return { ch, f: 0, code: gid.toString(16).padStart(4, "0"), advance: own.advanceGlyph(gid, 0) * style.size * hs };
      }
    }
    if (ch.trim()) substituted++;
    stdKey ??= w.fontKey(index, stdName);
    const b = winAnsi(cp) ?? 63; // "?"
    const gid = std.encodeCharacter(b === 63 && cp !== 63 ? 63 : cp);
    return { ch, f: 1, code: String.fromCharCode(b), advance: std.advanceGlyph(gid, 0) * style.size * hs };
  };

  // Words, each a list of glyphs; paragraphs split on newlines.
  const paragraphs = text.split("\n").map((p) => p.split(/ +/).filter((s) => s !== "").map((word) => [...word].map(glyph)));
  const space = glyph(" ");
  const widthOf = (g: Glyph[]) => g.reduce((a, b) => a + b.advance, 0);

  type OutLine = { words: Glyph[][]; last: boolean };
  const out: OutLine[] = [];
  for (const words of paragraphs) {
    let cur: Glyph[][] = [];
    let curW = 0;
    for (const word of words) {
      const ww = widthOf(word);
      if (box.wrap && cur.length && curW + space.advance + ww > box.width + 0.5) {
        out.push({ words: cur, last: false });
        cur = [];
        curW = 0;
      }
      curW += (cur.length ? space.advance : 0) + ww;
      cur.push(word);
    }
    out.push({ words: cur, last: true });
  }

  const H = w.pageHeight(index);
  const key = (f: 0 | 1) => (f === 0 ? ownKey! : (stdKey ??= w.fontKey(index, stdName))!);
  const show = (gs: Glyph[]) => {
    let s = "";
    let i = 0;
    while (i < gs.length) {
      const f = gs[i].f;
      let j = i;
      while (j < gs.length && gs[j].f === f) j++;
      const run = gs.slice(i, j);
      s += `/${key(f)} ${fmt(style.size)} Tf `;
      s += f === 0 ? `<${run.map((g) => g.code).join("")}> Tj\n` : `(${run.map((g) => g.code).join("").replace(/[\\()]/g, "\\$&")}) Tj\n`;
      i = j;
    }
    return s;
  };

  let content = `BT ${style.color.map(fmt).join(" ")} rg${hs !== 1 ? ` ${fmt(hs * 100)} Tz` : ""}\n`;
  out.forEach((line, li) => {
    const baseline = box.firstBaseline + li * box.lineGap;
    const y = H - baseline;
    const words = line.words;
    const natural = words.reduce((a, wd, k) => a + widthOf(wd) + (k ? space.advance : 0), 0);
    if (box.align === "justify" && !line.last && words.length > 1) {
      // Place each word; the gaps share the spare width.
      const gap = (box.width - words.reduce((a, wd) => a + widthOf(wd), 0)) / (words.length - 1);
      let x = box.x;
      words.forEach((wd, k) => {
        content += `1 0 0 1 ${fmt(x)} ${fmt(y)} Tm ` + show(k < words.length - 1 ? [...wd, space] : wd);
        x += widthOf(wd) + gap;
      });
    } else {
      const x = box.align === "center" ? box.x + (box.width - natural) / 2 : box.align === "right" ? box.x + box.width - natural : box.x;
      const glyphs = words.flatMap((wd, k) => (k ? [space, ...wd] : wd));
      if (glyphs.length) content += `1 0 0 1 ${fmt(x)} ${fmt(y)} Tm ` + show(glyphs);
    }
  });
  content += "ET\n";
  w.write(index, content);
  return { substituted: own && ownKey ? substituted : 0, lines: out.length };
}

/** Replace a paragraph with new text, re-flowed in its box. */
export function replaceBlock(doc: mupdf.PDFDocument, index: number, block: TextBlock, text: string, w: TextWriter): { substituted: number; extraLines: number } {
  if (block.ocr) coverScan(doc, index, block, w);
  removeText(doc, index, block.lines);
  if (!text.trim()) return { substituted: 0, extraLines: 0 };
  const r = writeParagraph(
    doc,
    index,
    text,
    // A one-line recognized label grows to fit, like a typed label would.
    { x: block.x, width: block.rect.width, firstBaseline: block.firstBaseline, lineGap: block.lineGap, align: block.align, wrap: !(block.ocr && block.lines.length === 1) },
    block,
    w,
  );
  return { substituted: r.substituted, extraLines: Math.max(0, r.lines - block.lines.length) };
}

/**
 * Recognized text is invisible; what shows is the scanned picture under it.
 * Paint over the old words in the paper's colour so the edited text replaces them.
 */
function coverScan(doc: mupdf.PDFDocument, index: number, block: TextBlock, w: TextWriter): void {
  const page = doc.loadPage(index);
  const [ox, oy] = page.getBounds();
  const H = w.pageHeight(index);
  let content = "";
  block.lines.forEach((r, i) => {
    // From the top of the capitals to the bottom of descenders, a little wider than the words.
    const baseline = block.firstBaseline + i * block.lineGap;
    const box = { x: r.x - 1.5, y: baseline - block.size * 0.85, width: r.width + 3, height: block.size * 1.15 };
    const [cr, cg, cb] = paperColor(page, box.x + ox, box.y + oy, box.width, box.height);
    content += `${fmt(cr)} ${fmt(cg)} ${fmt(cb)} rg ${fmt(box.x)} ${fmt(H - box.y - box.height)} ${fmt(box.width)} ${fmt(box.height)} re f\n`;
  });
  page.destroy();
  w.write(index, content);
}

/** The background colour around a box: the light pixels along its edge, which on a scan are the paper. */
function paperColor(page: mupdf.PDFPage, x: number, y: number, width: number, height: number): [number, number, number] {
  const scale = 2;
  const bbox: mupdf.Rect = [Math.floor(x * scale), Math.floor(y * scale), Math.ceil((x + width) * scale), Math.ceil((y + height) * scale)];
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, bbox, false);
  pix.clear(255);
  const dev = new mupdf.DrawDevice(mupdf.Matrix.scale(scale, scale), pix);
  page.run(dev, mupdf.Matrix.identity);
  dev.close();
  const pw = pix.getWidth();
  const ph = pix.getHeight();
  const px = pix.getPixels();
  const edge: [number, number, number][] = [];
  const at = (i: number, j: number) => {
    const o = (j * pw + i) * 3;
    edge.push([px[o], px[o + 1], px[o + 2]]);
  };
  for (let i = 0; i < pw; i++) {
    at(i, 0);
    at(i, ph - 1);
  }
  for (let j = 1; j < ph - 1; j++) {
    at(0, j);
    at(pw - 1, j);
  }
  pix.destroy();
  if (!edge.length) return [1, 1, 1];
  // Lines and lettering crossing the edge are dark; the paper is the lighter majority.
  edge.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]));
  const light = edge.slice(Math.floor(edge.length * 0.5));
  const avg = [0, 1, 2].map((k) => light.reduce((a, p) => a + p[k], 0) / light.length / 255);
  return [avg[0], avg[1], avg[2]];
}

/** The colour behind some text: the most common colour along a box just outside it (white paper, a coloured banner). */
function backdropColor(page: mupdf.PDFPage, x: number, y: number, width: number, height: number): [number, number, number] {
  const scale = 2;
  const bbox: mupdf.Rect = [Math.floor(x * scale), Math.floor(y * scale), Math.ceil((x + width) * scale), Math.ceil((y + height) * scale)];
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, bbox, false);
  pix.clear(255);
  const dev = new mupdf.DrawDevice(mupdf.Matrix.scale(scale, scale), pix);
  page.run(dev, mupdf.Matrix.identity);
  dev.close();
  const pw = pix.getWidth();
  const ph = pix.getHeight();
  const px = pix.getPixels();
  const bins = new Map<number, { n: number; sum: [number, number, number] }>();
  const at = (i: number, j: number) => {
    const o = (j * pw + i) * 3;
    const key = ((px[o] >> 4) << 8) | ((px[o + 1] >> 4) << 4) | (px[o + 2] >> 4);
    const b = bins.get(key) ?? { n: 0, sum: [0, 0, 0] as [number, number, number] };
    b.n++;
    b.sum[0] += px[o];
    b.sum[1] += px[o + 1];
    b.sum[2] += px[o + 2];
    bins.set(key, b);
  };
  for (let i = 0; i < pw; i++) {
    at(i, 0);
    at(i, ph - 1);
  }
  for (let j = 1; j < ph - 1; j++) {
    at(0, j);
    at(pw - 1, j);
  }
  pix.destroy();
  const top = [...bins.values()].sort((a, b) => b.n - a.n)[0];
  if (!top) return [1, 1, 1];
  return top.sum.map((v) => Math.round((v / top.n / 255) * 1000) / 1000) as [number, number, number];
}

/** Replace one line (find & replace, single-line edits) keeping its font. */
export function replaceLine(doc: mupdf.PDFDocument, index: number, run: TextRun, text: string, w: TextWriter): void {
  removeText(doc, index, [run.rect]);
  if (!text.trim()) return;
  writeParagraph(doc, index, text, { x: run.x, width: Infinity, firstBaseline: run.baseline, lineGap: run.size * 1.2, align: "left", wrap: false }, run, w);
}

/** The font program (TrueType/OpenType) of an embedded font on a page, for showing it in the browser. */
export function fontFile(doc: mupdf.PDFDocument, index: number, name: string): ArrayBuffer | null {
  const res = doc.findPage(index).getInheritable("Resources");
  const fonts = res.isDictionary() ? res.get("Font") : null;
  let found: ArrayBuffer | null = null;
  fonts?.forEach((f) => {
    if (found || !f.isDictionary()) return;
    const base = f.get("BaseFont");
    if (!base.isName() || base.asName() !== name) return;
    const desc = f.get("DescendantFonts").isArray() ? f.get("DescendantFonts").get(0) : f;
    const fd = desc.get("FontDescriptor");
    if (!fd.isDictionary()) return;
    const file = fd.get("FontFile2").isStream() ? fd.get("FontFile2") : fd.get("FontFile3");
    if (!file.isStream()) return;
    const sub = file.get("Subtype");
    if (sub.isName() && sub.asName() !== "OpenType") return; // bare CFF isn't loadable by browsers
    found = file.readStream().asUint8Array().slice().buffer;
  });
  return found;
}
