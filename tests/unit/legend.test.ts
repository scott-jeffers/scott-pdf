import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { applyEdit } from "../../src/engine/edit";
import { readAnnots } from "../../src/engine/annots";
import { DEFAULT_LEGEND, layoutLegend, orderRows, textWidth, totalText, type LegendOptions, type LegendRow } from "../../src/engine/legendlayout";
import { legendRowsOf } from "../../src/engine/legend";
import { typeKinds } from "../../src/takeoff";

/** A letter page with three areas (11 sq ft in all), a line and a note. */
function sheet(): mupdf.PDFDocument {
  const doc = new mupdf.PDFDocument();
  doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, null, ""));
  const page = doc.loadPage(0);
  for (const v of [3, 4, 4]) {
    const a = page.createAnnotation("Polygon");
    a.setVertices([[100, 100], [150, 100], [150, 150]]);
    a.setColor([0.2, 0.5, 0.3]);
    a.setInteriorColor([0.7, 0.9, 0.7]);
    const m = doc.newArray();
    m.push(v);
    m.push(doc.newString("sq ft"));
    m.push(doc.newString("area"));
    a.getObject().put("SPDFMeasure", m);
    a.update();
  }
  const l = page.createAnnotation("Line");
  l.setLine([100, 300], [300, 300]);
  l.setColor([1, 0, 0]);
  l.update();
  const n = page.createAnnotation("Text");
  n.setRect([400, 400, 420, 420]);
  n.setColor([1, 0.8, 0]);
  n.update();
  page.update();
  page.destroy();
  return doc;
}

const legendOf = (doc: mupdf.PDFDocument) => readAnnots(doc, 0).find((a) => a.legend)!;

/** The legend's words, top to bottom, as MuPDF reads them off the page. */
function legendLines(doc: mupdf.PDFDocument): string[] {
  const page = doc.loadPage(0);
  const r = legendOf(doc).rect;
  const out: string[] = [];
  const st = JSON.parse(page.toDisplayList(true).toStructuredText("preserve-whitespace").asJSON()) as { blocks: { lines?: { text: string; bbox: { x: number; y: number } }[] }[] };
  const lines = st.blocks.flatMap((b) => b.lines ?? []).filter((l) => l.bbox.x >= r.x - 1 && l.bbox.y >= r.y - 1 && l.bbox.x <= r.x + r.width && l.bbox.y <= r.y + r.height);
  // Group pieces on the same baseline into one line.
  const rows = new Map<number, { x: number; text: string }[]>();
  for (const l of lines) {
    const k = Math.round(l.bbox.y / 3);
    rows.set(k, [...(rows.get(k) ?? []), { x: l.bbox.x, text: l.text.trim() }]);
  }
  for (const k of [...rows.keys()].sort((a, b) => a - b)) out.push(rows.get(k)!.sort((a, b) => a.x - b.x).map((p) => p.text).filter(Boolean).join(" | "));
  page.destroy();
  return out;
}

