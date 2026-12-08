// Converting other formats into PDF, and PDFs out to Word, Excel,
// PowerPoint, HTML, Markdown and text. Everything runs on this device.

import type { Engine } from "./engine/client";
import type { PageStructure, StructLine } from "./engine/protocol";
import { zip } from "./util";

// ---- Into PDF -------------------------------------------------------------------

export type SourceKind = "docx" | "xlsx" | "pptx" | "html" | "text" | "csv" | "markdown" | "epub" | "other-office";

export function sourceKind(name: string, type = ""): SourceKind | null {
  const n = name.toLowerCase();
  if (n.endsWith(".docx") || type.includes("wordprocessingml")) return "docx";
  if (n.endsWith(".xlsx") || type.includes("spreadsheetml")) return "xlsx";
  if (n.endsWith(".pptx") || type.includes("presentationml")) return "pptx";
  if (/\.(html?|xhtml)$/.test(n) || type === "text/html") return "html";
  if (/\.(md|markdown)$/.test(n)) return "markdown";
  if (/\.(csv|tsv)$/.test(n) || type === "text/csv" || type === "text/tab-separated-values") return "csv";
  if (/\.(txt|log)$/.test(n) || type === "text/plain") return "text";
  if (n.endsWith(".epub")) return "epub";
  if (/\.(odt|ods|odp|hwpx|fb2|cbz|xps|oxps)$/.test(n)) return "other-office";
  return null;
}

const PAGE_CSS = `
  body { font-family: Helvetica, Arial, sans-serif; font-size: 11pt; line-height: 1.35; margin: 54pt; }
  h1 { font-size: 20pt; } h2 { font-size: 16pt; } h3 { font-size: 13pt; }
  table { border-collapse: collapse; margin: 6pt 0; }
  td, th { border: 0.5pt solid #888; padding: 2pt 5pt; vertical-align: top; }
  th { background: #eee; }
  img { max-width: 100%; }
  pre { font-family: Courier, monospace; font-size: 9.5pt; line-height: 1.3; white-space: pre-wrap; }
  code { font-family: Courier, monospace; font-size: 0.92em; }
  p.title, h1.title { font-size: 24pt; margin: 0 0 10pt; }
`;

/** Defaults for web pages that bring little or no styling of their own. */
const WEB_CSS = `
  body { font-family: Helvetica, Arial, sans-serif; font-size: 11pt; line-height: 1.4; margin: 48pt; }
  table { border-collapse: collapse; }
  table[border] td, table[border] th { border: 0.5pt solid #888; padding: 2pt 5pt; }
  img { max-width: 100%; }
`;

function htmlPage(body: string, extraCss = ""): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${PAGE_CSS}${extraCss}</style></head><body>${body}</body></html>`;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Minimal Markdown → HTML for headings, lists, emphasis, code and paragraphs. */
function markdownToHtml(md: string): string {
  const inline = (s: string) =>
    esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/\*([^*]+)\*/g, "<i>$1</i>")
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
  const out: string[] = [];
  let list: "ul" | "ol" | null = null;
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(" "))}</p>`);
    para = [];
  };
  const endList = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  const lines = md.split(/\r?\n/);
  const cells = (row: string) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // A table: a header row, a |---|---| row, then body rows.
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? "")) {
      flush();
      endList();
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      i--;
      out.push(`<table><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</table>`);
      continue;
    }
    if (/^```/.test(line)) {
      flush();
      endList();
      const code: string[] = [];
      while (++i < lines.length && !/^```/.test(lines[i])) code.push(lines[i]);
      out.push(`<pre>${esc(code.join("\n"))}</pre>`);
    } else if (/^#{1,6}\s/.test(line)) {
      flush();
      endList();
      const level = line.match(/^#+/)![0].length;
      out.push(`<h${level}>${inline(line.replace(/^#+\s*/, ""))}</h${level}>`);
    } else if (/^\s*[-*+]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
      flush();
      const kind = /^\s*\d/.test(line) ? "ol" : "ul";
      if (list !== kind) {
        endList();
        out.push(`<${kind}>`);
        list = kind;
      }
      out.push(`<li>${inline(line.replace(/^\s*([-*+]|\d+[.)])\s+/, ""))}</li>`);
    } else if (!line.trim()) {
      flush();
      endList();
    } else para.push(line.trim());
  }
  flush();
  endList();
  return out.join("\n");
}

