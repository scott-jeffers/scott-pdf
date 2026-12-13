import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { applyEdit } from "../../src/engine/edit";
import { blockAt } from "../../src/engine/textedit";

// A letter page that is one scanned picture: off-white paper with dark blobs
// where the "printed" labels are, plus the recognized words over them.
const PAPER = 235;
const labels = [
  { text: "KITCHEN", x: 100, y: 200, width: 60, height: 10 },
  { text: "PANTRY", x: 300, y: 200, width: 50, height: 10 }, // same line, far to the right
  { text: "NEW", x: 100, y: 400, width: 25, height: 10 },
  { text: "FLOOR", x: 130, y: 400, width: 40, height: 10 }, // same phrase
];

function scannedPage(): mupdf.PDFDocument {
  const doc = new mupdf.PDFDocument();
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, 612, 792], false);
  pix.clear(PAPER);
  const px = pix.getPixels();
  for (const l of labels) for (let y = l.y; y < l.y + l.height; y++) for (let x = l.x; x < l.x + l.width; x++) px[y * 612 + x] = 20;
  const res = doc.newDictionary();
  const xobj = doc.newDictionary();
  xobj.put("Im0", doc.addImage(new mupdf.Image(pix)));
  res.put("XObject", xobj);
  doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, res, "q 612 0 0 792 0 0 cm /Im0 Do Q\n"));
  applyEdit(doc, { op: "ocr-text", pages: [{ page: 0, words: labels }] } as never);
  return doc;
}

/** Grey level of the rendered page at a point (1 dpi = 1 pt). */
function grey(doc: mupdf.PDFDocument, x: number, y: number): number {
  const page = doc.loadPage(0);
  const pix = page.toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray, false);
  const v = pix.getPixels()[Math.round(y) * pix.getWidth() + Math.round(x)];
  page.destroy();
  return v;
}

describe("editing recognized (OCR) text", () => {
  it("picks just the phrase under the click, not far-off labels on the same line", () => {
    const doc = scannedPage();
    const b = blockAt(doc, 0, 120, 205)!;
    expect(b.ocr).toBe(true);
    expect(b.text).toBe("KITCHEN");
    expect(blockAt(doc, 0, 110, 405)!.text).toBe("NEW FLOOR"); // words of one label stay together
  });

  it("paints over the scanned words and writes the new text visibly", () => {
    const doc = scannedPage();
    expect(grey(doc, 150, 205)).toBeLessThan(60); // scanned lettering
    const b = blockAt(doc, 0, 120, 205)!;
    applyEdit(doc, { op: "text-block-replace", page: 0, block: b, text: "BATH" } as never);
    // The end of the old word is now paper, matched to the scan's off-white.
    expect(Math.abs(grey(doc, 157, 205) - PAPER)).toBeLessThan(4);
    // The far-off label on the same line is untouched.
    expect(grey(doc, 325, 205)).toBeLessThan(60);
    expect(blockAt(doc, 0, 325, 205)!.text).toBe("PANTRY");
    // The new word is real, visible page text now.
    const nb = blockAt(doc, 0, 105, 205)!;
    expect(nb.text).toBe("BATH");
    expect(nb.ocr).toBe(false);
    const page = doc.loadPage(0);
    expect(page.toStructuredText().asText()).not.toContain("KITCHEN");
    let dark = 0;
    const pix = page.toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceGray, false);
    for (let x = 100; x < 130; x++) for (let y = 199; y < 211; y++) if (pix.getPixels()[y * pix.getWidth() + x] < 128) dark++;
    expect(dark).toBeGreaterThan(20);
  });

  it("fits the font to the scanned word's width", () => {
    const doc = scannedPage();
    const b = blockAt(doc, 0, 120, 205)!;
    const font = new mupdf.Font("Helvetica");
    const w = [..."KITCHEN"].reduce((a, c) => a + font.advanceGlyph(font.encodeCharacter(c.codePointAt(0)!), 0), 0) * b.size * (b.stretch ?? 1);
    expect(w).toBeLessThanOrEqual(60.5);
    expect(w).toBeGreaterThan(45);
  });
});
