import { describe, expect, it } from "vitest";
import { calloutWidth, placeCallout } from "../../src/callout";

const page = { width: 612, height: 792 };
const size = { width: 160, height: 16.4 };

describe("placing a callout", () => {
  it("puts the box left of the point when the tip is to the right, leader on its right side", () => {
    const { rect, line } = placeCallout([400, 300], [250, 200], size, page);
    expect(rect).toEqual({ x: 90, y: 200 - 8.2, width: 160, height: 16.4 });
    expect(line[line.length - 1]).toEqual([250, 200]);
    expect(line[1]).toEqual([266, 200]);
    expect(line[0]).toEqual([400, 300]);
  });

  it("puts the box right of the point when the tip is to the left, leader on its left side", () => {
    const { rect, line } = placeCallout([100, 300], [250, 200], size, page);
    expect(rect.x).toBe(250);
    expect(line[line.length - 1]).toEqual([250, 200]);
    expect(line[1]).toEqual([234, 200]);
  });

  it("puts the box over the tip when the line is mostly up and down, leader on its bottom", () => {
    const { rect, line } = placeCallout([300, 400], [310, 200], size, page);
    expect(rect.y + rect.height).toBe(200);
    expect(rect.x).toBeLessThan(300);
    expect(rect.x + rect.width).toBeGreaterThan(300);
    expect(line[line.length - 1]).toEqual([rect.x + 80, 200]);
  });

  it("keeps the box on the page, with the leader still on the side facing the tip", () => {
    const { rect, line } = placeCallout([300, 300], [20, 5], size, page);
    expect(rect.x).toBe(0);
    expect(rect.y).toBe(0);
    const [ex, ey] = line[line.length - 1];
    expect(ex).toBe(160);
    expect(ey).toBeCloseTo(8.2);
    const far = placeCallout([300, 300], [605, 790], size, page).rect;
    expect(far.x + far.width).toBeLessThanOrEqual(612);
    expect(far.y + far.height).toBeLessThanOrEqual(792);
  });

  it("still draws a leader when the tip ends up under the box", () => {
    // Pushed back onto the page, the box covers the tip; the leader goes to its nearest side (the top).
    const { rect, line } = placeCallout([600, 10], [605, 12], size, page);
    expect(line.length).toBe(2);
    expect(line[0]).toEqual([600, 10]);
    expect(line[1][0]).toBe(rect.x + 80);
    expect(line[1][1]).toBeCloseTo(rect.y);
  });

  it("starts small and widens with the text up to a limit, then wraps", () => {
    expect(calloutWidth(0, 12, 600)).toBe(60);
    expect(calloutWidth(100, 12, 600)).toBe(108);
    expect(calloutWidth(1000, 12, 600)).toBe(240);
    // No room to widen into: stays at its starting size and wraps.
    expect(calloutWidth(100, 12, 40)).toBe(60);
    expect(calloutWidth(100, 12, 80)).toBe(80);
  });
});