describe("legend layout", () => {
  it("measures text as MuPDF's Helvetica does", () => {
    const font = new mupdf.Font("Helvetica");
    const sample = "Legend Area Count Total 1,234.57 sq ft 5' 8 1/2\" m² 90° × · Ø";
    let w = 0;
    for (const c of sample) w += font.advanceGlyph(font.encodeCharacter(c.charCodeAt(0)), 0);
    expect(textWidth(sample, 10)).toBeCloseTo(w * 10, 1);
  });

  it("writes totals as the measurements' labels do, or in the legend's own units", () => {
    const row: LegendRow = { key: "a", label: "Area", type: "Polygon", color: [0, 0, 0], fill: null, n: 3, total: 33, unit: "sq ft", kind: "area", format: null };
    expect(totalText(row, DEFAULT_LEGEND)).toBe("33 sq ft");
    expect(totalText({ ...row, format: { lengths: "ft-in", frac: 8, decimals: 0, areaUnit: "abbr", size: 10, fit: true } }, DEFAULT_LEGEND)).toBe("33 SF");
    expect(totalText(row, { ...DEFAULT_LEGEND, format: { unit: "m", decimals: 2 } })).toBe("3.07 m²");
    expect(totalText({ ...row, total: 25.5, unit: "ft", kind: "distance" }, DEFAULT_LEGEND)).toBe(`25' 6"`);
    expect(totalText({ ...row, total: 25.5, unit: "ft", kind: "distance" }, { ...DEFAULT_LEGEND, format: { unit: "ft", lengths: "decimal", decimals: 1 } })).toBe("25.5'");
    // Counts and angles have nothing to add up.
    expect(totalText({ ...row, unit: "items", kind: "count" }, DEFAULT_LEGEND)).toBe("");
    expect(totalText({ ...row, unit: "°", kind: "angle" }, DEFAULT_LEGEND)).toBe("");
  });

  it("puts rows in the chosen order, renamed and hidden", () => {
    const rows = ["Line", "Area", "Note"].map((label) => ({ key: label, label, type: "Line", color: [0, 0, 0], fill: null, n: 1, total: 0, unit: "" }));
    const opts: LegendOptions = { ...DEFAULT_LEGEND, order: ["Note", "Line"], rows: { Line: { label: "Demo wall" }, Note: { hidden: true } } };
    expect(orderRows(rows, opts).map((r) => [r.name, r.hidden])).toEqual([
      ["Note", true],
      ["Demo wall", false],
      ["Area", false],
    ]);
  });

  it("lets each row pick its own columns, or none", () => {
    const rows = legendRowsOf(sheet(), 0);
    const area = rows.find((r) => r.label === "Area")!.key;
    const line = rows.find((r) => r.label === "Line")!.key;
    const texts = (o: LegendOptions) => layoutLegend("Legend", rows, o).prims.filter((p) => p.t === "text").map((p) => (p as { text: string }).text);
    // None everywhere: symbol and name only, no headings.
    expect(texts({ ...DEFAULT_LEGEND, columns: "none" })).toEqual(["Legend", "Area", "Line", "A", "Note"]);
    // Area shows its total only, the line shows nothing, the note keeps the legend's count.
    const mixed = texts({ ...DEFAULT_LEGEND, columns: "count", rows: { [area]: { columns: "total" }, [line]: { columns: "none" } } });
    expect(mixed).toEqual(["Legend", "Count", "Total", "Area", "11 sq ft", "Line", "A", "Note", "1"]);
  });

  it("grows in proportion to its text size, so a corner drag can scale it", () => {
    const rows = legendRowsOf(sheet(), 0);
    const a = layoutLegend("Legend", rows, DEFAULT_LEGEND);
    const b = layoutLegend("Legend", rows, { ...DEFAULT_LEGEND, size: 12 });
    expect(b.width / a.width).toBeCloseTo(1.5, 6);
    expect(b.height / a.height).toBeCloseTo(1.5, 6);
  });
});

describe("legend in the PDF", () => {
  it("lists count and total in their own columns, and is the size the preview lays out", () => {
    const doc = sheet();
    applyEdit(doc, { op: "legend-add", page: 0, at: [300, 500], title: "Legend" });
    const lg = legendOf(doc);
    const l = layoutLegend("Legend", legendRowsOf(doc, 0, lg.id), lg.legend!);
    expect(lg.rect.x).toBeCloseTo(300, 1);
    expect(lg.rect.y).toBeCloseTo(500, 1);
    expect(lg.rect.width).toBeCloseTo(l.width, 1);
    expect(lg.rect.height).toBeCloseTo(l.height, 1);
    expect(legendLines(doc).filter((l) => l !== "A")).toEqual(["Legend", "Count | Total", "Area | 3 | 11 sq ft", "Line | 1", "Note | 1"]);
  });

  it("keeps names, hidden rows, order and size after an edit, and follows new markups", () => {
    const doc = sheet();
    applyEdit(doc, { op: "legend-add", page: 0, at: [300, 500], title: "Legend" });
    const lg = legendOf(doc);
    const keys = legendRowsOf(doc, 0, lg.id).map((r) => r.key);
    const area = keys.find((k) => k.startsWith("Area"))!;
    const note = keys.find((k) => k.startsWith("Note"))!;
    const line = keys.find((k) => k.startsWith("Line"))!;
    const options: LegendOptions = { ...DEFAULT_LEGEND, columns: "total", headings: false, rows: { [area]: { label: "Flooring" }, [note]: { hidden: true } }, order: [line, area] };
    applyEdit(doc, { op: "legend-update", page: 0, id: lg.id, title: "Key", options });
    expect(legendLines(doc)).toEqual(["Key", "Line | 1", "Flooring | 11 sq ft"]);
    // A new markup kind turns up at the end, and the legend's settings stay.
    applyEdit(doc, { op: "annot-add", page: 0, spec: { type: "Square", rect: { x: 50, y: 50, width: 40, height: 30 }, color: [0, 0, 1] } } as never);
    expect(legendLines(doc)).toEqual(["Key", "Line | 1", "Flooring | 11 sq ft", "Rectangle | 1"]);
  });

  it("scales from a corner: the new box is what the drag showed", () => {
    const doc = sheet();
    applyEdit(doc, { op: "legend-add", page: 0, at: [300, 500], title: "Legend" });
    const lg = legendOf(doc);
    // Dragged the top-left corner out to 1.5x: the bottom-right corner stays.
    const w = lg.rect.width * 1.5;
    const h = lg.rect.height * 1.5;
    const at: [number, number] = [lg.rect.x + lg.rect.width - w, lg.rect.y + lg.rect.height - h];
    applyEdit(doc, { op: "legend-update", page: 0, id: lg.id, title: "Legend", options: { ...lg.legend!, size: lg.legend!.size * 1.5 }, at });
    const after = legendOf(doc);
    expect(after.rect.x).toBeCloseTo(at[0], 1);
    expect(after.rect.y).toBeCloseTo(at[1], 1);
    expect(after.rect.width).toBeCloseTo(w, 1);
    expect(after.rect.height).toBeCloseTo(h, 1);
  });
});

