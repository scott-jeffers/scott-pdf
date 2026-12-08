import { describe, expect, it } from "vitest";
import { measureOf, parseLength, parseSlope } from "../../src/engine/measurefmt";
import { arcPoints } from "../../src/annotate";

// 1/4" = 1'-0": 1 pt = 1/18 ft
const scale = { unit: "ft", unitsPerPoint: 1 / 18, label: '1/4" = 1\'-0"' } as never;

describe("typed lengths", () => {
  it("reads feet and inches", () => {
    expect(parseLength("10", scale)).toBeCloseTo(180);
    expect(parseLength("10'", scale)).toBeCloseTo(180);
    expect(parseLength("10' 6\"", scale)).toBeCloseTo(189);
    expect(parseLength("6\"", scale)).toBeCloseTo(9);
    expect(parseLength("abc", scale)).toBeNull();
  });
});

describe("slope", () => {
  it("reads rise:run, percent and degrees", () => {
    expect(parseSlope("6:12")!.factor).toBeCloseTo(Math.sqrt(1.25));
    expect(parseSlope("100%")!.factor).toBeCloseTo(Math.SQRT2);
    expect(parseSlope("45°")!.factor).toBeCloseTo(Math.SQRT2);
    expect(parseSlope("steep")).toBeNull();
  });
});

describe("measurements", () => {
  it("measures angles, radii and volumes", () => {
    expect(measureOf("angle", [[10, 0], [0, 0], [0, 10]], scale).value).toBeCloseTo(90);
    expect(measureOf("diameter", [[0, 0], [18, 0]], scale).value).toBeCloseTo(2);
    // 10' x 10' with a 2' x 2' hole, 1' deep = 96 cu ft
    const sq = (n: number) => [[0, 0], [n, 0], [n, n], [0, n]] as [number, number][];
    const v = measureOf("volume", sq(180), scale, { depth: 1, holes: [sq(36)] });
    expect(v.value * 27).toBeCloseTo(96);
  });
  it("follows an arc through its middle point", () => {
    const pts = arcPoints([-10, 0], [0, -10], [10, 0]);
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    expect(len).toBeCloseTo(Math.PI * 10, 0);
    expect(Math.min(...pts.map((p) => p[1]))).toBeCloseTo(-10, 0);
  });
});
