import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { arrowHeadPoints, squareField, stampFit } from "../../src/shapes";

// The previews are checked against what MuPDF itself draws for the finished markups.
function blankPage(): mupdf.PDFPage {
  const doc = new mupdf.PDFDocument();
  doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, null, ""));
  return doc.loadPage(0);
}

describe("preview shapes match MuPDF", () => {
  it("fits a ready-made stamp in its box the way MuPDF does", () => {
    const page = blankPage();
    for (const [w, h] of [[145, 120], [300, 30], [50, 200], [190, 50]]) {
      const a = page.createAnnotation("Stamp");
      a.setIcon("Approved");
      a.setRect([100, 100, 100 + w, 100 + h]);
      a.update();
      // Same space as the page in the app (y down): MuPDF's rect is in that space too.
      const [x0, y0, x1, y1] = a.getRect();
      const f = stampFit({ x: 100, y: 100, width: w, height: h });
      expect(f.x).toBeCloseTo(x0, 1);
      expect(f.y).toBeCloseTo(y0, 1);
      expect(f.x + f.width).toBeCloseTo(x1, 1);
      expect(f.y + f.height).toBeCloseTo(y1, 1);
    }
  });

  it("draws an open arrowhead the size MuPDF does", () => {
    const page = blankPage();
    for (const w of [0.5, 1, 2, 3]) {
      const a = page.createAnnotation("Line");
      a.setLine([100, 300], [300, 300]);
      a.setLineEndingStyles("None", "OpenArrow");
      a.setBorderWidth(w);
      a.update();
      const heads: number[][] = [];
      a.run(
        new mupdf.Device({
          strokePath(path: mupdf.Path) {
            const pts: number[] = [];
            path.walk({ moveTo: (x: number, y: number) => pts.push(x, y), lineTo: (x: number, y: number) => pts.push(x, y) });
            if (pts.length === 6) heads.push(pts);
          },
        }),
        mupdf.Matrix.identity,
      );
      expect(heads.length).toBe(1);
      // MuPDF draws with y up (792 - y); the app's page space has y down.
      const [p1, tip, p2] = arrowHeadPoints([100, 300], [300, 300], w);
      const mine = [p1, tip, p2].flatMap(([x, y]) => [x, 792 - y]);
      const theirs = heads[0];
      // The legs may come in either order.
      const swapped = [theirs[4], theirs[5], theirs[2], theirs[3], theirs[0], theirs[1]];
      const close = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 0.1);
      expect(close(mine, theirs) || close(mine, swapped)).toBe(true);
    }
  });

  it("makes a dragged checkbox square, centred on the box", () => {
    expect(squareField({ x: 10, y: 20, width: 40, height: 60 })).toEqual({ x: 10, y: 30, width: 40, height: 40 });
    expect(squareField({ x: 10, y: 20, width: 4, height: 6 }).width).toBe(10);
  });
});
