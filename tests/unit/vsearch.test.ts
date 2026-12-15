import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { renderClips } from "../../src/engine/clips";
import type { Engine } from "../../src/engine/client";
import type { DocumentInfo } from "../../src/engine/protocol";
import { longLines, visualSearch, type Match } from "../../src/vsearch";
import { buildPdf, makeSheet, scanned, type Truth } from "../vsearch/plan";

// A 17" x 11" plan with known symbol positions (see tests/vsearch/plan.ts), as
// drawn and as a scan. tests/vsearch/bench.ts measures the same thing on full
// ARCH D sheets.
const sheet = makeSheet(7, 0, { small: true });
const built = buildPdf([sheet]);
const truth = built.truth;
const info = { pageCount: 1, pages: [{ width: sheet.width, height: sheet.height }] } as unknown as DocumentInfo;
const engineFor = (doc: mupdf.PDFDocument) => ({ call: async (_: string, a: { page: number; scale: number; clips: [] }) => renderClips(doc.loadPage(a.page), a.scale, a.clips) }) as unknown as Engine;
const vector = engineFor(built.doc);
let scan: Engine | null = null;

const centre = (r: Truth["rect"]) => [r.x + r.width / 2, r.y + r.height / 2];

/** Box one plain copy of a kind (2pt loose, as people drag) and grade what comes back. */
async function search(kind: string, opts: { engine?: Engine; mirrors?: boolean; threshold?: number } = {}) {
  const q = truth.find((t) => t.kind === kind && !t.legend && !t.mirrored && !t.crossed)!;
  const rect = { x: q.rect.x - 2, y: q.rect.y - 2, width: q.rect.width + 4, height: q.rect.height + 4 };
  const matches: Match[] = await visualSearch(opts.engine ?? vector, info, { page: 0, rect }, { pages: [0], rotations: true, mirrors: opts.mirrors ?? true, threshold: opts.threshold ?? 0.75 });
  const copies = truth.filter((t) => t.kind === kind && !t.legend);
  const found = new Set<Truth>();
  const wrong: string[] = [];
  for (const m of matches) {
    const [mx, my] = centre(m.rect);
    const near = truth.filter((t) => Math.abs(centre(t.rect)[0] - mx) < Math.max(3, t.rect.width / 3) && Math.abs(centre(t.rect)[1] - my) < Math.max(3, t.rect.height / 3));
    if (near.some((t) => t.legend)) continue; // the sheet's symbol legend: either way is fine
    const hit = near.find((t) => t.kind === kind && !found.has(t));
    if (hit) found.add(hit);
    else wrong.push(near[0]?.kind ?? "nothing");
  }
  return { copies, found, wrong };
}

describe("visual search", () => {
  it("finds receptacles on every wall, turned, and not the quad look-alike", async () => {
    const r = await search("duplex");
    expect(r.copies.length).toBeGreaterThan(20);
    expect(r.found.size).toBe(r.copies.length);
    expect(r.wrong).toEqual([]);
  }, 60_000);

  it("tells look-alikes apart", async () => {
    // Quad vs duplex receptacle, A vs B tags, smoke detector vs light (circle + SD
    // vs circle + X), plain can vs light, and S vs S3 (the S of an S3 is an S).
    for (const kind of ["quad", "tagA", "tagB", "smoke", "can", "light", "switch"]) {
      const r = await search(kind);
      expect(r.wrong, kind).toEqual([]);
      expect(r.found.size / r.copies.length, kind).toBeGreaterThanOrEqual(0.85);
    }
  }, 120_000);

  it("finds mirrored doors only when asked", async () => {
    const all = await search("door");
    const mirrored = all.copies.filter((t) => t.mirrored);
    expect(mirrored.length).toBeGreaterThan(0);
    expect([...all.found].filter((t) => t.mirrored).length).toBe(mirrored.length);
    const plain = await search("door", { mirrors: false });
    expect([...plain.found].filter((t) => t.mirrored).length).toBe(0);
  }, 60_000);

  it("works on a scanned sheet", async () => {
    scan ??= engineFor(scanned(built.doc));
    // (Tag letters on scans are the known weak spot: A and B tags can still mix.)
    for (const kind of ["duplex", "light", "can"]) {
      const r = await search(kind, { engine: scan });
      expect(r.found.size / r.copies.length, kind).toBeGreaterThanOrEqual(0.85);
      expect(r.wrong.length, kind).toBeLessThanOrEqual(1);
    }
  }, 120_000);

  it("leaves markups out of what it looks at", () => {
    const doc = new mupdf.PDFDocument();
    const page = doc.addPage([0, 0, 200, 200], 0, doc.addObject({}), "");
    doc.insertPage(-1, page);
    const p = doc.loadPage(0) as mupdf.PDFPage;
    const a = p.createAnnotation("Square");
    a.setRect([50, 50, 150, 150]);
    a.setInteriorColor([0, 0, 0]);
    a.update();
    const [clip] = renderClips(p, 1, [{ x: 0, y: 0, width: 200, height: 200 }]);
    expect(Math.min(...clip.grey)).toBe(255);
  });
});

describe("long lines", () => {
  it("are found in every direction, and short strokes are left alone", () => {
    const w = 60;
    const h = 60;
    const ink = new Uint8Array(w * h);
    for (let x = 0; x < w; x++) ink[10 * w + x] = 1; // across
    for (let y = 0; y < h; y++) ink[y * w + 50] = 1; // down
    for (let k = 0; k < 40; k++) ink[(15 + k) * w + 5 + k] = 1; // diagonal
    for (let y = 40; y < 46; y++) for (let x = 20; x < 26; x++) ink[y * w + x] = 1; // a small square
    const lines = longLines({ w, h, ink }, 30);
    expect(lines[10 * w + 30]).toBe(1);
    expect(lines[30 * w + 50]).toBe(1);
    expect(lines[35 * w + 25]).toBe(1);
    expect(lines[42 * w + 22]).toBe(0);
  });
});
