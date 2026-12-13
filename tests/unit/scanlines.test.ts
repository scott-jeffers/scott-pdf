import { describe, expect, it } from "vitest";
import { findLines } from "../../src/engine/scanlines";

// A 0/1 ink image with some rectangles filled in.
function image(w: number, h: number, rects: [number, number, number, number][]): Uint8Array {
  const ink = new Uint8Array(w * h);
  for (const [x0, y0, x1, y1] of rects) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) ink[y * w + x] = 1;
  return ink;
}

const density = 2; // pixels per point

describe("lines found in scans", () => {
  it("finds a thin line along its middle", () => {
    const lines = findLines(image(200, 100, [[20, 50, 180, 52]]), 200, 100, density);
    expect(lines).toHaveLength(1);
    const [x0, y0, x1, y1] = lines[0];
    expect(x0).toBe(20);
    expect(x1).toBe(180);
    expect(y0).toBeCloseTo(51, 5);
    expect(y1).toBeCloseTo(51, 5);
  });

  it("finds both faces of a wall", () => {
    const lines = findLines(image(200, 100, [[20, 40, 180, 48]]), 200, 100, density);
    expect(lines.map((l) => l[1])).toEqual([40, 48]);
  });

  it("follows a slightly tilted line", () => {
    // A 2-pixel line falling 4 pixels over 160: a staircase of short runs.
    const rects: [number, number, number, number][] = [];
    for (let i = 0; i < 4; i++) rects.push([20 + i * 40, 50 + i, 60 + i * 40 + 2, 52 + i]);
    const lines = findLines(image(200, 100, rects), 200, 100, density);
    expect(lines).toHaveLength(1);
    expect(lines[0][3] - lines[0][1]).toBeGreaterThan(2);
  });

  it("skips short marks and rows through text", () => {
    // Ticks shorter than the shortest line, and a "word": a run with letter strokes above and below.
    const word: [number, number, number, number][] = [[20, 60, 120, 62]];
    for (let x = 20; x < 120; x += 6) word.push([x, 54, x + 3, 68]);
    const lines = findLines(image(200, 100, [[20, 20, 30, 22], ...word]), 200, 100, density);
    expect(lines).toHaveLength(0);
  });

  it("ignores filled areas", () => {
    expect(findLines(image(200, 100, [[20, 20, 180, 80]]), 200, 100, density)).toHaveLength(0);
  });
});
