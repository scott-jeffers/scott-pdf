import { describe, expect, it } from "vitest";
import { traceRegion } from "../../src/dynfill";
import { area } from "../../src/engine/measurefmt";

function room(w: number, h: number, box: [number, number, number, number], gap = false): Uint8Array {
  const m = new Uint8Array(w * h);
  const [x0, y0, x1, y1] = box;
  for (let x = x0; x <= x1; x++) {
    m[y0 * w + x] = 1;
    if (!(gap && x > x0 + 5 && x < x0 + 10)) m[y1 * w + x] = 1;
  }
  for (let y = y0; y <= y1; y++) {
    m[y * w + x0] = 1;
    m[y * w + x1] = 1;
  }
  return m;
}

describe("dynamic fill", () => {
  it("traces a closed room as a rectangle", () => {
    const r = traceRegion(room(100, 80, [10, 10, 60, 50]), 100, 80, 30, 30);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.points.length).toBe(4);
    // Inside the walls: 49 x 39 pixel centres → 48 x 38 between them.
    expect(area(r.points)).toBeCloseTo(48 * 38, -1);
  });
  it("traces an L-shaped room", () => {
    const w = 100, h = 100;
    const m = room(w, h, [10, 10, 80, 80]);
    for (let x = 40; x <= 80; x++) m[40 * w + x] = 1;
    for (let y = 10; y <= 40; y++) m[y * w + 40] = 1;
    const r = traceRegion(m, w, h, 20, 60);
    expect(r.ok && r.points.length).toBe(6);
  });
  it("refuses a room with a gap, or a click on a wall", () => {
    expect(traceRegion(room(100, 80, [10, 10, 60, 50], true), 100, 80, 30, 30)).toEqual({ ok: false, reason: "open" });
    expect(traceRegion(room(100, 80, [10, 10, 60, 50]), 100, 80, 10, 30)).toEqual({ ok: false, reason: "wall" });
  });
});