/** Rows of cells → an HTML table, and how wide the page must be to show every column. */
function tableHtml(rows: { text: string; bold?: boolean; number?: boolean }[][], header: boolean): { html: string; width: number } {
  const cols = Math.max(0, ...rows.map((r) => r.length));
  // Rough widths at 9pt: about 5pt per character, plus padding; long cells wrap at 40 characters.
  const chars = Array.from({ length: cols }, (_, c) => Math.min(40, Math.max(3, ...rows.map((r) => (r[c]?.text ?? "").length))));
  const width = chars.reduce((w, n) => w + n * 5 + 12, 0);
  const html = `<table>${rows
    .map((r, i) => {
      const tag = header && i === 0 ? "th" : "td";
      const cellsHtml = Array.from({ length: cols }, (_, c) => {
        const cell = r[c] ?? { text: "" };
        const style = [cell.bold ? "font-weight:bold" : "", cell.number ? "text-align:right" : ""].filter(Boolean).join(";");
        return `<${tag}${style ? ` style="${style}"` : ""}>${esc(cell.text)}</${tag}>`;
      }).join("");
      return `<tr>${cellsHtml}</tr>`;
    })
    .join("")}</table>`;
  return { html, width };
}

/** A landscape page wide enough for the widest table (taller in proportion, so it prints scaled to fit). */
function sheetPage(tableWidth: number): { width: number; height: number } {
  const width = Math.max(792, Math.ceil(tableWidth + 72));
  return { width, height: Math.round((width * 612) / 792) };
}

function parseDelimited(text: string): string[][] {
  const delim = (text.split("\n", 1)[0].match(/\t/g)?.length ?? 0) > (text.split("\n", 1)[0].match(/,/g)?.length ?? 0) ? "\t" : text.split("\n", 1)[0].includes(";") && !text.split("\n", 1)[0].includes(",") ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && !cell) quoted = true;
    else if (ch === delim) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim()));
}

async function sheetsToHtml(data: ArrayBuffer): Promise<{ html: string; width: number; height: number }> {
  const ExcelJS = (await import("exceljs/dist/exceljs.min.js")).default as typeof import("exceljs");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data);
  const parts: string[] = [];
  let widest = 0;
  wb.eachSheet((ws) => {
    const rows: { text: string; bold?: boolean; number?: boolean }[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const cells = [];
      for (let c = 1; c <= ws.columnCount; c++) {
        const cell = row.getCell(c);
        cells.push({ text: cell.text ?? "", bold: !!cell.font?.bold, number: typeof cell.value === "number" });
      }
      rows.push(cells);
    });
    if (!rows.length) return;
    const t = tableHtml(rows, true);
    widest = Math.max(widest, t.width);
    parts.push(`<h2>${esc(ws.name)}</h2>${t.html}`);
  });
  const page = sheetPage(widest);
  return { html: htmlPage(parts.join("\n"), "body { margin: 36pt; font-size: 9pt; } td, th { font-size: 9pt; } h2 { font-size: 13pt; page-break-before: auto; }"), ...page };
}

/**
 * Turn a document of another kind into data the engine can lay out as PDF.
 * Returns the bytes, their MIME type and the page size.
 */
