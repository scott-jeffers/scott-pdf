// OCR: recognize text in scanned pages with Tesseract (WebAssembly), running
// on this device. The engine files are served by ScottPDF itself.

import type { Worker as TesseractWorker } from "tesseract.js";

let worker: Promise<TesseractWorker> | null = null;

function assetBase(): string {
  return new URL(`${import.meta.env.BASE_URL}ocr/`, location.href).href;
}

async function getWorker(): Promise<TesseractWorker> {
  if (!worker) {
    worker = (async () => {
      const { createWorker } = await import("tesseract.js");
      const base = assetBase();
      return createWorker("eng", 1, {
        workerPath: base + "worker.min.js",
        corePath: base,
        langPath: base,
        gzip: true,
        cacheMethod: "none",
        workerBlobURL: false,
      });
    })();
    worker.catch(() => (worker = null));
  }
  return worker;
}

export interface OcrWord {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Recognize words in a page image rendered at `dpi`; positions come back in PDF points. */
export async function recognize(image: Blob, dpi: number): Promise<OcrWord[]> {
  const w = await getWorker();
  const { data } = await w.recognize(image, {}, { blocks: true, text: false });
  const k = 72 / dpi;
  const words: OcrWord[] = [];
  for (const block of data.blocks ?? [])
    for (const para of block.paragraphs)
      for (const line of para.lines)
        for (const word of line.words) {
          if (word.confidence < 30 || !word.text.trim()) continue;
          // Use the line's height for every word so the text layer lines up evenly.
          const top = Math.min(word.bbox.y0, line.bbox.y0);
          const bottom = Math.max(word.bbox.y1, line.bbox.y1);
          words.push({ text: word.text, x: word.bbox.x0 * k, y: top * k, width: (word.bbox.x1 - word.bbox.x0) * k, height: (bottom - top) * k });
        }
  return words;
}