describe("legend with types", () => {
  /** The sheet's three areas: 3 sq ft untyped, then two 4 sq ft areas given types. */
  function typed(types: [string | null, [number, number, number]][]): mupdf.PDFDocument {
    const doc = sheet();
    const areas = readAnnots(doc, 0).filter((a) => a.measure?.kind === "area");
    types.forEach(([name, color], i) => {
      if (name) applyEdit(doc, { op: "measure-meta", items: [{ page: 0, id: areas[i + 1].id }], subject: name, color });
    });
    return doc;
  }

  it("gives each type one row, whatever colour its markups are, and totals the types", () => {
    const doc = typed([["TPO roofing", [0, 0, 1]], ["TPO roofing", [1, 0, 0]]]);
    applyEdit(doc, { op: "legend-add", page: 0, at: [300, 500], title: "Legend" });
    expect(legendLines(doc).map((l) => l.replace(/^A \| /, "")).filter((l) => l !== "A")).toEqual(["Legend", "Count | Total", "TPO roofing | 2 | 8 sq ft", "Area | 1 | 3 sq ft", "Total area | 3 | 11 sq ft", "Line | 1", "Note | 1"]);
  });

  it("keeps a kind's types together with its total, and leaves the total out without types", () => {
    const doc = typed([["Metal roof", [0, 0, 1]], ["TPO roofing", [1, 0, 0]]]);
    applyEdit(doc, { op: "legend-add", page: 0, at: [300, 500], title: "Legend" });
    const lg = legendOf(doc);
    const rows = orderRows(legendRowsOf(doc, 0, lg.id), lg.legend!);
    expect(rows.map((r) => r.name)).toEqual(["Metal roof", "TPO roofing", "Area", "Total area", "Line", "Note"]);
    const total = rows.find((r) => r.type === "Total")!;
    expect([total.n, total.total]).toEqual([3, 11]);
    // Moved by hand, the total stays where it was put.
    const order = [total.key, ...rows.filter((r) => r !== total).map((r) => r.key)];
    expect(orderRows(legendRowsOf(doc, 0, lg.id), { ...lg.legend!, order })[0].name).toBe("Total area");
    // One kind of row only: nothing to total.
    const plain = sheet();
    expect(legendRowsOf(plain, 0).some((r) => r.type === "Total")).toBe(false);
  });

  it("knows which tools take a type", () => {
    expect(typeKinds("m-area")).toEqual(["area"]);
    expect(typeKinds("m-fill")).toEqual(["area", "volume"]);
    expect(typeKinds("m-count")).toEqual(["count"]);
    expect(typeKinds("m-angle")).toEqual([]);
    expect(typeKinds("rect")).toEqual([]);
  });
});