export async function prepareForPdf(file: File, kind: SourceKind): Promise<{ data: ArrayBuffer; mime: string; width: number; height: number }> {
  const enc = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
  switch (kind) {
    case "docx": {
      const mammoth = (await import("mammoth/mammoth.browser.min.js")).default as {
        convertToHtml(i: { arrayBuffer: ArrayBuffer }, o?: { styleMap?: string[] }): Promise<{ value: string }>;
      };
      const { value } = await mammoth.convertToHtml(
        { arrayBuffer: await file.arrayBuffer() },
        { styleMap: ["p[style-name='Title'] => h1.title:fresh", "p[style-name='Subtitle'] => h2:fresh", "p[style-name='Quote'] => blockquote:fresh", "r[style-name='Strong'] => b"] },
      );
      return { data: enc(htmlPage(value)), mime: "text/html", width: 612, height: 792 };
    }
    case "xlsx": {
      const sheet = await sheetsToHtml(await file.arrayBuffer());
      return { data: enc(sheet.html), mime: "text/html", width: sheet.width, height: sheet.height };
    }
    case "csv": {
      const rows = parseDelimited(await file.text()).map((r) => r.map((text) => ({ text, number: /^-?[\d,]*\.?\d+%?$/.test(text.trim()) })));
      const t = tableHtml(rows, true);
      const page = sheetPage(t.width);
      return { data: enc(htmlPage(t.html, "body { margin: 36pt; font-size: 9pt; } td, th { font-size: 9pt; }")), mime: "text/html", ...page };
    }
    case "html": {
      // Our defaults go first, so the page's own styles still win.
      const html = await file.text();
      const style = `<style>${WEB_CSS}</style>`;
      const withCss = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + style) : style + html;
      return { data: enc(withCss), mime: "text/html", width: 612, height: 792 };
    }
    case "markdown":
      return { data: enc(htmlPage(markdownToHtml(await file.text()))), mime: "text/html", width: 612, height: 792 };
    case "text":
      return { data: enc(htmlPage(`<pre>${esc(await file.text())}</pre>`)), mime: "text/html", width: 612, height: 792 };
    case "epub":
      return { data: await file.arrayBuffer(), mime: "application/epub+zip", width: 432, height: 648 };
    case "pptx":
      return { data: await file.arrayBuffer(), mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", width: 720, height: 540 };
    default:
      return { data: await file.arrayBuffer(), mime: file.type || "application/octet-stream", width: 612, height: 792 };
  }
}

// ---- Out of PDF -------------------------------------------------------------------

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const hex = (c: [number, number, number]) => c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("").toUpperCase();

function bodySize(pages: PageStructure[]): number {
  const counts = new Map<number, number>();
  for (const p of pages)
    for (const b of p.blocks)
      if (b.kind === "text") for (const l of b.lines) for (const r of l.runs) counts.set(r.size, (counts.get(r.size) ?? 0) + r.text.length);
  let best = 11;
  let max = 0;
  for (const [s, n] of counts) if (n > max) [best, max] = [s, n];
  return best;
}

/** Join a block's lines into paragraphs: a line ending a sentence or much shorter than the block ends a paragraph. */
function paragraphs(lines: StructLine[]): StructLine["runs"][] {
  const out: StructLine["runs"][] = [];
  let cur: StructLine["runs"] = [];
  const widest = Math.max(...lines.map((l) => l.width));
  lines.forEach((l, i) => {
    if (cur.length) cur.push({ ...l.runs[0], text: " " });
    cur.push(...l.runs.map((r) => ({ ...r, text: r.text.replace(/\s+$/, "") })));
    const next = lines[i + 1];
    const gap = next ? next.y - (l.y + l.height) : 0;
    if (!next || l.width < widest * 0.7 || gap > l.height * 0.6) {
      out.push(cur);
      cur = [];
    }
  });
  if (cur.length) out.push(cur);
  return out;
}

