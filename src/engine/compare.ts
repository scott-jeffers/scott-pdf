// Compare two versions of a PDF: changed areas are found by rendering both
// and diffing the pixels, then described with the words that changed.

import * as mupdf from "mupdf";

interface Word {
  text: string;
  box: [number, number, number, number];
}

function words(page: mupdf.Page, ox: number, oy: number): Word[] {
  const out: Word[] = [];
  const st = page.toStructuredText("");
  let cur = "";
  let box: [number, number, number, number] | null = null;
  const flush = () => {
    if (cur && box) out.push({ text: cur, box });
    cur = "";
    box = null;
  };
  st.walk({
    onChar(c: string, _o: mupdf.Point, _f: mupdf.Font, _s: number, q: mupdf.Quad) {
      if (/\s/.test(c)) return flush();
      const xs = [q[0], q[2], q[4], q[6]].map((x) => x - ox);
      const ys = [q[1], q[3], q[5], q[7]].map((y) => y - oy);
      const b: [number, number, number, number] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      box = box ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])] : b;
      cur += c;
    },
    endLine: flush,
  });
  flush();
  st.destroy();
  return out;
}

/** Words only in `a` and words only in `b` (longest common subsequence). */
function wordDiff(a: Word[], b: Word[]): { added: Word[]; removed: Word[] } {
  const A = a.slice(0, 4000);
  const B = b.slice(0, 4000);
  const n = A.length;
  const m = B.length;
  const dp = new Uint16Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i * (m + 1) + j] = A[i].text === B[j].text ? dp[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(dp[(i + 1) * (m + 1) + j], dp[i * (m + 1) + j + 1]);
  const added: Word[] = [];
  const removed: Word[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i].text === B[j].text) {
      i++;
      j++;
    } else if (dp[(i + 1) * (m + 1) + j] >= dp[i * (m + 1) + j + 1]) added.push(A[i++]);
    else removed.push(B[j++]);
  }
  while (i < n) added.push(A[i++]);
  while (j < m) removed.push(B[j++]);
  return { added, removed };
}

function gray(page: mupdf.Page, scale: number, w: number, h: number): Uint8Array {
  const [x0, y0, x1, y1] = page.getBounds();
  const sx = (w / (x1 - x0)) * scale;
  const sy = (h / (y1 - y0)) * scale;
  const pix = page.toPixmap(mupdf.Matrix.scale(sx, sy), mupdf.ColorSpace.DeviceGray, false, true);
  const pw = pix.getWidth();
  const ph = pix.getHeight();
  const stride = pix.getStride();
  const src = pix.getPixels();
  const W = Math.round(w * scale);
  const H = Math.round(h * scale);
  const out = new Uint8Array(W * H).fill(255);
  for (let y = 0; y < Math.min(H, ph); y++) for (let x = 0; x < Math.min(W, pw); x++) out[y * W + x] = src[y * stride + x];
  pix.destroy();
  return out;
}

export interface CompareResult {
  regions: number;
  pagesCompared: number;
  pagesOnlyHere: number;
  pagesOnlyThere: number;
  changedPages: number[];
}

export function compareDocs(doc: mupdf.PDFDocument, other: mupdf.Document, color: [number, number, number]): CompareResult {
  const n = Math.min(doc.countPages(), other.countPages());
  const SCALE = 1.5; // pixels per point
  const CELL = 6; // pixels
  let regions = 0;
  const changedPages: number[] = [];
  for (let p = 0; p < n; p++) {
    const page = doc.loadPage(p);
    const prev = other.loadPage(p);
    const [ox, oy, ox1, oy1] = page.getBounds();
    const w = ox1 - ox;
    const h = oy1 - oy;
    const a = gray(page, SCALE, w, h);
    const b = gray(prev, SCALE, w, h);
    const W = Math.round(w * SCALE);
    const H = Math.round(h * SCALE);
    const gw = Math.ceil(W / CELL);
    const gh = Math.ceil(H / CELL);
    const grid = new Uint8Array(gw * gh);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) if (Math.abs(a[y * W + x] - b[y * W + x]) > 48) grid[((y / CELL) | 0) * gw + ((x / CELL) | 0)] = 1;
    // Join nearby changes into regions (connected cells, with a little reach).
    const seen = new Uint8Array(gw * gh);
    const boxes: [number, number, number, number][] = [];
    const R = 2;
    for (let s = 0; s < grid.length; s++) {
      if (!grid[s] || seen[s]) continue;
      const stack = [s];
      seen[s] = 1;
      let [x0, y0, x1, y1] = [gw, gh, 0, 0];
      let cells = 0;
      while (stack.length) {
        const c = stack.pop()!;
        const cx = c % gw;
        const cy = (c / gw) | 0;
        cells++;
        x0 = Math.min(x0, cx);
        y0 = Math.min(y0, cy);
        x1 = Math.max(x1, cx);
        y1 = Math.max(y1, cy);
        for (let dy = -R; dy <= R; dy++)
          for (let dx = -R; dx <= R; dx++) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
            const k = ny * gw + nx;
            if (grid[k] && !seen[k]) {
              seen[k] = 1;
              stack.push(k);
            }
          }
      }
      if (cells < 2) continue; // ignore specks
      const k = CELL / SCALE;
      boxes.push([x0 * k - 3, y0 * k - 3, (x1 + 1) * k + 3, (y1 + 1) * k + 3]);
    }
    if (!boxes.length) {
      page.destroy();
      prev.destroy();
      continue;
    }
    changedPages.push(p);
    const [px, py] = prev.getBounds();
    const diff = wordDiff(words(page, ox, oy), words(prev, px, py));
    const inBox = (wd: Word, bx: number[]) => wd.box[0] < bx[2] && wd.box[2] > bx[0] && wd.box[1] < bx[3] && wd.box[3] > bx[1];
    for (const bx of boxes) {
      const added = diff.added.filter((wd) => inBox(wd, bx)).map((wd) => wd.text);
      const removed = diff.removed.filter((wd) => inBox(wd, bx)).map((wd) => wd.text);
      const parts: string[] = [];
      if (added.length) parts.push(`Added: ${added.join(" ")}`);
      if (removed.length) parts.push(`Removed: ${removed.join(" ")}`);
      const annot = page.createAnnotation("Square");
      annot.setRect([bx[0] + ox, bx[1] + oy, bx[2] + ox, bx[3] + oy]);
      annot.setColor(color);
      annot.setBorderWidth(1.5);
      annot.setBorderEffect("Cloudy");
      annot.setBorderEffectIntensity(1);
      annot.setContents(parts.length ? parts.join("\n") : "Graphics changed");
      annot.setAuthor("Compare");
      annot.getObject().put("Subj", (doc as mupdf.PDFDocument).newString("Change"));
      annot.update();
      regions++;
    }
    page.update();
    page.destroy();
    prev.destroy();
  }
  return {
    regions,
    pagesCompared: n,
    pagesOnlyHere: Math.max(0, doc.countPages() - other.countPages()),
    pagesOnlyThere: Math.max(0, other.countPages() - doc.countPages()),
    changedPages,
  };
}
