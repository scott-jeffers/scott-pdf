// Line work on a page, for snapping: the end points of every straight segment
// in the page's drawing (curves contribute their end points), in page space.

import * as mupdf from "mupdf";

export interface PageGeometry {
  /** Segments as x0,y0,x1,y1 quadruples. */
  segments: number[];
  /** Points worth snapping to (ends and corners), as x,y pairs. */
  points: number[];
}

const MAX_SEGMENTS = 200_000;

export function pageGeometry(doc: mupdf.Document, index: number): PageGeometry {
  const page = doc.loadPage(index);
  const [ox, oy] = page.getBounds();
  const segments: number[] = [];
  const points: number[] = [];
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
    const seg = (p: [number, number], q: [number, number]) => {
      if (Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.5) return;
      segments.push(p[0], p[1], q[0], q[1]);
      addPoint(p[0], p[1]);
      addPoint(q[0], q[1]);
    };
    path.walk({
      moveTo(x, y) {
        cur = start = tx(x, y);
      },
      lineTo(x, y) {
        const p = tx(x, y);
        if (cur) seg(cur, p);
        cur = p;
      },
      curveTo(_x1, _y1, _x2, _y2, x3, y3) {
        const p = tx(x3, y3);
        if (cur) {
          addPoint(cur[0], cur[1]);
          addPoint(p[0], p[1]);
        }
        cur = p;
      },
      closePath() {
        if (cur && start) seg(cur, start);
        cur = start;
      },
    });
  };
  const dev = new mupdf.Device({
    fillPath: (path, _eo, ctm) => collect(path, ctm),
    strokePath: (path, _stroke, ctm) => collect(path, ctm),
  });
  try {
    page.run(dev, mupdf.Matrix.identity);
  } finally {
    dev.close();
    dev.destroy();
    page.destroy();
  }
  return { segments, points };
}
