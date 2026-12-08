// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { addFields, copyPageAnnots, rearrangeKeepingForm } from "../../src/engine/pagecopy";

const fixture = (n: string) => readFileSync(join(__dirname, "..", "fixtures", n));

/** form.pdf (fields on page 1) followed by three report pages, with markup on page 2. */
function formAndReport(): mupdf.PDFDocument {
  const d = new mupdf.PDFDocument(fixture("form.pdf"));
  const r = new mupdf.PDFDocument(fixture("report.pdf"));
  const map = d.newGraftMap();
  for (let i = 0; i < 3; i++) map.graftPage(-1, r, i);
  const a = d.loadPage(1).createAnnotation("Square");
  a.setRect([50, 50, 150, 150]);
  a.update();
  d.loadPage(0).getWidgets()[0].setTextValue("Kept value");
  return new mupdf.PDFDocument(d.saveToBuffer("").asUint8Array().slice());
}

const fieldCount = (d: mupdf.PDFDocument) => {
  const form = d.getTrailer().get("Root").get("AcroForm");
  return form.isDictionary() ? form.get("Fields").length : 0;
};
const reopen = (d: mupdf.PDFDocument) => new mupdf.PDFDocument(d.saveToBuffer("garbage=3").asUint8Array().slice());

describe("moving and copying pages", () => {
  it("keeps the form when pages are reordered or removed", () => {
    const d = formAndReport();
    rearrangeKeepingForm(d, [1, 0]);
    const out = reopen(d);
    expect(fieldCount(out)).toBe(4);
    expect(out.loadPage(1).getWidgets()[0].getValue()).toBe("Kept value");
    expect(out.loadPage(0).getAnnotations()).toHaveLength(1);
  });

  it("drops fields whose pages were removed", () => {
    const d = formAndReport();
    rearrangeKeepingForm(d, [2, 3]);
    expect(fieldCount(reopen(d))).toBe(0);
  });

  it("brings comments, form fields and links along when inserting another file", () => {
    const doc = new mupdf.PDFDocument(fixture("report.pdf"));
    const src = formAndReport();
    const map = doc.newGraftMap();
    const n = src.countPages();
    for (let i = 0; i < n; i++) map.graftPage(i, src, i);
    const pageMap = new Map(Array.from({ length: n }, (_, i) => [i, i] as [number, number]));
    const roots: mupdf.PDFObject[] = [];
    for (let i = 0; i < n; i++) roots.push(...copyPageAnnots(map, src, i, doc, i, pageMap));
    addFields(doc, roots, src, map);
    const before = doc.countObjects();
    const out = reopen(doc);
    expect(fieldCount(out)).toBe(4);
    expect(out.loadPage(0).getWidgets()[0].getValue()).toBe("Kept value");
    expect(out.loadPage(1).getAnnotations()).toHaveLength(1);
    // Nothing else of the other file was dragged along.
    expect(out.countObjects()).toBeLessThan(before + 5);
  });
});
