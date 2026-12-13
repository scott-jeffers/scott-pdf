// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { formatRanges, parseRanges, sniffKind, touchHint } from "../../src/util";
import { area, formatArea, formatLength, length } from "../../src/measure";
import { parseXfdf, toCsv, toXfdf } from "../../src/xfdf";

describe("page ranges", () => {
  it("parses ranges, singles and open ends", () => {
    expect(parseRanges("1-3, 5, 8-", 10)).toEqual([0, 1, 2, 4, 7, 8, 9]);
    expect(parseRanges("", 3)).toEqual([0, 1, 2]);
    expect(parseRanges("3-1", 5)).toEqual([2, 1, 0]);
  });
  it("rejects pages out of range", () => {
    expect(() => parseRanges("12", 10)).toThrow();
    expect(() => parseRanges("abc", 10)).toThrow();
  });
  it("formats indices back to ranges", () => {
    expect(formatRanges([0, 1, 2, 4, 7])).toBe("1-3, 5, 8");
  });
});

describe("file sniffing", () => {
  it("recognizes PDFs and PNGs", () => {
    expect(sniffKind(new TextEncoder().encode("%PDF-1.7\n"))).toBe("pdf");
    expect(sniffKind(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))).toBe("image");
    expect(sniffKind(new TextEncoder().encode("hello"))).toBeNull();
  });
});

describe("measurement", () => {
  const quarterInch = { unitsPerPoint: 4 / 72, unit: "ft", label: '1/4" = 1\'-0"' };
  it("formats feet and inches", () => {
    expect(formatLength(144, quarterInch)).toBe("8' 0\"");
    expect(formatLength(9, quarterInch)).toBe("6\"");
  });
  it("computes areas and perimeters", () => {
    const sq: [number, number][] = [[0, 0], [72, 0], [72, 72], [0, 72]];
    expect(area(sq)).toBe(5184);
    expect(length(sq, true)).toBe(288);
    expect(formatArea(area(sq), quarterInch)).toBe("16 sq ft");
  });
});

describe("XFDF and CSV", () => {
  it("round-trips annotations", () => {
    const xml = toXfdf(
      [{ page: 0, type: "Highlight", rect: [1, 2, 3, 4], color: [1, 1, 0], quads: [1, 2, 3, 2, 1, 4, 3, 4], contents: "A & B", author: "Scott" }],
      "a.pdf",
    );
    const back = parseXfdf(xml);
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ page: 0, type: "Highlight", rect: [1, 2, 3, 4], contents: "A & B", author: "Scott" });
    expect(back[0].color).toEqual([1, 1, 0]);
  });
  it("quotes CSV cells", () => {
    const csv = toCsv([{ page: 1, type: "Note", author: "S", modified: "", contents: 'He said "hi", ok', status: "", replyTo: "" }]);
    expect(csv.split("\r\n")[1]).toBe('1,Note,S,,,,"He said ""hi"", ok"');
  });
});

describe("touch hints", () => {
  it("speaks of taps and drops keyboard-only steps", () => {
    expect(touchHint("Click each corner · double-click or Enter to finish")).toBe("Tap each corner · double-tap to finish");
    expect(touchHint("Click (or drag a box) and type · click away or Esc to finish")).toBe("Tap (or drag a box) and type");
    expect(touchHint("Drag over anything, like a marker pen · hold Shift for a straight stroke")).toBe("Drag over anything, like a marker pen");
    expect(touchHint("Click the centre, then the edge (or drag)")).toBe("Tap the centre, then the edge");
  });
});
