// Grey renders of several areas of one page, for visual search. The page is read
// once into a display list and each area is drawn from it, so checking hundreds of
// candidate spots costs one pass over the page's content, not hundreds. Markups are
// left out: search looks at the drawing itself, so count markers from an earlier
// search don't hide the symbols underneath.

import * as mupdf from "mupdf";
import type { GreyClip } from "./protocol";

export interface ClipRect {
  x: number;
  y: number;
  width: number;
  height: number;
}


export function renderClips(page: mupdf.Page, scale: number, clips: ClipRect[]): GreyClip[] {
  const [ox, oy] = page.getBounds();
  const list = page.toDisplayList(false);
  const ctm: mupdf.Matrix = [scale, 0, 0, scale, -ox * scale, -oy * scale];
  try {
    return clips.map((c) => {
      const x0 = Math.floor(c.x * scale);
      const y0 = Math.floor(c.y * scale);
      const x1 = Math.max(x0 + 1, Math.ceil((c.x + c.width) * scale));
      const y1 = Math.max(y0 + 1, Math.ceil((c.y + c.height) * scale));
      const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [x0, y0, x1, y1], false);
      pix.clear(255);
      const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
      list.run(dev, ctm);
      dev.close();
      dev.destroy();
      const w = pix.getWidth();
      const h = pix.getHeight();
      const stride = pix.getStride();
      const src = pix.getPixels();
      const grey = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) grey.set(src.subarray(y * stride, y * stride + w), y * w);
      pix.destroy();
      return { x: x0, y: y0, width: w, height: h, grey };
    });
  } finally {
    list.destroy();
  }
}
