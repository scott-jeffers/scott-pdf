// Line work on a page, for snapping: the end points of every straight segment
// in the page's drawing (curves contribute their end points), in page space.

import * as mupdf from "mupdf";

export interface PageGeometry {
  /** Segments as x0,y0,x1,y1 quadruples. */
  segments: number[];
  /** Points worth snapping to (ends and corners), as x,y pairs. */
  points: number[];
  /** Centres of circles, ellipses and closed curved shapes, as x,y pairs. */
  centers: number[];
}

const MAX_SEGMENTS = 200_000;

/**
 * `part`: the page's own drawing, its markups (and form fields), or both. The drawing is
 * the slow part on a dense sheet and doesn't change when markups do, so it's read apart.
 */
export function pageGeometry(doc: mupdf.Document, index: number, part: "all" | "contents" | "marks" = "all"): PageGeometry {
  const page = doc.loadPage(index);
  const [ox, oy] = page.getBounds();
  const segments: number[] = [];
  const points: number[] = [];
  const centers: number[] = [];
  const seen = new Set<string>();
  const addPoint = (x: number, y: number) => {
    const k = `${Math.round(x * 4)},${Math.round(y * 4)}`;
    if (seen.has(k)) return;
    seen.add(k);
    points.push(x, y);
  };
  const collect = (path: mupdf.Path, ctm: mupdf.Matrix) => {
    if (segments.length >= MAX_SEGMENTS * 4) return;
    const [a, b, c, d, e, f] = ctm;
    const tx = (x: number, y: number): [number, number] => [a * x + c * y + e - ox, b * x + d * y + f - oy];
    let start: [number, number] | null = null;
    let cur: [number, number] | null = null;
    // Curved shapes (circles, ellipses, rounded symbols): their centre is worth snapping to.
    let curves = 0;
    let bx0 = Infinity;
    let by0 = Infinity;
    let bx1 = -Infinity;
    let by1 = -Infinity;
    const grow = (p: [number, number]) => {
      bx0 = Math.min(bx0, p[0]);
      by0 = Math.min(by0, p[1]);
      bx1 = Math.max(bx1, p[0]);
      by1 = Math.max(by1, p[1]);
    };
    const endSub = () => {
      if (curves >= 2 && cur && start && Math.hypot(cur[0] - start[0], cur[1] - start[1]) < 1 && bx1 - bx0 > 1 && bx1 - bx0 < 2000) centers.push((bx0 + bx1) / 2, (by0 + by1) / 2);
      curves = 0;
      bx0 = by0 = Infinity;
      bx1 = by1 = -Infinity;
    };
    const seg = (p: [number, number], q: [number, number]) => {
      if (Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.5) return;
      segments.push(p[0], p[1], q[0], q[1]);
      addPoint(p[0], p[1]);
      addPoint(q[0], q[1]);
    };
    path.walk({
      moveTo(x, y) {
        endSub();
        cur = start = tx(x, y);
        grow(cur);
      },
      lineTo(x, y) {
        const p = tx(x, y);
        if (cur) seg(cur, p);
        cur = p;
        grow(p);
      },
      curveTo(x1, y1, x2, y2, x3, y3) {
        const p = tx(x3, y3);
        if (cur) {
          addPoint(cur[0], cur[1]);
          addPoint(p[0], p[1]);
        }
        curves++;
        grow(tx(x1, y1));
        grow(tx(x2, y2));
        grow(p);
        cur = p;
      },
      closePath() {
        if (cur && start && Math.hypot(cur[0] - start[0], cur[1] - start[1]) >= 0.5) seg(cur, start);
        cur = start;
        endSub();
      },
    });
    endSub();
  };
  const dev = new mupdf.Device({
    fillPath: (path, _eo, ctm) => collect(path, ctm),
    strokePath: (path, _stroke, ctm) => collect(path, ctm),
  });
  try {
    if (part === "all") page.run(dev, mupdf.Matrix.identity);
    else if (part === "contents") page.runPageContents(dev, mupdf.Matrix.identity);
    else {
      page.runPageAnnots(dev, mupdf.Matrix.identity);
      page.runPageWidgets(dev, mupdf.Matrix.identity);
    }
  } finally {
    dev.close();
    dev.destroy();
    page.destroy();
  }
  return { segments, points, centers };
}
