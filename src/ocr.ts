// OCR: recognize text in scanned pages with Tesseract (WebAssembly), running
// on this device. The engine files are served by ScottPDF itself.

import type { Worker as TesseractWorker } from "tesseract.js";

const workers = new Map<string, Promise<TesseractWorker>>();

/** Languages offered. English ships with ScottPDF; others download once (your document is never sent). */
export const OCR_LANGUAGES: [string, string][] = [
  ["eng", "English"], ["spa", "Spanish"], ["fra", "French"], ["deu", "German"], ["ita", "Italian"], ["por", "Portuguese"],
  ["nld", "Dutch"], ["pol", "Polish"], ["swe", "Swedish"], ["dan", "Danish"], ["nor", "Norwegian"], ["fin", "Finnish"],
  ["ces", "Czech"], ["ron", "Romanian"], ["hun", "Hungarian"], ["tur", "Turkish"], ["ell", "Greek"], ["rus", "Russian"],
  ["ukr", "Ukrainian"], ["ara", "Arabic"], ["heb", "Hebrew"], ["hin", "Hindi"], ["vie", "Vietnamese"], ["tha", "Thai"],
  ["ind", "Indonesian"], ["chi_sim", "Chinese (Simplified)"], ["chi_tra", "Chinese (Traditional)"], ["jpn", "Japanese"], ["kor", "Korean"],
];

function assetBase(): string {
  return new URL(`${import.meta.env.BASE_URL}ocr/`, location.href).href;
}

async function getWorker(lang: string): Promise<TesseractWorker> {
  let w = workers.get(lang);
  if (!w) {
    w = (async () => {
      const { createWorker } = await import("tesseract.js");
      const base = assetBase();
      const langPath = lang === "eng" ? base : `https://cdn.jsdelivr.net/npm/@tesseract.js-data/${lang}/4.0.0_best_int`;
      return createWorker(lang, 1, {
        workerPath: base + "worker.min.js",
        corePath: base,
        langPath,
        gzip: true,
        cacheMethod: lang === "eng" ? "none" : "write",
        workerBlobURL: false,
      });
    })();
    w.catch(() => workers.delete(lang));
    workers.set(lang, w);
  }
  return w;
}

export interface OcrWord {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Recognize words in a page image rendered at `dpi`; positions come back in PDF points. */
export async function recognize(image: Blob, dpi: number, lang = "eng"): Promise<OcrWord[]> {
  const w = await getWorker(lang);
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
