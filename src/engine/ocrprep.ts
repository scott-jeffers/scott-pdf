// What OCR should and shouldn't do on a page, decided from what's already there.
//
// Drawing sets are often scans with a few lines of real text (a title block,
// a footer, page numbers). Counting the page's text alone calls those pages
// "already searchable", so OCR skipped every sheet. Here a page counts as
// searchable only when its large pictures have text over them too.

import * as mupdf from "mupdf";

type Box = [number, number, number, number];

/** A picture covering at least this share of the page is treated as a possible scan. */
const LARGE_IMAGE = 0.1;
/** Letters over a picture before it counts as already recognized. */
const MIN_CHARS = 20;

export interface PageImage {
  /** Bounds in page space, from the page's top-left. */
  box: Box;
  /** The picture's own pixels per page point (its scan resolution / 72). */
  density: number;
}

/** The large pictures on a page (possible scans), largest first. */
export function largeImages(page: mupdf.Page): PageImage[] {
  const [ox, oy, ox1, oy1] = page.getBounds();
  const pageArea = Math.max(1, (ox1 - ox) * (oy1 - oy));
  const boxes: PageImage[] = [];
  const add = (img: mupdf.Image, ctm: mupdf.Matrix) => {
    // An image fills the unit square under its matrix.
    const [a, b, c, d, e, f] = ctm;
    const xs = [e, a + e, c + e, a + c + e];
    const ys = [f, b + f, d + f, b + d + f];
    const box: Box = [Math.max(ox, Math.min(...xs)) - ox, Math.max(oy, Math.min(...ys)) - oy, Math.min(ox1, Math.max(...xs)) - ox, Math.min(oy1, Math.max(...ys)) - oy];
    const area = (box[2] - box[0]) * (box[3] - box[1]);
    if (box[2] > box[0] && box[3] > box[1] && area >= LARGE_IMAGE * pageArea) {
      // Pixels per point, from the whole picture (before clipping to the page).
      const full = Math.abs(a * d - b * c);
      boxes.push({ box, density: full > 0 ? Math.sqrt((img.getWidth() * img.getHeight()) / full) : 1 });
    }
  };
  const dev = new mupdf.Device({
    fillImage: (img, ctm) => add(img, ctm),
    fillImageMask: (img, ctm) => add(img, ctm),
  });
  try {
    page.run(dev, mupdf.Matrix.identity);
  } finally {
    dev.close();
    dev.destroy();
  }
  const area = (b: Box) => (b[2] - b[0]) * (b[3] - b[1]);
  return boxes.sort((p, q) => area(q.box) - area(p.box));
}

/** Boxes of the letters already on a page (in page space, from the page's top-left). */
function letterBoxes(page: mupdf.Page): Box[] {
  const [ox, oy] = page.getBounds();
  const st = page.toStructuredText("");
  const boxes: Box[] = [];
  try {
    st.walk({
      onChar(c, _origin, _font, _size, quad) {
        if (!c.trim()) return;
        const xs = [quad[0], quad[2], quad[4], quad[6]];
        const ys = [quad[1], quad[3], quad[5], quad[7]];
        boxes.push([Math.min(...xs) - ox, Math.min(...ys) - oy, Math.max(...xs) - ox, Math.max(...ys) - oy]);
      },
    });
  } finally {
    st.destroy();
  }
  return boxes;
}

const inside = (x: number, y: number, b: Box) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];

/**
 * Whether a page is already searchable. Pages without large pictures go by
 * their text alone; pages with them need text over every one of them.
 */
export function pageIsSearchable(doc: mupdf.Document, index: number): boolean {
  const page = doc.loadPage(index);
  try {
    const letters = letterBoxes(page);
    const images = largeImages(page).map((i) => i.box);
    if (!images.length) return letters.length > MIN_CHARS;
    return images.every((img) => {
      let n = 0;
      for (const l of letters) if (inside((l[0] + l[2]) / 2, (l[1] + l[3]) / 2, img) && ++n >= MIN_CHARS) return true;
      return false;
    });
  } finally {
    page.destroy();
  }
}

export interface PlacedWord {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Drop recognized words that sit on text the page already has, so running OCR
 * on a page with some real text (or recognized before) doesn't add a second copy
 * of it: search would find everything twice and selection would double up.
 */
export function withoutExistingText(doc: mupdf.Document, index: number, words: PlacedWord[]): PlacedWord[] {
  const page = doc.loadPage(index);
  let letters: Box[];
  try {
    letters = letterBoxes(page);
  } finally {
    page.destroy();
  }
  if (!letters.length) return words;
  return words.filter((w) => {
    // Covered when half the word's area already has letters on it.
    const area = Math.max(1e-6, w.width * w.height);
    let covered = 0;
    for (const l of letters) {
      const ix = Math.min(w.x + w.width, l[2]) - Math.max(w.x, l[0]);
      const iy = Math.min(w.y + w.height, l[3]) - Math.max(w.y, l[1]);
      if (ix > 0 && iy > 0 && (covered += ix * iy) >= area / 2) return false;
    }
    return true;
  });
}