export async function toDocx(pages: PageStructure[]): Promise<Blob> {
  const body = bodySize(pages);
  const media: { name: string; data: Uint8Array }[] = [];
  const rels: string[] = [];
  const parts: string[] = [];
  pages.forEach((page, pi) => {
    for (const b of page.blocks) {
      if (b.kind === "image") {
        const id = `rIdImg${media.length + 1}`;
        const name = `image${media.length + 1}.png`;
        media.push({ name: `word/media/${name}`, data: new Uint8Array(b.png) });
        rels.push(`<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${name}"/>`);
        const maxW = 6.5 * 72;
        const k = Math.min(1, maxW / b.width);
        const cx = Math.round(b.width * k * 12700);
        const cy = Math.round(b.height * k * 12700);
        parts.push(
          `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${media.length}" name="Picture ${media.length}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${media.length}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
        );
        continue;
      }
      // Lines with several cells look like a table row.
      const tabular = b.lines.length > 1 && b.lines.filter((l) => l.cells.length > 1).length >= b.lines.length * 0.6;
      if (tabular) {
        const cols = Math.max(...b.lines.map((l) => l.cells.length));
        parts.push(
          `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map((s) => `<w:${s} w:val="single" w:sz="4" w:color="999999"/>`).join("")}</w:tblBorders></w:tblPr>` +
            b.lines
              .map(
                (l) =>
                  `<w:tr>${Array.from({ length: cols }, (_, c) => `<w:tc><w:p><w:r><w:t xml:space="preserve">${xml(l.cells[c]?.text ?? "")}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`,
              )
              .join("") +
            `</w:tbl><w:p/>`,
        );
        continue;
      }
      for (const runs of paragraphs(b.lines)) {
        const top = runs[0]?.size ?? body;
        const style = top >= body * 1.6 ? "Heading1" : top >= body * 1.25 && runs.every((r) => r.bold || r.size > body) ? "Heading2" : "";
        parts.push(
          `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}${runs
            .map((r) => {
              const rpr = `<w:rPr>${r.family === "serif" ? '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/>' : r.family === "mono" ? '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>' : ""}${r.bold ? "<w:b/>" : ""}${r.italic ? "<w:i/>" : ""}${hex(r.color) !== "000000" ? `<w:color w:val="${hex(r.color)}"/>` : ""}<w:sz w:val="${Math.round(r.size * 2)}"/></w:rPr>`;
              return `<w:r>${rpr}<w:t xml:space="preserve">${xml(r.text)}</w:t></w:r>`;
            })
            .join("")}</w:p>`,
        );
      }
    }
    if (pi < pages.length - 1) parts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
  });
  const first = pages[0] ?? { width: 612, height: 792 };
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${parts.join("")}<w:sectPr><w:pgSz w:w="${Math.round(first.width * 20)}" w:h="${Math.round(first.height * 20)}"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="${Math.round(body * 2)}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="200"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/></w:rPr></w:style><w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/></w:style></w:styles>`;
  const enc = (s: string) => new TextEncoder().encode(s);
  return zip([
    {
      name: "[Content_Types].xml",
      data: enc(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`,
      ),
    },
    {
      name: "_rels/.rels",
      data: enc(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
      ),
    },
    {
      name: "word/_rels/document.xml.rels",
      data: enc(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${rels.join("")}</Relationships>`,
      ),
    },
    { name: "word/document.xml", data: enc(doc) },
    { name: "word/styles.xml", data: enc(styles) },
    ...media,
  ]);
}

