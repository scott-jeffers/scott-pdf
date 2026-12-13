// @vitest-environment node
// Measurement labels: number formats, what a label shows, and where it sits. The page's
// preview uses the same layout as the engine, so it's checked against what MuPDF draws.

import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { applyEdit } from "../../src/engine/edit";
import { readAnnots } from "../../src/engine/annots";
import { DEFAULT_FORMAT, formatArea, formatLength, measureOf, type LabelFormat } from "../../src/engine/measurefmt";
import { NO_SCALE_NOTE, boxAround, buildTemplate, labelSpot, labelText, layoutLabel, middleOf, parseTemplate, textWidth } from "../../src/engine/measurelabel";
import type { PageScale, Pt } from "../../src/engine/protocol";

// 1/4" = 1'-0": 1 pt = 1/18 ft
const quarter: PageScale = { unit: "ft", unitsPerPoint: 1 / 18, label: '1/4" = 1\'-0"' };
const metric: PageScale = { unit: "m", unitsPerPoint: (100 * 0.0254) / 72, label: "1:100" };
const fmt = (f: Partial<LabelFormat> = {}): LabelFormat => ({ ...DEFAULT_FORMAT, ...f });
const rect = (x: number, y: number, w: number, h: number): Pt[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

function blankDoc(): mupdf.PDFDocument {
  const doc = new mupdf.PDFDocument();
  doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, null, ""));
  return doc;
}

describe("number formats", () => {
  it("writes lengths in feet and inches or decimal feet", () => {
    const pts = 18 * (5 + 8.5 / 12); // 5' 8 1/2"
    expect(formatLength(pts, quarter, fmt())).toBe(`5' 8 1/2"`);
    expect(formatLength(pts, quarter, fmt({ frac: 1 }))).toBe(`5' 9"`);
    expect(formatLength(pts, quarter, fmt({ lengths: "decimal", decimals: 2 }))).toBe(`5.71'`);
    expect(formatLength(18 * 1234, quarter, fmt({ lengths: "decimal", decimals: 0 }))).toBe(`1,234'`);
    expect(formatLength(72, metric, fmt({ decimals: 1 }))).toBe("2.5 m");
  });

  it("writes areas as sq ft, SF or ft²", () => {
    const a = 18 * 18 * 76.64;
    expect(formatArea(a, quarter, fmt())).toBe("76.64 sq ft");
    expect(formatArea(a, quarter, fmt({ areaUnit: "abbr", decimals: 0 }))).toBe("77 SF");
    expect(formatArea(a, quarter, fmt({ areaUnit: "sup", decimals: 1 }))).toBe("76.6 ft²");
  });

  it("writes a drawing scaled in feet in metric, and back", () => {
    const room = rect(0, 0, 18 * 12, 18 * 10); // 12' x 10'
    const m = measureOf("area", room, quarter, {}, fmt({ unit: "m", areaUnit: "sup" }));
    expect(m.text).toBe("11.15 m²");
    expect(m.parts.perimeter).toBe("13.41 m");
    expect(m.value).toBeCloseTo(120); // the stored value stays in the scale's units
    expect(formatLength(18 * 10, quarter, fmt({ unit: "mm", decimals: 0 }))).toBe("3,048 mm");
    expect(formatLength(72, metric, fmt({ unit: "ft", lengths: "ft-in", frac: 1 }))).toBe(`8' 4"`);
    expect(formatArea(18 * 18 * 9, quarter, fmt({ unit: "yd", areaUnit: "abbr" }))).toBe("1.00 SY");
    const slab = measureOf("volume", room, quarter, { depth: 1 }, fmt({ unit: "m" }));
    expect(slab.text).toBe("3.40 m³");
  });

  it("writes areas in square yards, acres or hectares", () => {
    const lot = rect(0, 0, 18 * 208.71, 18 * 208.71); // about an acre, in feet at 1/4"
    expect(formatArea(18 * 18 * 9, quarter, fmt({ areaUnit: "sqyd" }))).toBe("1.00 sq yd");
    expect(measureOf("area", lot, quarter, {}, fmt({ areaUnit: "ac" })).text).toBe("1.00 ac");
    expect(formatArea(18 * 18 * 107639.104, quarter, fmt({ areaUnit: "ha" }))).toBe("1.00 ha");
    // Whatever units the lengths are in.
    expect(formatArea(18 * 18 * 9, quarter, fmt({ unit: "m", areaUnit: "sqyd" }))).toBe("1.00 sq yd");
  });

  it("keeps two digits in small values, whatever the decimal places", () => {
    expect(formatArea(18 * 18 * 1.49, quarter, fmt({ decimals: 0 }))).toBe("1.5 sq ft");
    expect(formatArea(18 * 18 * 0.37, quarter, fmt({ decimals: 0 }))).toBe("0.37 sq ft");
    expect(formatArea(18 * 18 * 149, quarter, fmt({ decimals: 0 }))).toBe("149 sq ft");
    expect(formatLength(18 * 1.49, quarter, fmt({ lengths: "decimal", decimals: 2 }))).toBe("1.49'");
  });

  it("leaves measurements made before label options as they were", () => {
    const room = rect(0, 0, 18 * 12, 18 * 10);
    expect(measureOf("area", room, quarter).text).toBe(`120 sq ft (perimeter 44' 0")`);
    expect(measureOf("area", room, quarter, {}, fmt()).text).toBe("120.00 sq ft");
    expect(measureOf("area", room, quarter, {}, fmt()).parts.perimeter).toBe(`44' 0"`);
  });
});

