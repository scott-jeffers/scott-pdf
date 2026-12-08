// Draw slides (read from a PowerPoint file in the page, see src/pptx.ts) as PDF
// pages: backgrounds, shapes, lines, pictures and real, searchable text laid out
// in each text box with its alignment, bullets, spacing and autofit.

import * as mupdf from "mupdf";
import type { Slide, SlideDeck, SlidePara, SlideRun, SlideShape, SlideText } from "./protocol";

type M = [number, number, number, number, number, number];

/** Apply `a`, then `b`. */
function mul(a: M, b: M): M {
  return [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
}
const translate = (x: number, y: number): M => [1, 0, 0, 1, x, y];
const rotate = (deg: number): M => {
  const r = (deg * Math.PI) / 180;
  return [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0];
};
const scale = (sx: number, sy: number): M => [sx, 0, 0, sy, 0, 0];
const RGB = mupdf.ColorSpace.DeviceRGB;

// ---- Fonts ---------------------------------------------------------------------------

const FONT_NAMES: Record<SlideRun["family"], [string, string, string, string]> = {
  sans: ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"],
  serif: ["Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic"],
  mono: ["Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"],
};
const fonts = new Map<string, mupdf.Font>();
function fontFor(family: SlideRun["family"], bold: boolean, italic: boolean): mupdf.Font {
  const name = FONT_NAMES[family][(bold ? 1 : 0) + (italic ? 2 : 0)];
  let f = fonts.get(name);
  if (!f) {
    f = new mupdf.Font(name);
    fonts.set(name, f);
  }
  return f;
}
/** For characters the standard fonts lack (Chinese, Japanese, Korean and more). */
let fallback: mupdf.Font | null | undefined;
function fallbackFont(): mupdf.Font | null {
  if (fallback === undefined) {
    try {
      fallback = new mupdf.Font("zh-Hans");
    } catch {
      fallback = null;
    }
  }
  return fallback;
}

interface Glyph {
  font: mupdf.Font;
  gid: number;
  uni: number;
  adv: number;
}

function glyphsOf(text: string, run: SlideRun, size: number): Glyph[] {
  const font = fontFor(run.family, run.bold, run.italic);
  const out: Glyph[] = [];
  for (const ch of text) {
    const uni = ch.codePointAt(0)!;
    let f = font;
    let gid = font.encodeCharacter(uni);
    if (!gid && uni > 32) {
      const fb = fallbackFont();
      const g2 = fb?.encodeCharacter(uni) ?? 0;
      if (fb && g2) {
        f = fb;
        gid = g2;
      }
    }
    out.push({ font: f, gid, uni, adv: f.advanceGlyph(gid) * size * run.squeeze });
  }
  return out;
}

// ---- Text layout -----------------------------------------------------------------------

interface Piece {
  run: SlideRun;
  size: number;
  glyphs: Glyph[];
  width: number;
  space: boolean;
}
interface Line {
  pieces: Piece[];
  width: number;
  size: number;
  height: number;
  x: number;
  /** Bullet drawn at the start of the paragraph's first line. */
  bullet: { glyphs: Glyph[]; color: [number, number, number]; x: number; size: number } | null;
  align: SlidePara["align"];
  avail: number;
}

function layoutText(t: SlideText, width: number, k: number): { lines: Line[]; tops: number[]; height: number } {
  const lines: Line[] = [];
  const tops: number[] = [];
  let y = 0;
  t.paras.forEach((p, pi) => {
    const runs = p.runs.filter((r) => r.text.length);
    const firstSize = (runs.find((r) => r.text.trim())?.size ?? p.emptySize) * k;
    if (pi > 0) y += p.spaceBefore * k;
    const lineHeight = (size: number) => (p.lineFixed ? p.line * k : size * p.line);
    // Split into words, spaces and forced line breaks.
    const pieces: (Piece | "br")[] = [];
    for (const run of runs) {
      const size = run.size * k;
      for (const part of run.text.split(/(\n|\s+)/)) {
        if (!part) continue;
        if (part === "\n") {
          pieces.push("br");
          continue;
        }
        const glyphs = glyphsOf(part, run, size);
        pieces.push({ run, size, glyphs, width: glyphs.reduce((w, g) => w + g.adv, 0), space: /^\s+$/.test(part) });
      }
    }
    const first = p.marL + p.indent;
    let bullet: Line["bullet"] = null;
    let textStart = first;
    if (p.bullet) {
      const bs = firstSize * p.bullet.scale;
      const brun: SlideRun = { ...(runs[0] ?? ({} as SlideRun)), family: p.bullet.family, bold: false, italic: false, squeeze: 1, size: bs };
      const g = glyphsOf(p.bullet.text, brun, bs);
      const bw = g.reduce((w, x) => w + x.adv, 0);
      bullet = { glyphs: g, color: p.bullet.color, x: first, size: bs };
      textStart = p.indent < 0 ? p.marL : first + bw + bs * 0.4;
      if (textStart < first + bw + 2) textStart = first + bw + bs * 0.3;
    }
    let cur: Line = { pieces: [], width: 0, size: 0, height: 0, x: textStart, bullet, align: p.align, avail: width - textStart };
    const finish = () => {
      // Trailing spaces don't count toward alignment.
      while (cur.pieces.length && cur.pieces[cur.pieces.length - 1].space) cur.width -= cur.pieces.pop()!.width;
      const size = cur.size || firstSize || p.emptySize * k;
      cur.size = size;
      cur.height = lineHeight(size);
      tops.push(y);
      lines.push(cur);
      y += cur.height;
      cur = { pieces: [], width: 0, size: 0, height: 0, x: p.marL, bullet: null, align: p.align, avail: width - p.marL };
    };
    if (!pieces.length) {
      finish();
    } else {
      for (const piece of pieces) {
        if (piece === "br") {
          finish();
          continue;
        }
        if (piece.space && !cur.pieces.length) continue;
        if (t.wrap && !piece.space && cur.pieces.length && cur.width + piece.width > cur.avail + 0.01) finish();
        // A word longer than the whole line breaks between characters.
        if (t.wrap && !piece.space && piece.width > cur.avail && cur.avail > 0) {
          let part: Glyph[] = [];
          let w = 0;
          for (const g of piece.glyphs) {
            if (w + g.adv > cur.avail - cur.width && part.length) {
              cur.pieces.push({ ...piece, glyphs: part, width: w });
              cur.width += w;
              cur.size = Math.max(cur.size, piece.size);
              finish();
              part = [];
              w = 0;
            }
            part.push(g);
            w += g.adv;
          }
          if (part.length) {
            cur.pieces.push({ ...piece, glyphs: part, width: w });
            cur.width += w;
            cur.size = Math.max(cur.size, piece.size);
          }
          continue;
        }
        cur.pieces.push(piece);
        cur.width += piece.width;
        cur.size = Math.max(cur.size, piece.size);
      }
      finish();
    }
    y += p.spaceAfter * k;
  });
  return { lines, tops, height: y };
}

function drawText(dev: mupdf.Device, t: SlideText, s: SlideShape, base: M): void {
  const [l, top, r, b] = t.insets;
  const vertical = t.vert === 90 || t.vert === 270;
  const boxW = Math.max(1, (vertical ? s.h : s.w) - l - r);
  const boxH = Math.max(1, (vertical ? s.w : s.h) - top - b);
  // Shrink text on overflow, like PowerPoint's autofit.
  let k = t.fontScale;
  let lay = layoutText(t, boxW, k);
  if (t.shrink) {
    for (let i = 0; i < 12 && lay.height > boxH + 0.5 && k > 0.4; i++) {
      k *= 0.92;
      lay = layoutText(t, boxW, k);
    }
  }
  const offset = t.anchor === "ctr" ? (boxH - lay.height) / 2 : t.anchor === "b" ? boxH - lay.height : 0;
  // Text space → shape space.
  // (u along the line, v down the lines) → shape space; vertical text turns a quarter.
  let m: M = translate(l, top + offset);
  if (t.vert === 90) m = [0, 1, -1, 0, s.w - top - offset, l];
  else if (t.vert === 270) m = [0, -1, 1, 0, top + offset, s.h - l];
  const ctm = mul(m, base);
  lay.lines.forEach((line, i) => {
    const descent = line.size * 0.22;
    const baseline = lay.tops[i] + line.height - descent;
    let x = line.x;
    if (line.align === "ctr") x = line.x + (boxW - line.x - line.width) / 2;
    else if (line.align === "r") x = boxW - line.width;
    if (line.bullet) {
      const text = new mupdf.Text();
      let bx = line.bullet.x;
      for (const g of line.bullet.glyphs) {
        text.showGlyph(g.font, [line.bullet.size, 0, 0, -line.bullet.size, bx, baseline], g.gid, g.uni);
        bx += g.adv;
      }
      dev.fillText(text, ctm, RGB, line.bullet.color, 1);
    }
    for (const piece of line.pieces) {
      const run = piece.run;
      if (!piece.space) {
        const text = new mupdf.Text();
        let gx = x;
        const by = baseline - run.baseline * piece.size * 1.4;
        for (const g of piece.glyphs) {
          text.showGlyph(g.font, [piece.size * run.squeeze, 0, 0, -piece.size, gx, by], g.gid, g.uni);
          gx += g.adv;
        }
        dev.fillText(text, ctm, RGB, run.color, run.alpha);
      }
      if (run.underline || run.strike) {
        const yLine = run.underline ? baseline + piece.size * 0.12 : baseline - piece.size * 0.3;
        const path = new mupdf.Path();
        path.rect(x, yLine - piece.size * 0.03, x + piece.width, yLine + piece.size * 0.03);
        dev.fillPath(path, false, ctm, RGB, run.color, run.alpha);
      }
      x += piece.width;
    }
  });
}

// ---- Shapes -----------------------------------------------------------------------------

function outline(s: SlideShape): mupdf.Path {
  const { w, h } = s;
  const p = new mupdf.Path();
  const k = 0.5523;
  switch (s.geom) {
    case "ellipse": {
      const rx = w / 2;
      const ry = h / 2;
      p.moveTo(w, ry);
      p.curveTo(w, ry + ry * k, rx + rx * k, h, rx, h);
      p.curveTo(rx - rx * k, h, 0, ry + ry * k, 0, ry);
      p.curveTo(0, ry - ry * k, rx - rx * k, 0, rx, 0);
      p.curveTo(rx + rx * k, 0, w, ry - ry * k, w, ry);
      p.closePath();
      break;
    }
    case "roundRect": {
      const r = Math.min(w, h) * s.radius;
      p.moveTo(r, 0);
      p.lineTo(w - r, 0);
      p.curveTo(w - r + r * k, 0, w, r - r * k, w, r);
      p.lineTo(w, h - r);
      p.curveTo(w, h - r + r * k, w - r + r * k, h, w - r, h);
      p.lineTo(r, h);
      p.curveTo(r - r * k, h, 0, h - r + r * k, 0, h - r);
      p.lineTo(0, r);
      p.curveTo(0, r - r * k, r - r * k, 0, r, 0);
      p.closePath();
      break;
    }
    case "triangle":
      p.moveTo(w / 2, 0);
      p.lineTo(w, h);
      p.lineTo(0, h);
      p.closePath();
      break;
    case "rtTriangle":
      p.moveTo(0, 0);
      p.lineTo(w, h);
      p.lineTo(0, h);
      p.closePath();
      break;
    case "diamond":
      p.moveTo(w / 2, 0);
      p.lineTo(w, h / 2);
      p.lineTo(w / 2, h);
      p.lineTo(0, h / 2);
      p.closePath();
      break;
    case "homePlate":
    case "chevron": {
      const d = Math.min(h / 2, w / 2);
      p.moveTo(0, 0);
      p.lineTo(w - d, 0);
      p.lineTo(w, h / 2);
      p.lineTo(w - d, h);
      p.lineTo(0, h);
      if (s.geom === "chevron") p.lineTo(d, h / 2);
      p.closePath();
      break;
    }
    case "rightArrow":
    case "leftArrow": {
      const head = Math.min(w / 2, h);
      const shaft = h * 0.25;
      const pts: [number, number][] = [
        [0, shaft],
        [w - head, shaft],
        [w - head, 0],
        [w, h / 2],
        [w - head, h],
        [w - head, h - shaft],
        [0, h - shaft],
      ];
      pts.forEach(([x, y], i) => {
        const px = s.geom === "leftArrow" ? w - x : x;
        if (i) p.lineTo(px, y);
        else p.moveTo(px, y);
      });
      p.closePath();
      break;
    }
    case "line":
      p.moveTo(0, 0);
      p.lineTo(w, h);
      break;
    case "path":
      (s.path?.points ?? []).forEach(([x, y], i) => (i ? p.lineTo(x, y) : p.moveTo(x, y)));
      if (s.path?.closed) p.closePath();
      break;
    default:
      p.rect(0, 0, w, h);
  }
  return p;
}

function arrowHead(dev: mupdf.Device, from: [number, number], to: [number, number], width: number, ctm: M, color: [number, number, number], alpha: number): void {
  const ang = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const len = Math.max(6, width * 4);
  const p = new mupdf.Path();
  p.moveTo(to[0], to[1]);
  p.lineTo(to[0] - len * Math.cos(ang - 0.4), to[1] - len * Math.sin(ang - 0.4));
  p.lineTo(to[0] - len * Math.cos(ang + 0.4), to[1] - len * Math.sin(ang + 0.4));
  p.closePath();
  dev.fillPath(p, false, ctm, RGB, color, alpha);
}

function drawShape(dev: mupdf.Device, s: SlideShape, images: mupdf.Image[]): void {
  // Shape space (0,0)-(w,h) → page, with rotation about the centre and flips.
  const placement: M = mul(translate(-s.w / 2, -s.h / 2), mul(scale(s.flipH ? -1 : 1, s.flipV ? -1 : 1), mul(rotate(s.rot), translate(s.x + s.w / 2, s.y + s.h / 2))));
  if (s.fill && s.geom !== "line" && !(s.geom === "path" && !s.path?.closed)) dev.fillPath(outline(s), false, placement, RGB, s.fill.color, s.fill.alpha);
  if (s.image) {
    const img = images[s.image.index];
    if (img) {
      const [cl, ct, cr, cb] = s.image.crop;
      const fw = s.w / Math.max(0.01, 1 - cl - cr);
      const fh = s.h / Math.max(0.01, 1 - ct - cb);
      dev.clipPath(outline({ ...s, geom: s.geom === "line" ? "rect" : s.geom }), false, placement);
      dev.fillImage(img, mul([fw, 0, 0, fh, -cl * fw, -ct * fh], placement), 1);
      dev.popClip();
    }
  }
  if (s.line && s.line.width > 0) {
    const st = new mupdf.StrokeState({ lineCap: s.geom === "path" ? "Round" : "Butt", lineJoin: s.geom === "path" ? "Round" : "Miter", lineWidth: s.line.width, miterLimit: 10, ...(s.line.dash ? { dashes: [s.line.width * 4, s.line.width * 3], dashPhase: 0 } : {}) });
    dev.strokePath(outline(s), st, placement, RGB, s.line.color, s.line.alpha);
    if (s.geom === "line") {
      if (s.line.tailEnd) arrowHead(dev, [0, 0], [s.w, s.h], s.line.width, placement, s.line.color, s.line.alpha);
      if (s.line.headEnd) arrowHead(dev, [s.w, s.h], [0, 0], s.line.width, placement, s.line.color, s.line.alpha);
    }
  }
  if (s.text) {
    // Text turns with the shape but isn't mirrored.
    const textPlacement: M = mul(translate(-s.w / 2, -s.h / 2), mul(rotate(s.rot), translate(s.x + s.w / 2, s.y + s.h / 2)));
    drawText(dev, s.text, s, textPlacement);
  }
}

function drawSlide(dev: mupdf.Device, slide: Slide, deck: SlideDeck, images: mupdf.Image[]): void {
  const page = new mupdf.Path();
  page.rect(0, 0, deck.width, deck.height);
  const bg = slide.background;
  dev.fillPath(page, false, mupdf.Matrix.identity, RGB, bg && "color" in bg ? bg.color : [1, 1, 1], 1);
  if (bg && "image" in bg && images[bg.image]) dev.fillImage(images[bg.image], [deck.width, 0, 0, deck.height, 0, 0], 1);
  for (const s of slide.shapes) {
    try {
      drawShape(dev, s, images);
    } catch (err) {
      console.warn("[slides] shape skipped", err);
    }
  }
}

/** Draw the deck as a new PDF, one page per slide. */
export function slidesToPdf(deck: SlideDeck, imageData: ArrayBuffer[]): mupdf.PDFDocument {
  const images = imageData.map((d) => {
    try {
      return new mupdf.Image(new Uint8Array(d));
    } catch {
      return null as unknown as mupdf.Image;
    }
  });
  const buf = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(buf, "pdf", "");
  for (const slide of deck.slides) {
    const dev = writer.beginPage([0, 0, deck.width, deck.height]);
    drawSlide(dev, slide, deck, images);
    writer.endPage();
  }
  writer.close();
  const pdf = new mupdf.PDFDocument(buf.asUint8Array().slice());
  buf.destroy();
  // Keep only the letters used from each font (a whole font is megabytes).
  try {
    pdf.subsetFonts();
  } catch {
    /* keep full fonts */
  }
  return pdf;
}
