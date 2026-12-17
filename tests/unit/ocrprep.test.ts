import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { pageIsSearchable, withoutExistingText, wordsToAdd } from "../../src/engine/ocrprep";
import { keepWord } from "../../src/ocr";

/** A letter-size page: optionally a scan-like picture, and real text at (x, y) from the top. */
function makePage(opts: { image?: boolean; text?: { x: number; y: number; s: string }[] }): mupdf.PDFDocument {
  const doc = new mupdf.PDFDocument();
  const res = doc.newDictionary();
  let content = "";
  if (opts.image) {
    const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, 50, 60], false);
    pix.clear(255);
    const xobj = doc.newDictionary();
    xobj.put("Im0", doc.addImage(new mupdf.Image(pix)));
    res.put("XObject", xobj);
    content += "q 500 0 0 600 56 120 cm /Im0 Do Q\n";
  }
  if (opts.text?.length) {
    const fonts = doc.newDictionary();
    fonts.put("F1", doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin"));
    res.put("Font", fonts);
    for (const t of opts.text) content += `BT /F1 10 Tf ${t.x} ${792 - t.y} Td (${t.s}) Tj ET\n`;
  }
  doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, res, content));
  return doc;
}

const footer = { x: 56, y: 760, s: "SAMPLE HOUSE PLANS BPC-022 Revised 12/27/2018 Page 2 of 4" };

describe("which pages OCR skips", () => {
  it("recognizes a scanned sheet that only has a typed footer", () => {
    expect(pageIsSearchable(makePage({ image: true, text: [footer] }), 0)).toBe(false);
  });

  it("skips a scan that already has text over the picture", () => {
    const doc = makePage({ image: true, text: [footer, { x: 100, y: 300, s: "Living room bedroom kitchen garage" }] });
    expect(pageIsSearchable(doc, 0)).toBe(true);
  });

  it("goes by text alone on pages without pictures", () => {
    expect(pageIsSearchable(makePage({ text: [footer] }), 0)).toBe(true);
    expect(pageIsSearchable(makePage({}), 0)).toBe(false);
  });
});

describe("recognized words", () => {
  it("aren't added again where the page already has that text", () => {
    const doc = makePage({ image: true, text: [{ x: 100, y: 300, s: "KITCHEN" }] });
    const words = [
      { text: "KITCHEN", x: 100, y: 291, width: 45, height: 11 },
      { text: "GARAGE", x: 300, y: 500, width: 40, height: 11 },
    ];
    expect(withoutExistingText(doc, 0, words).map((w) => w.text)).toEqual(["GARAGE"]);
  });

  it("drop line work read as text, keep real labels", () => {
    for (const [t, c] of [["|", 80], ["==", 90], ["—>", 70], ["Il", 45], ["fi", 40]] as const) expect(keepWord(t, c), t).toBe(false);
    for (const [t, c] of [["GARAGE", 40], ["R-30", 75], ["4", 85], ["@16\"", 65], ["o.c.", 70], ["ZMAX", 50]] as const) expect(keepWord(t, c), t).toBe(true);
  });
});

// A graph exported as a vector PDF (LDGraph's "PDF, vector with text"): its
// labels are real text, so recognizing it should add nothing, not stray letters.
describe("pages whose text is already real text", () => {
  const graph = () =>
    makePage({
      text: [
        { x: 200, y: 40, s: "Drug release" },
        { x: 90, y: 400, s: "Time (h)" },
        { x: 400, y: 80, s: "Formulation A" },
        { x: 30, y: 300, s: "40" },
      ],
    });
  // What OCR reads on it: the labels (where the text already is) and a data marker read as "e".
  const read = [
    { text: "Drug", x: 200, y: 31, width: 24, height: 11 },
    { text: "release", x: 227, y: 31, width: 34, height: 11 },
    { text: "Time", x: 90, y: 391, width: 22, height: 11 },
    { text: "(h)", x: 114, y: 391, width: 13, height: 11 },
    { text: "Formulation", x: 400, y: 71, width: 52, height: 11 },
    { text: "40", x: 30, y: 291, width: 11, height: 11 },
    { text: "e", x: 300, y: 150, width: 5, height: 9 },
  ];

  it("adds nothing, not even line work read as letters, and says the text was already there", () => {
    const r = wordsToAdd(graph(), 0, read);
    expect(r.words).toEqual([]);
    expect(r.alreadyText).toBe(6);
  });

  it("still adds outlined labels on a drawing that has only a little real text", () => {
    const doc = makePage({ text: [{ x: 400, y: 760, s: "SHEET A-101" }] });
    const words = [
      { text: "SHEET", x: 400, y: 751, width: 30, height: 11 },
      { text: "KITCHEN", x: 100, y: 200, width: 45, height: 11 },
      { text: "GARAGE", x: 300, y: 500, width: 40, height: 11 },
      { text: "BATH", x: 200, y: 300, width: 25, height: 11 },
    ];
    const r = wordsToAdd(doc, 0, words);
    expect(r.words.map((w) => w.text)).toEqual(["KITCHEN", "GARAGE", "BATH"]);
    expect(r.alreadyText).toBe(1);
  });

  it("keeps new words on a scan even when the page around it is real text", () => {
    const doc = makePage({ image: true, text: [{ x: 56, y: 760, s: "Page 2" }, { x: 56, y: 50, s: "Figure 1" }, { x: 300, y: 50, s: "Notes" }] });
    const words = [
      { text: "Page", x: 56, y: 751, width: 22, height: 11 },
      { text: "Figure", x: 56, y: 41, width: 30, height: 11 },
      { text: "Notes", x: 300, y: 41, width: 28, height: 11 },
      { text: "GARAGE", x: 300, y: 500, width: 40, height: 11 }, // inside the scanned picture
      { text: "e", x: 580, y: 400, width: 5, height: 9 }, // outside it: noise
    ];
    expect(wordsToAdd(doc, 0, words).words.map((w) => w.text)).toEqual(["GARAGE"]);
  });
});
