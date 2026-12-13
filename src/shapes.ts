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
