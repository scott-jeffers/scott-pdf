// Sheets in a drawing set: sheet numbers and titles read from title blocks,
// kept as PDF page labels (what Acrobat and Bluebeam show), and every reference
// to another sheet ("A-201", "3/A-501") turned into a link to it.

import * as mupdf from "mupdf";

type R4 = [number, number, number, number];

interface Token {
  text: string;
  rect: R4;
  size: number;
}

/** A sheet number: A-201, A201, S1.01, M-2.1, FP-101, A-101A, G001… */
const SHEET_RE = /^[A-Z]{1,3}[-.]?\d{1,3}(?:[.-]\d{1,3})?[A-Z]?$/;
const NOT_TITLE = /\b(SCALE|DATE|DRAWN|CHECKED|APPROVED|PROJECT|SHEET|NO\.?|REV(ISION)?S?|JOB|ISSUE|SEAL|COPYRIGHT|NORTH|DESCRIPTION|BY)\b/;

function origin(page: mupdf.PDFPage): [number, number] {
  const b = page.getBounds();
  return [b[0], b[1]];
}

/** Words on a page, split at spaces and at slashes (so "3/A-501" gives "A-501"). */
function tokens(page: mupdf.PDFPage): { tokens: Token[]; lines: { text: string; rect: R4; size: number }[] } {
  const [ox, oy] = origin(page);
  const st = page.toStructuredText("preserve-whitespace");
  const out: Token[] = [];
  const lines: { text: string; rect: R4; size: number }[] = [];
  let cur: { c: string; q: number[]; size: number }[] = [];
  let lineText = "";
  let lineSize = 0;
  let lineRect: R4 | null = null;
  const flush = () => {
    // Trim punctuation around the word, keeping what's inside.
    while (cur.length && /[^A-Za-z0-9]/.test(cur[0].c)) cur.shift();
    while (cur.length && /[^A-Za-z0-9]/.test(cur[cur.length - 1].c)) cur.pop();
    if (cur.length) {
      const xs = cur.flatMap((c) => [c.q[0], c.q[2], c.q[4], c.q[6]]);
      const ys = cur.flatMap((c) => [c.q[1], c.q[3], c.q[5], c.q[7]]);
      out.push({ text: cur.map((c) => c.c).join(""), rect: [Math.min(...xs) - ox, Math.min(...ys) - oy, Math.max(...xs) - ox, Math.max(...ys) - oy], size: Math.max(...cur.map((c) => c.size)) });
    }
    cur = [];
  };
  st.walk({
    beginLine(bbox) {
      lineText = "";
      lineSize = 0;
      lineRect = [bbox[0] - ox, bbox[1] - oy, bbox[2] - ox, bbox[3] - oy];
    },
    onChar(c, _o, _f, size, quad) {
      lineText += c;
      lineSize = Math.max(lineSize, size);
      if (/\s|\//.test(c)) flush();
      else cur.push({ c, q: quad as number[], size });
    },
    endLine() {
      flush();
      if (lineRect && lineText.trim()) lines.push({ text: lineText.trim().replace(/\s+/g, " "), rect: lineRect, size: lineSize });
    },
  });
  st.destroy();
  return { tokens: out, lines };
}

/** Guess each page's sheet number and title from its title block. */
export function detectSheets(doc: mupdf.PDFDocument): { number: string | null; title: string | null }[] {
  const n = doc.countPages();
  const result: { number: string | null; title: string | null }[] = [];
  for (let i = 0; i < n; i++) {
    const page = doc.loadPage(i);
    const [x0, y0, x1, y1] = page.getBounds();
    const w = x1 - x0;
    const h = y1 - y0;
    const { tokens: toks, lines } = tokens(page);
    page.destroy();
    // Title blocks sit at the bottom right or down the right edge; the sheet number is the biggest text there.
    let best: Token | null = null;
    let bestScore = 0;
    for (const t of toks) {
      if (!SHEET_RE.test(t.text)) continue;
      const cx = (t.rect[0] + t.rect[2]) / 2 / w;
      const cy = (t.rect[1] + t.rect[3]) / 2 / h;
      const place = cx > 0.6 && cy > 0.6 ? 3 : cx > 0.75 ? 2 : cy > 0.8 ? 1.4 : 1;
      const score = t.size * place;
      if (score > bestScore) {
        bestScore = score;
        best = t;
      }
    }
    let title: string | null = null;
    if (best) {
      const b = best;
      const near = lines
        .filter((l) => !l.text.includes(b.text) && l.text.length >= 3 && l.text.length <= 48)
        .filter((l) => /[A-Z]{2}/.test(l.text) && l.text === l.text.toUpperCase() && !NOT_TITLE.test(l.text) && !/\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/.test(l.text) && !/^[\d\s'"=/.:-]+$/.test(l.text))
        .map((l) => ({ l, d: Math.hypot((l.rect[0] + l.rect[2]) / 2 - (b.rect[0] + b.rect[2]) / 2, (l.rect[1] + l.rect[3]) / 2 - (b.rect[1] + b.rect[3]) / 2) }))
        .filter((x) => x.d < Math.max(260, Math.min(w, h) * 0.25));
      near.sort((a, c) => c.l.size - a.l.size || a.d - c.d);
      if (near[0]) title = titleCase(near[0].l.text);
    }
    result.push({ number: best?.text ?? null, title });
  }
  return result;
}

function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|[\s(/-])([a-z])/g, (_m, p, c) => p + c.toUpperCase());
}

/**
 * Link every mention of another sheet's number to that sheet. Skips a page's
 * own number and places that already have a link. Returns how many were made.
 */
export function linkSheets(doc: mupdf.PDFDocument, sheets: { page: number; number: string }[], external: { number: string; file: string; page: number }[] = []): number {
  // Sheets in other files of a set become links that open that file (a GoToR action, by
  // relative file name, so the links work in Acrobat and Bluebeam with the files side by side).
  const target = new Map<string, number | string>();
  // MuPDF decodes %XX in the link and stops the name at #, so those two are escaped.
  const fileUri = (name: string) => name.replace(/%/g, "%25").replace(/#/g, "%23");
  for (const s of external) if (s.number.trim()) target.set(norm(s.number), `file:${fileUri(s.file)}#page=${s.page + 1}`);
  for (const s of sheets) if (s.number.trim()) target.set(norm(s.number), s.page);
  if (!target.size) return 0;
  let made = 0;
  const n = doc.countPages();
  for (let i = 0; i < n; i++) {
    const page = doc.loadPage(i);
    const [ox, oy] = origin(page);
    const existing = page.getLinks().map((l) => l.getBounds());
    const { tokens: toks } = tokens(page);
    for (const t of toks) {
      const to = target.get(norm(t.text));
      if (to === undefined || to === i) continue;
      const r: R4 = [t.rect[0] + ox - 1, t.rect[1] + oy - 1, t.rect[2] + ox + 1, t.rect[3] + oy + 1];
      const cx = (r[0] + r[2]) / 2;
      const cy = (r[1] + r[3]) / 2;
      if (existing.some((e) => cx >= e[0] && cx <= e[2] && cy >= e[1] && cy <= e[3])) continue;
      page.createLink(r, typeof to === "string" ? to : `#page=${to + 1}`);
      existing.push(r);
      made++;
    }
    page.update();
    page.destroy();
  }
  return made;
}

const norm = (s: string) => s.trim().toUpperCase().replace(/\s+/g, "");

// ---- Page labels ---------------------------------------------------------------------

function roman(n: number): string {
  const t: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
  let s = "";
  for (const [v, r] of t) while (n >= v) {
    s += r;
    n -= v;
  }
  return s;
}

function letters(n: number): string {
  const c = String.fromCharCode(97 + ((n - 1) % 26));
  return c.repeat(Math.floor((n - 1) / 26) + 1);
}

/** The document's page labels, or null when it has none. */
export function readLabels(doc: mupdf.PDFDocument): string[] | null {
  return labelsOf(doc, false) as string[] | null;
}

/** Labels set by hand (sheet names); null where a page just shows its number. */
export function customLabels(doc: mupdf.PDFDocument): (string | null)[] | null {
  return labelsOf(doc, true);
}

function labelsOf(doc: mupdf.PDFDocument, customOnly: boolean): (string | null)[] | null {
  const pl = doc.getTrailer().get("Root").get("PageLabels");
  if (!pl.isDictionary()) return null;
  const ranges: [number, mupdf.PDFObject][] = [];
  const walk = (node: mupdf.PDFObject, depth: number) => {
    if (depth > 8) return;
    const nums = node.get("Nums");
    if (nums.isArray()) for (let i = 0; i + 1 < nums.length; i += 2) ranges.push([nums.get(i).asNumber(), nums.get(i + 1).resolve()]);
    const kids = node.get("Kids");
    if (kids.isArray()) for (let i = 0; i < kids.length; i++) walk(kids.get(i).resolve(), depth + 1);
  };
  walk(pl, 0);
  if (!ranges.length) return null;
  ranges.sort((a, b) => a[0] - b[0]);
  const n = doc.countPages();
  const out: (string | null)[] = [];
  for (let p = 0; p < n; p++) {
    let r = ranges[0];
    for (const x of ranges) if (x[0] <= p) r = x;
    if (r[0] > p) {
      out.push(customOnly ? null : String(p + 1));
      continue;
    }
    const d = r[1];
    const prefix = d.get("P").isString() ? d.get("P").asString() : "";
    const style = d.get("S").isName() ? d.get("S").asName() : "";
    const start = d.get("St").isNumber() ? d.get("St").asNumber() : 1;
    const k = start + (p - r[0]);
    const num = style === "D" ? String(k) : style === "r" ? roman(k) : style === "R" ? roman(k).toUpperCase() : style === "a" ? letters(k) : style === "A" ? letters(k).toUpperCase() : "";
    out.push(customOnly && !prefix && style === "D" ? null : prefix + num);
  }
  return out;
}

/** Give each page a label (null or "" for a plain page number); all null removes labels. */
export function writeLabels(doc: mupdf.PDFDocument, labels: (string | null)[]): void {
  const root = doc.getTrailer().get("Root");
  if (labels.every((l) => !l || !l.trim())) {
    root.delete("PageLabels");
    return;
  }
  const nums = doc.newArray();
  labels.forEach((l, i) => {
    const d = doc.newDictionary();
    if (l && l.trim()) d.put("P", doc.newString(l.trim()));
    else {
      d.put("S", doc.newName("D"));
      d.put("St", i + 1);
    }
    nums.push(i);
    nums.push(d);
  });
  const pl = doc.newDictionary();
  pl.put("Nums", nums);
  root.put("PageLabels", doc.addObject(pl));
}
