import type { Pt } from "./engine/protocol";
import type { Box } from "./callout";

// Shapes the previews draw while a markup is placed, measured from what MuPDF draws for the
// finished markup (tests/unit/shapes.test.ts checks them against MuPDF), so the two match.

/** Where a ready-made stamp is drawn inside the box it's given: 3.8 times as wide as tall, centred (as MuPDF does). */
export function stampFit(r: Box): Box {
  const k = 3.8;
  if (r.width / Math.max(r.height, 0.01) > k) return { x: r.x + (r.width - r.height * k) / 2, y: r.y, width: r.height * k, height: r.height };
  return { x: r.x, y: r.y + (r.height - r.width / k) / 2, width: r.width, height: r.width / k };
}

/** A checkbox or option button dragged as a box: the square it becomes. */
export function squareField(box: Box): Box {
  const side = Math.max(10, Math.min(box.width, box.height));
  return { x: box.x, y: box.y + (box.height - side) / 2, width: side, height: side };
}

/** An open arrowhead at `tip` as MuPDF draws it: 8.8 back along the line and 4.5 to each side per unit of width (at least 1). */
export function arrowHeadPoints(from: Pt, tip: Pt, w: number): [Pt, Pt, Pt] {
  const len = Math.hypot(tip[0] - from[0], tip[1] - from[1]) || 1;
  const ux = (tip[0] - from[0]) / len, uy = (tip[1] - from[1]) / len;
  const r = Math.max(1, w);
  const back = 8.8 * r, side = 4.5 * r;
  return [
    [tip[0] - ux * back - uy * side, tip[1] - uy * back + ux * side],
    tip,
    [tip[0] - ux * back + uy * side, tip[1] - uy * back - ux * side],
  ];
}

/** The end the text of a distance reads from: MuPDF writes a dimension's caption from its first point to its second, so new ones start at the left (or as drawn, if vertical). */
export function readableLine(a: Pt, b: Pt): [Pt, Pt] {
  return b[0] < a[0] ? [b, a] : [a, b];
}

/**
 * A distance (a LineDimension with its caption inside) as MuPDF draws it: 12 pt black
 * text centred along the line, its baseline 3.6 below it (0.3 × size, so the text sits on
 * the line's middle), the line broken 3 pt either side of the text, and ticks 3 × width
 * (at least 3) to each side. When the text doesn't fit, the line is whole and the text
 * sits above it (baseline 2.4 above).
 */
export function dimensionShape(a: Pt, b: Pt, textW: number, w: number): { segments: [Pt, Pt][]; ticks: [Pt, Pt][]; origin: Pt; angle: number } {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const u: Pt = len ? [(b[0] - a[0]) / len, (b[1] - a[1]) / len] : [1, 0];
  // Down the page, for text along a→b (a's right side).
  const n: Pt = [-u[1], u[0]];
  const at = (s: number, d = 0): Pt => [a[0] + u[0] * s + n[0] * d, a[1] + u[1] * s + n[1] * d];
  const t = 3 * Math.max(1, w);
  const ticks: [Pt, Pt][] = [[at(0, -t), at(0, t)], [at(len, -t), at(len, t)]];
  const gap = textW + 6;
  const fits = gap <= len;
  const segments: [Pt, Pt][] = fits ? [[at(0), at((len - gap) / 2)], [at((len + gap) / 2), at(len)]] : [[at(0), at(len)]];
  return { segments, ticks, origin: at((len - textW) / 2, fits ? 3.6 : -2.4), angle: (Math.atan2(u[1], u[0]) * 180) / Math.PI };
}
