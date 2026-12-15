// Measures visual search on synthetic plans with known symbol positions.
//   npm run bench:vsearch -- [--pages N] [--scan] [--thresholds 0.85,0.75,0.65] [--kinds duplex,tagA]
//                            [--out results.json] [--save plan.pdf] [--orig path/to/old/vsearch.ts]
// SHOW_WRONG=1 / SHOW_MISSES=1 print each wrong match and missed copy.
// For each symbol kind, boxes one copy (a little loosely, the way people drag) and
// scores what comes back: a match is right when it lands on a copy of that kind.

import * as mupdf from "mupdf";
import { writeFileSync } from "node:fs";
import { visualSearch as current, type Match } from "../../src/vsearch";
import type { Engine } from "../../src/engine/client";
import type { DocumentInfo } from "../../src/engine/protocol";
import { renderClips } from "../../src/engine/clips";
import { buildPdf, makeSheet, scanned, SYMBOLS, type Truth, type Rect } from "./plan";

const args = process.argv.slice(2);
const opt = (k: string, d: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const nPages = Number(opt("--pages", "2"));
const scan = args.includes("--scan");
const out = opt("--out", "");
const save = opt("--save", "");
const visualSearch: typeof current = args.includes("--orig") ? (await import(opt("--orig", ""))).visualSearch : current;
const thresholds = opt("--thresholds", "0.85,0.75,0.65").split(",").map(Number);

const sheets = Array.from({ length: nPages }, (_, i) => makeSheet(1000 + i, i, { odd: true }));
const built = buildPdf(sheets);
let doc: mupdf.PDFDocument = built.doc;
const truth = built.truth;

if (scan) doc = scanned(doc);
if (save) writeFileSync(save, doc.saveToBuffer("compress").asUint8Array());

const engine = {
  async call(name: string, a: { page: number; scale: number; clip?: Rect; clips?: Rect[] }) {
    if (name === "render-clips") return renderClips(doc.loadPage(a.page), a.scale, a.clips!);
    if (name !== "render") throw new Error(name);
    const page = doc.loadPage(a.page);
    const { scale, clip } = a;
    let pixmap: mupdf.Pixmap;
    if (clip) {
      const bbox: mupdf.Rect = [Math.floor(clip.x * scale), Math.floor(clip.y * scale), Math.ceil((clip.x + clip.width) * scale), Math.ceil((clip.y + clip.height) * scale)];
      pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, bbox, false);
      pixmap.clear(255);
      const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pixmap);
      page.run(dev, [scale, 0, 0, scale, 0, 0]);
      dev.close();
    } else pixmap = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
    const width = pixmap.getWidth();
    const height = pixmap.getHeight();
    const stride = pixmap.getStride();
    const src = pixmap.getPixels();
    const o = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const s = y * stride + x * 3;
        const d = (y * width + x) * 4;
        o[d] = src[s];
        o[d + 1] = src[s + 1];
        o[d + 2] = src[s + 2];
        o[d + 3] = 255;
      }
    return { page: a.page, width, height, pixels: o.buffer };
  },
} as unknown as Engine;

const info = { pageCount: doc.countPages(), pages: Array.from({ length: doc.countPages() }, (_, i) => ({ width: sheets[i].width, height: sheets[i].height })) } as unknown as DocumentInfo;

