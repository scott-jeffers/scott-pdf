// OCR: recognize text in scanned pages with Tesseract (WebAssembly), running
// on this device. The engine files are served by ScottPDF itself.

import type { Worker as TesseractWorker } from "tesseract.js";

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

/** Idle recognizers, per language, kept for the next run. Each one is a separate
 *  WebAssembly worker, so several pages are recognized at the same time. */
const idle = new Map<string, TesseractWorker[]>();

async function createRecognizer(lang: string): Promise<TesseractWorker> {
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
}

/** How many pages to recognize at once: most of the processor, within memory. */
export function ocrParallelism(): number {
  const cores = navigator.hardwareConcurrency || 4;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  const phone = /Android|iPhone|iPad|Mobi/.test(navigator.userAgent);
  let n = Math.max(1, cores - 1);
  n = Math.min(n, phone ? 2 : 6);
  if (memory < 4) n = Math.min(n, 2);
  return n;
}

export class Stopped extends Error {
  constructor() {
    super("Stopped");
    this.name = "Stopped";
  }
}

/**
 * Recognize many pages, several at a time. `render` makes a page image; results
 * arrive through `onPage` as each page finishes (in any order). Stops promptly when
 * `signal` aborts: pages already finished are kept, the rest are dropped.
 */
export async function recognizePages(opts: {
  pages: number[];
  dpi: number;
  lang: string;
  signal: AbortSignal;
  render: (page: number) => Promise<Blob>;
  onPage: (page: number, words: OcrWord[]) => void;
}): Promise<void> {
  const { pages, dpi, lang, signal } = opts;
  const count = Math.min(ocrParallelism(), pages.length);
  const pool = idle.get(lang) ?? [];
  idle.set(lang, []);
  const busy = new Set<TesseractWorker>();
  let next = 0;
  let stoppedEarly = false;
  const onAbort = () => {
    // Stop at once: end the recognizers that are mid-page (new ones start next time).
    stoppedEarly = true;
    for (const w of busy) void w.terminate();
  };
  signal.addEventListener("abort", onAbort, { once: true });
  // A recognizer that's ended mid-page never answers, so waits also end on Stop.
  const stopped = new Promise<never>((_, reject) => {
    if (signal.aborted) reject(new Stopped());
    signal.addEventListener("abort", () => reject(new Stopped()), { once: true });
  });
  stopped.catch(() => undefined);
  const untilStopped = <T,>(p: Promise<T>) => Promise.race([p, stopped]);
  // Render one page ahead of each recognizer so neither waits for the other.
  const rendered = new Map<number, Promise<Blob>>();
  const take = (i: number) => {
    if (i >= pages.length) return undefined;
    if (!rendered.has(i)) rendered.set(i, opts.render(pages[i]));
    const p = rendered.get(i)!;
    rendered.delete(i);
    if (i + count < pages.length && !rendered.has(i + count)) rendered.set(i + count, opts.render(pages[i + count]));
    return p;
  };
  const lane = async () => {
    let w: TesseractWorker | undefined;
    try {
      while (!signal.aborted && next < pages.length) {
        const i = next++;
        const image = take(i)!;
        w ??= pool.pop() ?? (await untilStopped(createRecognizer(lang)));
        if (signal.aborted) break;
        busy.add(w);
        const { data } = await untilStopped(image.then((img) => w!.recognize(img, {}, { blocks: true, text: false })));
        busy.delete(w);
        if (signal.aborted) break;
        opts.onPage(pages[i], wordsFrom(data, dpi));
      }
    } finally {
      if (w && !stoppedEarly) idle.get(lang)!.push(w);
      else if (w) void w.terminate();
    }
  };
  try {
    await Promise.all(Array.from({ length: count }, lane));
  } catch (err) {
    if (!signal.aborted) throw err;
  } finally {
    signal.removeEventListener("abort", onAbort);
    // Leftover spare recognizers from a bigger earlier run.
    for (const w of pool) idle.get(lang)!.push(w);
  }
  if (signal.aborted) throw new Stopped();
}

export interface OcrWord {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

type Recognized = Awaited<ReturnType<TesseractWorker["recognize"]>>["data"];

/** A word worth keeping: it has a letter or digit, and short ones need to be sure.
 *  On drawings, line work (leaders, hatching, wall ends) reads as "|", "=", "Il"
 *  and the like at low confidence; those would turn up in search and selection. */
export function keepWord(text: string, confidence: number): boolean {
  const t = text.trim();
  if (!t || confidence < 30) return false;
  const alnum = t.replace(/[^\p{L}\p{N}]/gu, "").length;
  if (!alnum) return false;
  if (alnum <= 2 && confidence < 60) return false;
  return true;
}

function wordsFrom(data: Recognized, dpi: number): OcrWord[] {
  const k = 72 / dpi;
  const words: OcrWord[] = [];
  for (const block of data.blocks ?? [])
    for (const para of block.paragraphs)
      for (const line of para.lines) {
        const kept = line.words.filter((w) => keepWord(w.text, w.confidence));
        if (!kept.length) continue;
        // Give every word on a line the same height so the text layer lines up
        // evenly. Take it from the words kept, not the whole line: on drawings a
        // line often includes a leader or wall line that makes it far too tall.
        const top = Math.min(...kept.map((w) => w.bbox.y0));
        const bottom = Math.max(...kept.map((w) => w.bbox.y1));
        for (const word of kept)
          words.push({ text: word.text.trim(), x: word.bbox.x0 * k, y: top * k, width: (word.bbox.x1 - word.bbox.x0) * k, height: (bottom - top) * k });
      }
  return words;
}
