import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { applyEdit } from "../../src/engine/edit";
import { forgetContent, renderPage } from "../../src/engine/render";
import { readAnnots } from "../../src/engine/annots";

/** A page with its own line work and text, offset media box, and markups of several kinds over it. */
function sheet(): mupdf.PDFDocument {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font("Helvetica"));
  const res = doc.addObject({ Font: { F1: font } });
  let s = "0.5 w 0 0 0 RG ";
  for (let x = 20; x < 600; x += 17) s += `${x} 30 m ${x + 40} 760 l S `;
  s += "0.2 0.4 0.8 rg 100 400 200 120 re f BT /F1 18 Tf 60 700 Td (Ground floor plan) Tj ET";
  doc.insertPage(-1, doc.addPage([10, 20, 622, 812], 0, res, s));
  const page = doc.loadPage(0);
  const hl = page.createAnnotation("Highlight");
  hl.setQuadPoints([[60, 95, 260, 95, 60, 120, 260, 120]]);
  hl.setColor([1, 0.9, 0]);
  hl.update();
  const sq = page.createAnnotation("Square");
  sq.setRect([300, 300, 450, 420]);
  sq.setColor([0.9, 0.1, 0.1]);
  sq.setInteriorColor([0.6, 0.9, 0.6]);
  sq.setOpacity(0.5);
  sq.update();
  const ft = page.createAnnotation("FreeText");
  ft.setRect([80, 500, 260, 540]);
  ft.setContents("Check this");
  ft.update();
  page.update();
  page.destroy();
  return doc;
}

/** What MuPDF itself draws for the whole page, as RGBA. */
function reference(doc: mupdf.PDFDocument, scale: number): { width: number; height: number; pixels: Uint8ClampedArray } {
  const page = doc.loadPage(0);
  const pm = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
  const width = pm.getWidth();
  const height = pm.getHeight();
  const stride = pm.getStride();
  const src = pm.getPixels();
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const s = y * stride + x * 3;
      const o = (y * width + x) * 4;
      out[o] = src[s];
      out[o + 1] = src[s + 1];
      out[o + 2] = src[s + 2];
      out[o + 3] = 255;
    }
  pm.destroy();
  page.destroy();
  return { width, height, pixels: out };
}

/** Share of channel values more than 2 apart. */
function differs(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 2) n++;
  return n / a.length;
}

