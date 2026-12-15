import { describe, expect, it } from "vitest";
import { fillRegion, traceRegion } from "../../src/dynfill";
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

  describe("stray lines", () => {
    const w = 120, h = 100;
    const line = (m: Uint8Array, x0: number, y0: number, x1: number, y1: number, thick = 2, dash = 0) => {
      const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
      for (let i = 0; i <= n; i++) {
        if (dash && Math.floor(i / dash) % 2) continue;
        const x = Math.round(x0 + ((x1 - x0) * i) / n);
        const y = Math.round(y0 + ((y1 - y0) * i) / n);
        for (let k = 0; k < thick; k++) m[y * w + x + k] = 1;
      }
    };
    const opts = { bridge: 6 };

    it("fills over a line running into the room from a wall", () => {
      const m = room(w, h, [10, 10, 100, 80]);
      line(m, 50, 80, 50, 35); // a leader from the bottom wall
      line(m, 100, 20, 70, 60); // a diagonal one from the right wall
      const before = traceRegion(m, w, h, 30, 30);
      const after = fillRegion(m, w, h, [[30, 30]], opts);
      expect(before.ok && before.points.length).toBeGreaterThan(8);
      expect(after.ok && after.points.length).toBe(4);
      if (after.ok) expect(area(after.points)).toBeCloseTo(88 * 68, 0);
    });

    it("fills over a dashed line that touches the walls", () => {
      const m = room(w, h, [10, 10, 100, 80]);
      line(m, 10, 45, 100, 45, 1, 4); // dashes: the fill leaks through, then traces round each one
      const r = fillRegion(m, w, h, [[30, 30]], opts);
      expect(r.ok && r.points.length).toBe(4);
    });

    it("keeps a room's real corners", () => {
      const m = room(100, 100, [10, 10, 80, 80]);
      for (let x = 40; x <= 80; x++) m[40 * 100 + x] = 1;
      for (let y = 10; y <= 40; y++) m[y * 100 + 40] = 1;
      const r = fillRegion(m, 100, 100, [[20, 60]], opts);
      expect(r.ok && r.points.length).toBe(6);
    });

    it("stops at a line across the room, and Shift-click joins both sides over it", () => {
      const m = room(w, h, [10, 10, 100, 80]);
      line(m, 60, 10, 55, 80); // a section line, wall to wall
      const one = fillRegion(m, w, h, [[30, 30]], opts);
      const both = fillRegion(m, w, h, [[30, 30], [80, 30]], opts);
      expect(one.ok && area(one.points)).toBeLessThan(50 * 69);
      expect(both.ok && both.points.length).toBe(4);
      if (both.ok) expect(area(both.points)).toBeCloseTo(88 * 68, 0);
    });

    it("won't join spaces that don't touch", () => {
      const m = room(w, h, [10, 10, 100, 80]);
      for (let x = 50; x < 62; x++) line(m, x, 10, x, 80, 1); // a thick wall
      expect(fillRegion(m, w, h, [[30, 30], [80, 30]], opts)).toEqual({ ok: false, reason: "apart" });
    });
  });
});
