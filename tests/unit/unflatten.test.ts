// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { countRecoverable, flatten, forgetFlattened, unflatten } from "../../src/engine/unflatten";

const fixture = (n: string) => readFileSync(join(__dirname, "..", "fixtures", n));
const reopen = (d: mupdf.PDFDocument) => new mupdf.PDFDocument(d.saveToBuffer("garbage=3").asUint8Array().slice());

/** plan.pdf with a red rectangle, a text box and a note (with its popup) on page 1. */
function marked(): mupdf.PDFDocument {
  const d = new mupdf.PDFDocument(fixture("plan.pdf"));
  const p = d.loadPage(0);
  const sq = p.createAnnotation("Square");
  sq.setRect([40, 40, 140, 140]);
  sq.setColor([1, 0, 0]);
  sq.setBorderWidth(6);
  sq.setContents("roof area");
  sq.update();
  const ft = p.createAnnotation("FreeText");
  ft.setRect([300, 300, 420, 340]);
  ft.setContents("hello");
  ft.update();
  const note = p.createAnnotation("Text");
  note.setContents("check this");
  note.setPopup([10, 10, 100, 100]);
  note.update();
  return reopen(d);
}

/** Is the rectangle's left edge red in the page drawing (markup not drawn)? */
function redInContent(d: mupdf.PDFDocument): boolean {
  const pix = d.loadPage(0).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, false, false);
  const [x0, y0] = d.loadPage(0).getBounds();
  const x = Math.round(40 - x0);
  const y = Math.round(90 - y0);
  const px = pix.getPixels();
  const i = (y * pix.getWidth() + x) * pix.getNumberOfComponents();
  return px[i] > 200 && px[i + 1] < 80 && px[i + 2] < 80;
}

const markups = (d: mupdf.PDFDocument) => d.loadPage(0).getAnnotations().filter((a) => a.getType() !== "Popup");

describe("unflatten", () => {
  it("brings flattened markup back after saving and reopening", () => {
    const d = marked();
    expect(markups(d)).toHaveLength(3);
    expect(redInContent(d)).toBe(false);

    flatten(d, true, false, true);
    const flat = reopen(d);
    expect(flat.loadPage(0).getAnnotations()).toHaveLength(0);
    expect(redInContent(flat)).toBe(true);
    expect(countRecoverable(flat)).toBe(3);

    expect(unflatten(flat)).toBe(3);
    const back = reopen(flat);
    const kinds = markups(back).map((a) => a.getType()).sort();
    expect(kinds).toEqual(["FreeText", "Square", "Text"]);
    // The popup comes back with its note.
    const subtypes: string[] = [];
    back.findPage(0).get("Annots").forEach((a) => subtypes.push(a.get("Subtype").asName()));
    expect(subtypes).toContain("Popup");
    // Contents and style survive.
    const sq = markups(back).find((a) => a.getType() === "Square")!;
    expect(sq.getContents()).toBe("roof area");
    expect(sq.getColor()).toEqual([1, 0, 0]);
    // The baked drawing is gone from the page content, so it isn't drawn twice.
    expect(redInContent(back)).toBe(false);
    expect(countRecoverable(back)).toBe(0);
    // Nothing left behind for the next flatten to trip on.
    const x = back.findPage(0).getInheritable("Resources").get("XObject");
    if (x.isDictionary()) x.forEach((_v, k) => expect(String(k)).not.toMatch(/^Annot/));
  });

  it("restores every flatten, and new markup added in between stays", () => {
    const d = marked();
    flatten(d, true, false, true);
    const p = d.loadPage(0);
    const line = p.createAnnotation("Line");
    line.setLine([200, 200], [260, 260]);
    line.update();
    flatten(d, true, false, true);
    const flat = reopen(d);
    expect(countRecoverable(flat)).toBe(4);
    const late = flat.loadPage(0).createAnnotation("Circle");
    late.setRect([500, 500, 540, 540]);
    late.update();
    expect(unflatten(flat)).toBe(4);
    expect(markups(reopen(flat)).map((a) => a.getType()).sort()).toEqual(["Circle", "FreeText", "Line", "Square", "Text"]);
  });

  it("brings form fields back", () => {
    const d = new mupdf.PDFDocument(fixture("form.pdf"));
    const fields = d.loadPage(0).getWidgets().length;
    expect(fields).toBeGreaterThan(0);
    flatten(d, true, true, true);
    const flat = reopen(d);
    expect(flat.loadPage(0).getWidgets()).toHaveLength(0);
    expect(flat.getTrailer().get("Root").get("AcroForm").isNull()).toBe(true);
    unflatten(flat);
    const back = reopen(flat);
    expect(back.loadPage(0).getWidgets()).toHaveLength(fields);
    expect(back.getTrailer().get("Root").get("AcroForm").get("Fields").length).toBeGreaterThan(0);
  });

  it("keeps nothing when unflatten isn't allowed, or after removing hidden information", () => {
    const d = marked();
    flatten(d, true, false, false);
    expect(countRecoverable(reopen(d))).toBe(0);

    const e = marked();
    flatten(e, true, false, true);
    forgetFlattened(e);
    const after = reopen(e);
    expect(countRecoverable(after)).toBe(0);
    // The kept markups are no longer referenced, so saving drops them.
    expect(new TextDecoder("latin1").decode(after.saveToBuffer("decompress").asUint8Array())).not.toContain("roof area");
    expect(redInContent(after)).toBe(true);
  });
});