describe("what a label shows", () => {
  it("fills in its values and flags a page with no scale", () => {
    expect(labelText("Kitchen\n{value}\nPerimeter {perimeter}", "120 SF", { perimeter: `44' 0"` }, false)).toBe(`Kitchen\n120 SF\nPerimeter 44' 0"`);
    expect(labelText("{value}", `12.00"`, {}, true)).toBe(`12.00"\n${NO_SCALE_NOTE}`);
    expect(labelText("{value}", `12.00"`, {}, true, true)).toBe(`12.00" ${NO_SCALE_NOTE}`);
  });

  it("reads a template back into the dialog's choices", () => {
    expect(parseTemplate("area", "{value}")).toEqual({ show: "value", name: "" });
    expect(parseTemplate("area", "Kitchen\n{value}\nPerimeter {perimeter}")).toEqual({ show: "both", name: "Kitchen" });
    expect(parseTemplate("area", "Room {value}")).toEqual({ show: "custom", name: "" });
    expect(buildTemplate("area", "both", " Kitchen ", "")).toBe("Kitchen\n{value}\nPerimeter {perimeter}");
    expect(buildTemplate("area", "custom", "", "A: {value}")).toBe("A: {value}");
  });
});

describe("where a label sits", () => {
  it("measures Helvetica as MuPDF does", () => {
    const font = new mupdf.Font("Helvetica");
    const text = ` !"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_\`abcdefghijklmnopqrstuvwxyz{|}~²°×·Ø`;
    for (const ch of text) {
      const mu = font.advanceGlyph(font.encodeCharacter(ch.codePointAt(0)!)) * 1000;
      expect(textWidth(ch, 1000), ch).toBeCloseTo(mu, 0);
    }
  });

  it("puts each line where MuPDF draws it", () => {
    const doc = blankDoc();
    const page = doc.loadPage(0);
    for (const size of [6, 10, 14]) {
      const lay = boxAround("Kitchen\n1,234.56 SF\nPerimeter 140' 6 1/4\"", size, [300, 400]);
      const a = page.createAnnotation("FreeText");
      const r = lay.rect;
      a.setRect([r.x, r.y, r.x + r.width, r.y + r.height]);
      a.setContents(lay.lines.join("\n"));
      a.setDefaultAppearance("Helv", size, [0, 0, 0]);
      a.setBorderWidth(0);
      a.setQuadding(1);
      a.update();
      const st = JSON.parse(a.toDisplayList().toStructuredText("preserve-whitespace").asJSON());
      const lines = st.blocks.flatMap((b: { lines: { text: string; x: number; y: number; bbox: { w: number } }[] }) => b.lines);
      // Not wrapped, and each line centred on its baseline.
      expect(lines.map((l: { text: string }) => l.text)).toEqual(lay.lines);
      lines.forEach((l: { x: number; y: number; bbox: { w: number } }, i: number) => {
        // (MuPDF rounds a line's position to whole points.)
        expect(Math.abs(l.y - lay.baselines[i])).toBeLessThan(1.01);
        expect(Math.abs(l.x + textWidth(lay.lines[i], size) / 2 - 300)).toBeLessThan(1.01);
      });
    }
  });

  it("centres an area's label in the room and shrinks it to fit", () => {
    const room = rect(100, 100, 200, 150);
    expect(middleOf(room)).toEqual([200, 175]);
    const big = layoutLabel("area", "120.00 sq ft", room, fmt({ size: 14 }), middleOf(room));
    expect(big.size).toBe(14);
    const closet = rect(100, 100, 45, 150);
    const small = layoutLabel("area", "120.00 sq ft\nPerimeter 44' 0\"", closet, fmt({ size: 14 }), middleOf(closet));
    expect(small.size).toBeLessThan(14);
    expect(textWidth("Perimeter 44' 0\"", small.size)).toBeLessThanOrEqual(45 * 0.9 + 0.01);
    expect(layoutLabel("area", "120.00 sq ft", closet, fmt({ size: 14, fit: false }), middleOf(closet)).size).toBe(14);
  });

  it("finds the middle of an L-shaped room inside it", () => {
    const L: Pt[] = [[0, 0], [300, 0], [300, 40], [40, 40], [40, 300], [0, 300]];
    const [x, y] = middleOf(L);
    const inArm = (x >= 0 && x <= 300 && y >= 0 && y <= 40) || (x >= 0 && x <= 40 && y >= 0 && y <= 300);
    expect(inArm).toBe(true);
  });
});