describe("page rendering", () => {
  it("draws what MuPDF draws, markups included", () => {
    forgetContent();
    const doc = sheet();
    const r = renderPage(doc, { page: 0, scale: 1.5, cache: true });
    const ref = reference(doc, 1.5);
    expect([r.width, r.height]).toEqual([ref.width, ref.height]);
    expect(differs(new Uint8ClampedArray(r.pixels), ref.pixels)).toBeLessThan(0.0005);
  });

  it("redraws only markups over the remembered drawing, and the result is the same", () => {
    forgetContent();
    const doc = sheet();
    renderPage(doc, { page: 0, scale: 1.5, cache: true });
    applyEdit(doc, { op: "measure", page: 0, kind: "distance", points: [[100, 600], [400, 650]], label: "12'-6\"", color: [0.85, 0.1, 0.1], width: 1 });
    const again = renderPage(doc, { page: 0, scale: 1.5, cache: true });
    const ref = reference(doc, 1.5);
    expect(differs(new Uint8ClampedArray(again.pixels), ref.pixels)).toBeLessThan(0.0005);
  });

  it("draws part of a page for detail at high zoom, as it did before", () => {
    forgetContent();
    const doc = sheet();
    const r = renderPage(doc, { page: 0, scale: 3, clip: { x: 100, y: 100, width: 200, height: 100 } });
    expect([r.width, r.height]).toEqual([600, 300]);
    // The way detail was drawn before (RGB, then widened to RGBA).
    const page = doc.loadPage(0);
    const pm = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [300, 300, 900, 600], false);
    pm.clear(255);
    const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pm);
    page.run(dev, [3, 0, 0, 3, 0, 0]);
    dev.close();
    const src = pm.getPixels();
    const stride = pm.getStride();
    const px = new Uint8ClampedArray(r.pixels);
    let off = 0;
    for (let y = 0; y < 300; y++)
      for (let x = 0; x < 600; x++)
        for (let c = 0; c < 3; c++) if (Math.abs(px[(y * 600 + x) * 4 + c] - src[y * stride + x * 3 + c]) > 2) off++;
    expect(off / (600 * 300 * 3)).toBeLessThan(0.0005);
  });

  it("draws a page without the markups being dragged, and those markups on their own", () => {
    forgetContent();
    const doc = sheet();
    applyEdit(doc, { op: "measure", page: 0, kind: "area", points: [[320, 120], [500, 140], [480, 260], [330, 240]], label: "506.98 sq ft", color: [0.1, 0.6, 0.3], width: 1 });
    const page = doc.loadPage(0);
    const annots = page.getAnnotations();
    const area = annots.find((a) => a.getType() === "Polygon")!;
    const id = area.getObject().asIndirect();
    const label = annots.find((a) => a.getType() === "FreeText" && a.getObject().get("IRT").isIndirect())!;
    expect(label.getObject().get("IRT").asIndirect()).toBe(id);
    page.destroy();
    const scale = 1.5;
    const full = new Uint8ClampedArray(renderPage(doc, { page: 0, scale, cache: true }).pixels);
    // Nothing left out: the same as before.
    expect(differs(new Uint8ClampedArray(renderPage(doc, { page: 0, scale, cache: true, skip: [] }).pixels), full)).toBe(0);
    const without = new Uint8ClampedArray(renderPage(doc, { page: 0, scale, cache: true, skip: [id] }).pixels);
    // The area (and its label) are gone; the rest of the page is untouched.
    const at = (px: Uint8ClampedArray, w: number, x: number, y: number) => Array.from(px.slice((Math.round(y * scale) * w + Math.round(x * scale)) * 4, (Math.round(y * scale) * w + Math.round(x * scale)) * 4 + 4));
    const w = Math.round(612 * scale);
    const inside: [number, number] = [415, 195];
    expect(at(full, w, ...inside)).not.toEqual(at(without, w, ...inside));
    // Removing the area from the page and drawing it on its own gives back the full page.
    const pic = renderPage(doc, { page: 0, scale, only: [id] });
    const lifted = new Uint8ClampedArray(pic.pixels);
    expect([pic.width, pic.height]).toEqual([w, Math.round(792 * scale)]);
    let off = 0;
    let shown = 0;
    for (let i = 0; i < full.length; i += 4) {
      const a = lifted[i + 3] / 255;
      if (a > 0) shown++;
      for (let c = 0; c < 3; c++) {
        // Its colour (not premultiplied, as the browser takes it) over the page drawn without it.
        const over = lifted[i + c] * a + without[i + c] * (1 - a);
        if (Math.abs(over - full[i + c]) > 3) off++;
      }
    }
    expect(shown).toBeGreaterThan(1000);
    expect(off / full.length).toBeLessThan(0.001);
    // The label goes with it; the other markups (the square, the text box) don't.
    const outside: [number, number] = [375, 360]; // inside the square
    expect(lifted[(Math.round(outside[1] * scale) * w + Math.round(outside[0] * scale)) * 4 + 3]).toBe(0);
    expect(at(without, w, ...outside)).toEqual(at(full, w, ...outside));
  });

  it("draws the moved markups' picture for just the area they cover", () => {
    forgetContent();
    const doc = sheet();
    const page = doc.loadPage(0);
    const sq = page.getAnnotations().find((a) => a.getType() === "Square")!;
    const id = sq.getObject().asIndirect();
    page.destroy();
    // The square's rectangle as the viewer knows it, with a margin, as the move does.
    const rect = readAnnots(doc, 0).find((a) => a.id === id)!.rect;
    const r = renderPage(doc, { page: 0, scale: 2, clip: { x: rect.x - 4, y: rect.y - 4, width: rect.width + 8, height: rect.height + 8 }, only: [id] });
    expect(Math.abs(r.width - (rect.width + 8) * 2)).toBeLessThanOrEqual(2);
    expect(Math.abs(r.height - (rect.height + 8) * 2)).toBeLessThanOrEqual(2);
    const px = new Uint8ClampedArray(r.pixels);
    let opaque = 0;
    for (let i = 3; i < px.length; i += 4) if (px[i] > 0) opaque++;
    expect(opaque / (r.width * r.height)).toBeGreaterThan(0.8);
    // Corners outside the square stay clear.
    expect(px[3]).toBe(0);
  });
});