export async function toXlsx(pages: PageStructure[]): Promise<Blob> {
  const ExcelJS = (await import("exceljs/dist/exceljs.min.js")).default as typeof import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = "ScottPDF";
  pages.forEach((page, i) => {
    const ws = wb.addWorksheet(`Page ${i + 1}`);
    const lines = page.blocks.flatMap((b) => (b.kind === "text" ? b.lines : [])).sort((a, b) => a.y - b.y || a.x - b.x);
    // Columns: cluster the left edges of cells across the page.
    const xs = lines.flatMap((l) => l.cells.map((c) => c.x)).sort((a, b) => a - b);
    const cols: number[] = [];
    for (const x of xs) if (!cols.length || x - cols[cols.length - 1] > 12) cols.push(x);
    const colOf = (x: number) => {
      let best = 0;
      for (let k = 0; k < cols.length; k++) if (Math.abs(cols[k] - x) < Math.abs(cols[best] - x)) best = k;
      return best + 1;
    };
    // Rows: merge lines whose tops are within a few points.
    let lastY = -Infinity;
    let row = 0;
    for (const l of lines) {
      if (l.y - lastY > 3) row++;
      lastY = l.y;
      for (const c of l.cells) {
        const num = Number(c.text.replace(/[$,%\s]/g, ""));
        const cell = ws.getRow(row).getCell(colOf(c.x));
        const existing = cell.value ? String(cell.value) + " " : "";
        cell.value = !existing && c.text.match(/^[-$]?[\d,]+(\.\d+)?%?$/) && Number.isFinite(num) ? num : existing + c.text;
      }
    }
    ws.columns.forEach((col) => {
      let w = 8;
      col.eachCell?.({ includeEmpty: false }, (cell) => (w = Math.max(w, Math.min(60, String(cell.value ?? "").length + 2))));
      col.width = w;
    });
  });
  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

export async function toPptx(engine: Engine, pageCount: number, sizes: { width: number; height: number }[], onProgress: (i: number) => void): Promise<Blob> {
  const PptxGenJS = (await import("pptxgenjs")).default;
  const pptx = new PptxGenJS();
  const w = sizes[0].width / 72;
  const h = sizes[0].height / 72;
  pptx.defineLayout({ name: "PDF", width: w, height: h });
  pptx.layout = "PDF";
  for (let i = 0; i < pageCount; i++) {
    onProgress(i);
    const [png] = await engine.call("export-images", { pages: [i], dpi: 150, format: "png", quality: 90 });
    const b64 = btoa(Array.from(new Uint8Array(png), (c) => String.fromCharCode(c)).join(""));
    const slide = pptx.addSlide();
    const k = Math.min(w / (sizes[i].width / 72), h / (sizes[i].height / 72));
    const iw = (sizes[i].width / 72) * k;
    const ih = (sizes[i].height / 72) * k;
    slide.addImage({ data: `data:image/png;base64,${b64}`, x: (w - iw) / 2, y: (h - ih) / 2, w: iw, h: ih });
  }
  return (await pptx.write({ outputType: "blob" })) as Blob;
}

export function toMarkdown(pages: PageStructure[]): string {
  const body = bodySize(pages);
  const out: string[] = [];
  for (const page of pages) {
    for (const b of page.blocks) {
      if (b.kind !== "text") continue;
      const tabular = b.lines.length > 1 && b.lines.filter((l) => l.cells.length > 1).length >= b.lines.length * 0.6;
      if (tabular) {
        const cols = Math.max(...b.lines.map((l) => l.cells.length));
        b.lines.forEach((l, i) => {
          out.push(`| ${Array.from({ length: cols }, (_, c) => (l.cells[c]?.text ?? "").replace(/\|/g, "\\|")).join(" | ")} |`);
          if (i === 0) out.push(`|${" --- |".repeat(cols)}`);
        });
        out.push("");
        continue;
      }
      for (const runs of paragraphs(b.lines)) {
        const top = runs[0]?.size ?? body;
        const text = runs
          .map((r) => {
            const t = r.text.replace(/([*_`])/g, "\\$1");
            if (!t.trim()) return t;
            return r.bold && r.italic ? `***${t}***` : r.bold ? `**${t}**` : r.italic ? `*${t}*` : t;
          })
          .join("")
          .replace(/\*\*\s*\*\*/g, " ")
          .trim();
        if (!text) continue;
        const prefix = top >= body * 1.6 ? "# " : top >= body * 1.25 ? "## " : "";
        out.push(prefix + (prefix ? text.replace(/\*/g, "") : text), "");
      }
    }
    out.push("---", "");
  }
  return out.join("\n").replace(/\n---\n\n$/, "\n");
}