describe("measurements in the PDF", () => {
  const add = (doc: mupdf.PDFDocument, extra: Record<string, unknown>) =>
    applyEdit(doc, { op: "measure", page: 0, kind: "area", points: rect(100, 100, 216, 180), label: "", color: [0, 0.5, 0], width: 1, ...extra } as never);

  it("labels a new area with its area only, flagged until a scale is set", () => {
    const doc = blankDoc();
    add(doc, { template: "{value}", format: fmt() });
    let label = readAnnots(doc, 0).find((a) => a.type === "FreeText")!;
    expect(label.contents).toBe(`7.50 sq in\n${NO_SCALE_NOTE}`);
    applyEdit(doc, { op: "set-scale", pages: [0], scale: quarter });
    label = readAnnots(doc, 0).find((a) => a.type === "FreeText")!;
    expect(label.contents).toBe("120.00 sq ft");
    // Still centred in the shape.
    expect(label.rect.x + label.rect.width / 2).toBeCloseTo(208, 0);
    expect(label.rect.y + label.rect.height / 2).toBeCloseTo(190, 0);
  });

  it("changes a label's contents and format, and follows its shape", () => {
    const doc = blankDoc();
    applyEdit(doc, { op: "set-scale", pages: [0], scale: quarter });
    add(doc, { template: "{value}", format: fmt() });
    const main = readAnnots(doc, 0).find((a) => a.measure)!;
    applyEdit(doc, { op: "measure-label", page: 0, id: main.id, template: "Kitchen\n{value}\nPerimeter {perimeter}", format: fmt({ areaUnit: "abbr", decimals: 0, size: 12 }) });
    let label = readAnnots(doc, 0).find((a) => a.type === "FreeText")!;
    expect(label.contents).toBe(`Kitchen\n120 SF\nPerimeter 44' 0"`);
    expect(label.fontSize).toBe(12);
    applyEdit(doc, { op: "annot-update", page: 0, id: main.id, spec: { vertices: rect(200, 100, 216, 180) } });
    label = readAnnots(doc, 0).find((a) => a.type === "FreeText")!;
    expect(label.rect.x + label.rect.width / 2).toBeCloseTo(308, 0);
  });

  it("keeps the old label for measurements made without options", () => {
    const doc = blankDoc();
    applyEdit(doc, { op: "set-scale", pages: [0], scale: quarter });
    add(doc, {});
    expect(readAnnots(doc, 0).find((a) => a.type === "FreeText")!.contents).toBe(`120 sq ft (perimeter 44' 0")`);
  });

  it("puts a distance's flag on the same line", () => {
    const doc = blankDoc();
    applyEdit(doc, { op: "measure", page: 0, kind: "distance", points: [[100, 100], [172, 100]], label: "", color: [1, 0, 0], width: 1, template: "{value}", format: fmt({ lengths: "decimal" }) });
    expect(readAnnots(doc, 0)[0].contents).toBe(`1.00" ${NO_SCALE_NOTE}`);
  });

  it("starts a label where labelSpot says", () => {
    expect(labelSpot("radius", [[10, 50], [20, 50]])).toEqual([10, 35]);
  });
});