const centre = (r: Rect) => [r.x + r.width / 2, r.y + r.height / 2];
function grade(kind: string, matches: Match[]) {
  const mine = truth.filter((t) => t.kind === kind && !t.legend);
  const claimed = new Set<Truth>();
  let tp = 0;
  let falses = 0;
  const lows = { symbol: 1, page: 1, worstPart: 1 };
  const wrong: Record<string, number> = {};
  for (const m of matches) {
    const [mx, my] = centre(m.rect);
    const near = truth.filter((t) => t.page === m.page && Math.abs(centre(t.rect)[0] - mx) < Math.max(3, t.rect.width / 3) && Math.abs(centre(t.rect)[1] - my) < Math.max(3, t.rect.height / 3));
    const hit = near.find((t) => t.kind === kind && !claimed.has(t));
    if (near.some((t) => t.legend)) continue;
    if (hit) {
      claimed.add(hit);
      tp++;
      dump.push({ kind, right: true, d: m.detail });
      if (m.detail) for (const k of ["symbol", "page", "worstPart"] as const) lows[k] = Math.min(lows[k], m.detail[k]);
    } else {
      const k = near.find((t) => t.kind !== kind)?.kind ?? (near.length ? "duplicate" : "nothing");
      wrong[k] = (wrong[k] ?? 0) + 1;
      if (process.env.SHOW_WRONG) console.log("    wrong", kind, "->", k, m.page, Math.round(m.rect.x), Math.round(m.rect.y), JSON.stringify(m.detail));
      falses++;
      dump.push({ kind, right: false, other: k, d: m.detail });
    }
  }
  const missed = mine.filter((t) => !claimed.has(t));
  const missedBy = {
    mirrored: missed.filter((t) => t.mirrored).length,
    crossed: missed.filter((t) => t.crossed).length,
    odd: missed.filter((t) => t.odd).length,
    plain: missed.filter((t) => !t.mirrored && !t.crossed && !t.odd).length,
  };
  if (process.env.SHOW_MISSES) for (const t of missed.filter((t) => !t.odd)) console.log("    missed", kind, t.page, JSON.stringify(t.rect), t.mirrored ? "mirrored" : "", t.crossed ? "crossed" : "");
  // Quarter-turn copies, the ones search promises to find.
  const fair = mine.filter((t) => !t.odd);
  const fairFound = fair.filter((t) => claimed.has(t)).length;
  if (process.env.SHOW_WRONG) console.log("    lowest right:", kind, JSON.stringify(lows));
  return { kind, total: mine.length, found: tp, fair: fair.length, fairFound, falses, wrong, missedBy };
}

const results: unknown[] = [];
const dump: unknown[] = [];
const t0 = Date.now();
for (const th of thresholds) {
  let TP = 0, FP = 0, N = 0, FAIR = 0, FAIRF = 0;
  const rows: ReturnType<typeof grade>[] = [];
  for (const kind of opt("--kinds", Object.keys(SYMBOLS).join(",")).split(",")) {
    // Box a plain copy on the first sheet, 2pt loose, the way people drag.
    const q = truth.find((t) => t.kind === kind && t.page === 0 && !t.crossed && !t.odd && !t.mirrored && !t.legend) ?? truth.find((t) => t.kind === kind)!;
    const pad = 2;
    const rect = { x: q.rect.x - pad, y: q.rect.y - pad, width: q.rect.width + 2 * pad, height: q.rect.height + 2 * pad };
    const st = Date.now();
    const m = await visualSearch(engine, info, { page: q.page, rect }, { pages: Array.from({ length: info.pageCount }, (_, i) => i), rotations: true, mirrors: true, threshold: th });
    const g = grade(kind, m);
    rows.push(g);
    TP += g.found;
    FP += g.falses;
    N += g.total;
    FAIR += g.fair;
    FAIRF += g.fairFound;
    console.log(`  ${th} ${kind.padEnd(8)} found ${g.found}/${g.total}  wrong ${g.falses} ${JSON.stringify(g.wrong)} missed ${JSON.stringify(g.missedBy)}  ${Date.now() - st}ms`);
  }
  const recall = TP / N;
  const precision = TP / Math.max(1, TP + FP);
  console.log(`threshold ${th}: recall ${(recall * 100).toFixed(1)}% (quarter-turn copies ${((FAIRF / FAIR) * 100).toFixed(1)}%), precision ${(precision * 100).toFixed(1)}%, ${TP} right, ${FP} wrong, ${N - TP} missed`);
  results.push({ threshold: th, recall, precision, fairRecall: FAIRF / FAIR, TP, FP, N, rows });
}
console.log(`total ${((Date.now() - t0) / 1000).toFixed(1)}s`);
if (process.env.DUMP) writeFileSync(process.env.DUMP, JSON.stringify(dump));
if (out) writeFileSync(out, JSON.stringify({ scan, pages: nPages, results }, null, 1));
