import type { Pt } from "./engine/protocol";

export type Box = { x: number; y: number; width: number; height: number };

/**
 * A callout's leader line, the way Bluebeam draws it: from the tip to the middle of the box's
 * side that faces the tip, with a short step straight out from that side as the bend. While
 * the line stays on the same side, a bend someone moved keeps its place relative to the end.
 * A tip inside the box leaves the line as it was.
 */
export function leadTo(r: Box, tip: Pt, prev: Pt[]): Pt[] {
  const x1 = r.x + r.width, y1 = r.y + r.height;
  const side = tip[0] < r.x ? "l" : tip[0] > x1 ? "r" : tip[1] < r.y ? "t" : tip[1] > y1 ? "b" : null;
  if (!side) return [tip, ...prev.slice(1)];
  const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
  const edge: Pt = side === "l" ? [r.x, cy] : side === "r" ? [x1, cy] : side === "t" ? [cx, r.y] : [cx, y1];
  const out: Pt = side === "l" ? [-1, 0] : side === "r" ? [1, 0] : side === "t" ? [0, -1] : [0, 1];
  const [ex, ey] = prev[prev.length - 1];
  const near = (a: number, b: number) => Math.abs(a - b) < 0.5;
  const prevSide = near(ex, r.x) ? "l" : near(ex, x1) ? "r" : near(ey, r.y) ? "t" : near(ey, y1) ? "b" : null;
  const knee: Pt =
    prev.length === 3 && prevSide === side
      ? [edge[0] + prev[1][0] - ex, edge[1] + prev[1][1] - ey]
      : [edge[0] + out[0] * 16, edge[1] + out[1] * 16];
  return [tip, knee, edge];
}

/**
 * Where a new callout goes, as in Bluebeam: the arrow points at `tip` and the leader meets the
 * box at `at`, on the box's side facing the tip. The box reaches away from the tip (left or
 * right of `at`, or above or below it when the line is mostly up and down) and is kept on the
 * page. The preview while placing it, the box typed into and the finished callout all come
 * from this, so they line up exactly.
 */
export function placeCallout(tip: Pt, at: Pt, size: { width: number; height: number }, page: { width: number; height: number }, upDown = calloutUpDown(tip, at)): { rect: Box; line: Pt[] } {
  const { width: w, height: h } = size;
  const dx = at[0] - tip[0], dy = at[1] - tip[1];
  const across = !upDown;
  // Up and down: the box stays over or under the tip so the leader meets its top or bottom.
  let x = across ? (dx < 0 ? at[0] - w : at[0]) : Math.min(Math.max(at[0] - w / 2, tip[0] - w + 1), tip[0] - 1);
  let y = across ? at[1] - h / 2 : dy < 0 ? at[1] - h : at[1];
  x = Math.min(Math.max(x, 0), Math.max(page.width - w, 0));
  y = Math.min(Math.max(y, 0), Math.max(page.height - h, 0));
  const rect = { x, y, width: w, height: h };
  return { rect, line: calloutLine(rect, tip) };
}

/** Whether a callout's box goes above or below its tip (the line mostly up and down) rather than beside it. */
export function calloutUpDown(tip: Pt, at: Pt): boolean {
  return Math.abs(at[0] - tip[0]) < Math.abs(at[1] - tip[1]) * 0.6;
}

/** A new callout's leader line from `tip` to its box; a tip under the box goes to the nearest side. */
export function calloutLine(r: Box, tip: Pt): Pt[] {
  const line = leadTo(r, tip, [tip]);
  if (line.length === 3) {
    // With the tip close to the box, the step out from the box is shortened so it doesn't
    // overshoot the tip and double back.
    const [, knee, edge] = line;
    const ox = Math.sign(knee[0] - edge[0]), oy = Math.sign(knee[1] - edge[1]);
    const gap = (tip[0] - edge[0]) * ox + (tip[1] - edge[1]) * oy;
    const step = Math.min(16, Math.max(0, gap / 2));
    return [tip, [edge[0] + ox * step, edge[1] + oy * step], edge];
  }
  const x1 = r.x + r.width, y1 = r.y + r.height;
  const sides: [number, Pt][] = [
    [tip[0] - r.x, [r.x, r.y + r.height / 2]],
    [x1 - tip[0], [x1, r.y + r.height / 2]],
    [tip[1] - r.y, [r.x + r.width / 2, r.y]],
    [y1 - tip[1], [r.x + r.width / 2, y1]],
  ];
  sides.sort((a, b) => a[0] - b[0]);
  return [tip, sides[0][1]];
}

/**
 * A new callout's width for its longest line of text (`text` wide): snug around the text with a
 * little room so it fits on one line in the PDF too, from a small starting box up to a limit
 * (and the `room` it has to widen into), after which the text wraps.
 */
export function calloutWidth(text: number, fontSize: number, room: number): number {
  const min = fontSize * 5;
  const max = Math.max(min, Math.min(fontSize * 20, room));
  return Math.min(Math.max(min, Math.ceil(text) + 8), max);
}
