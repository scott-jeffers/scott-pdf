// Converting other formats into PDF, and PDFs out to Word, Excel,
// PowerPoint, HTML, Markdown and text. Everything runs on this device.

import type { Engine } from "./engine/client";
import type { PageDecorations, PageStructure, StampSpec, StructLine } from "./engine/protocol";
import { engineImage, zip } from "./util";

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

// ---- Word: page size, margins, headers and footers ------------------------------------

const NS_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

interface HFLine {
  segs: { text: string; position: "left" | "center" | "right" }[];
  size: number;
  bold: boolean;
  serif: boolean;
  color: [number, number, number];
}
interface HFPart {
  lines: HFLine[];
  images: { data: ArrayBuffer; width: number; height: number; position: "left" | "center" | "right"; line: number }[];
}

const twips = (el: Element | null | undefined, attr: string, d: number) => {
  const v = el?.getAttributeNS(NS_W, attr) ?? el?.getAttribute(`w:${attr}`);
  return v ? Number(v) / 20 : d;
};
const wAttr = (el: Element | null | undefined, attr: string) => el?.getAttributeNS(NS_W, attr) ?? el?.getAttribute(`w:${attr}`) ?? null;
const wKid = (el: Element | null | undefined, name: string) => (el ? Array.from(el.children).find((c) => c.localName === name) ?? null : null);

async function readHeaderPart(zip: import("jszip"), path: string): Promise<HFPart> {
  const file = zip.file(path);
  if (!file) return { lines: [], images: [] };
  const doc = new DOMParser().parseFromString(await file.async("string"), "application/xml");
  const relsFile = zip.file(path.replace(/([^/]+)$/, "_rels/$1.rels"));
  const rels = new Map<string, string>();
  if (relsFile) {
    const r = new DOMParser().parseFromString(await relsFile.async("string"), "application/xml");
    for (const el of Array.from(r.documentElement.children)) rels.set(el.getAttribute("Id") ?? "", "word/" + (el.getAttribute("Target") ?? "").replace(/^\.\//, "").replace(/^\/word\//, ""));
  }
  const out: HFPart = { lines: [], images: [] };
  const field = (instr: string) => (/\bNUMPAGES\b|\bSECTIONPAGES\b/i.test(instr) ? "{total}" : /\bPAGE\b/i.test(instr) ? "{n}" : /\b(DATE|TIME|PRINTDATE|SAVEDATE)\b/i.test(instr) ? "{date}" : "");

  /** Text of a block (paragraph or cell), split at tabs into pieces. */
  const readBlock = async (block: Element, lineIndex: number): Promise<{ pieces: string[]; size: number; bold: boolean; serif: boolean; color: [number, number, number] }> => {
    const pieces: string[] = [""];
    let size = 0;
    let bold = false;
    let serif = false;
    let color: [number, number, number] = [0, 0, 0];
    let inField = 0;
    let showingResult = false;
    let instr = "";
    const walk = async (el: Element): Promise<void> => {
      for (const c of Array.from(el.children)) {
        const n = c.localName;
        if (n === "rPr" && el.localName === "r") {
          const sz = wAttr(wKid(c, "sz"), "val");
          if (sz && !size) size = Number(sz) / 2;
          if (wKid(c, "b") && wAttr(wKid(c, "b"), "val") !== "0") bold = true;
          const font = wAttr(wKid(c, "rFonts"), "ascii") ?? "";
          if (/times|georgia|cambria|garamond|serif/i.test(font)) serif = true;
          const col = wAttr(wKid(c, "color"), "val");
          if (col && /^[0-9a-f]{6}$/i.test(col)) color = [parseInt(col.slice(0, 2), 16) / 255, parseInt(col.slice(2, 4), 16) / 255, parseInt(col.slice(4, 6), 16) / 255];
        } else if (n === "fldChar") {
          const t = wAttr(c, "fldCharType");
          if (t === "begin") {
            inField++;
            instr = "";
            showingResult = false;
          } else if (t === "separate") {
            pieces[pieces.length - 1] += field(instr);
            showingResult = true;
          } else if (t === "end") {
            if (!showingResult) pieces[pieces.length - 1] += field(instr);
            inField = Math.max(0, inField - 1);
            showingResult = false;
          }
        } else if (n === "instrText") instr += c.textContent ?? "";
        else if (n === "fldSimple") {
          pieces[pieces.length - 1] += field(wAttr(c, "instr") ?? "") || c.textContent || "";
        } else if (n === "t") {
          if (!(inField && showingResult)) pieces[pieces.length - 1] += c.textContent ?? "";
        } else if (n === "tab" || n === "ptab") {
          if (el.localName === "r") pieces.push("");
        } else if (n === "drawing" || n === "pict") {
          const blip = Array.from(c.getElementsByTagName("*")).find((e) => e.localName === "blip" || e.localName === "imagedata");
          const id = blip?.getAttributeNS(NS_REL, "embed") ?? blip?.getAttributeNS(NS_REL, "id") ?? null;
          const ext = Array.from(c.getElementsByTagName("*")).find((e) => e.localName === "extent");
          const target = id ? rels.get(id) : null;
          const img = target ? zip.file(target) : null;
          if (img && ext && !/\.(emf|wmf)$/i.test(target!)) {
            try {
              const data = await engineImage(new Blob([await img.async("arraybuffer")]), target!);
              const width = Number(ext.getAttribute("cx") ?? 0) / 12700;
              const height = Number(ext.getAttribute("cy") ?? 0) / 12700;
              if (width > 1 && height > 1) out.images.push({ data, width, height, position: pieces.length > 1 ? (pieces.length === 2 ? "center" : "right") : "left", line: lineIndex });
            } catch {
              /* a picture the browser can't read: left out */
            }
          }
        } else if (n !== "pPr") await walk(c);
      }
    };
    await walk(block);
    return { pieces, size, bold, serif, color };
  };

  const root = doc.documentElement;
  for (const block of Array.from(root.children)) {
    if (block.localName === "p") {
      const lineIndex = out.lines.length;
      const b = await readBlock(block, lineIndex);
      const jc = wAttr(wKid(wKid(block, "pPr"), "jc"), "val") ?? "left";
      const texts = b.pieces.map((t) => t.replace(/\s+/g, " ").trim());
      let segs: HFLine["segs"];
      if (texts.length >= 3) segs = [{ text: texts[0], position: "left" }, { text: texts[1], position: "center" }, { text: texts.slice(2).join(" "), position: "right" }];
      // Word's header and footer have a centre tab, then a right tab.
      else if (texts.length === 2) segs = [{ text: texts[0], position: "left" }, { text: texts[1], position: "center" }];
      else segs = [{ text: texts[0] ?? "", position: jc === "center" ? "center" : jc === "right" || jc === "end" ? "right" : "left" }];
      segs = segs.filter((s) => s.text);
      if (segs.length) out.lines.push({ segs, size: b.size || 10, bold: b.bold, serif: b.serif, color: b.color });
    } else if (block.localName === "tbl") {
      // A table in a header: each row is a line; its cells sit left, centre and right.
      for (const tr of Array.from(block.children).filter((e) => e.localName === "tr")) {
        const cells = Array.from(tr.children).filter((e) => e.localName === "tc");
        const lineIndex = out.lines.length;
        const read = await Promise.all(cells.map((tc) => readBlock(tc, lineIndex)));
        const texts = read.map((r) => r.pieces.join(" ").replace(/\s+/g, " ").trim());
        const pos: HFLine["segs"][number]["position"][] = texts.length === 1 ? ["left"] : texts.length === 2 ? ["left", "right"] : ["left", "center", "right"];
        const segs = texts.map((text, i) => ({ text, position: pos[Math.min(i, pos.length - 1)] })).filter((s) => s.text);
        const first = read.find((r) => r.size) ?? read[0];
        if (segs.length) out.lines.push({ segs, size: first?.size || 10, bold: !!first?.bold, serif: !!first?.serif, color: first?.color ?? [0, 0, 0] });
      }
    }
  }
  return out;
}

function hfDecorations(part: HFPart, where: "top" | "bottom", edge: number, marginX: number, pageW: number): { stamps: StampSpec[]; images: PageDecorations["images"] } {
  const stamps: StampSpec[] = [];
  const images: PageDecorations["images"] = [];
  // Line offsets from the edge: headers stack down, footers stack up.
  const heights = part.lines.map((l) => l.size * 1.25);
  let offset = 0;
  const order = where === "top" ? part.lines.map((_, i) => i) : part.lines.map((_, i) => part.lines.length - 1 - i);
  for (const i of order) {
    const line = part.lines[i];
    for (const seg of line.segs) {
      stamps.push({
        text: seg.text,
        position: `${where}-${seg.position}` as StampSpec["position"],
        size: line.size,
        font: line.serif ? "Times-Roman" : line.bold ? "Helvetica-Bold" : "Helvetica",
        color: line.color,
        opacity: 1,
        rotation: 0,
        margin: edge + offset,
        marginX,
        startNumber: 1,
        batesPrefix: "",
        batesDigits: 6,
      });
    }
    offset += heights[i];
  }
  for (const img of part.images) {
    // Pictures sit beside the header text, as large as Word drew them.
    const x = img.position === "left" ? marginX : img.position === "right" ? pageW - marginX - img.width : (pageW - img.width) / 2;
    images.push({ data: img.data, x, y: edge, width: img.width, height: img.height, fromBottom: where === "bottom" });
  }
  return { stamps, images };
}

/** Page size, margins and the header and footer of a Word file's last section. */
async function docxLayout(data: ArrayBuffer): Promise<{ width: number; height: number; margins: [number, number, number, number]; decorations?: PageDecorations }> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(data);
  const xml = await zip.file("word/document.xml")?.async("string");
  const fallback = { width: 612, height: 792, margins: [72, 72, 72, 72] as [number, number, number, number] };
  if (!xml) return fallback;
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const sects = doc.getElementsByTagNameNS(NS_W, "sectPr");
  const sect = sects[sects.length - 1];
  if (!sect) return fallback;
  const pgSz = wKid(sect, "pgSz");
  const pgMar = wKid(sect, "pgMar");
  const width = twips(pgSz, "w", 612);
  const height = twips(pgSz, "h", 792);
  const margins: [number, number, number, number] = [twips(pgMar, "top", 72), twips(pgMar, "right", 72), twips(pgMar, "bottom", 72), twips(pgMar, "left", 72)];
  const headerDist = twips(pgMar, "header", 36);
  const footerDist = twips(pgMar, "footer", 36);
  const relsXml = await zip.file("word/_rels/document.xml.rels")?.async("string");
  const rels = new Map<string, string>();
  if (relsXml) for (const el of Array.from(new DOMParser().parseFromString(relsXml, "application/xml").documentElement.children)) rels.set(el.getAttribute("Id") ?? "", "word/" + (el.getAttribute("Target") ?? "").replace(/^\/word\//, ""));
  const refs = (name: string) => {
    const m = new Map<string, string>();
    for (const r of Array.from(sect.children).filter((c) => c.localName === name)) {
      const id = r.getAttributeNS(NS_REL, "id");
      const target = id ? rels.get(id) : null;
      if (target) m.set(wAttr(r, "type") ?? "default", target);
    }
    return m;
  };
  const headers = refs("headerReference");
  const footers = refs("footerReference");
  if (!headers.size && !footers.size) return { width, height, margins };
  const titlePg = !!wKid(sect, "titlePg") && wAttr(wKid(sect, "titlePg"), "val") !== "0";
  const build = async (kind: "default" | "first") => {
    const h = headers.get(kind);
    const f = footers.get(kind);
    const hp = h ? await readHeaderPart(zip, h) : { lines: [], images: [] };
    const fp = f ? await readHeaderPart(zip, f) : { lines: [], images: [] };
    const top = hfDecorations(hp, "top", headerDist, margins[3], width);
    const bottom = hfDecorations(fp, "bottom", footerDist, margins[3], width);
    return { stamps: [...top.stamps, ...bottom.stamps], images: [...top.images, ...bottom.images] };
  };
  const main = await build("default");
  const decorations: PageDecorations = { ...main, ...(titlePg ? { first: await build("first") } : {}) };
  return { width, height, margins, decorations };
}

/**
 * Turn a document of another kind into data the engine can lay out as PDF.
 * Returns the bytes, their MIME type and the page size.
 */
export async function prepareForPdf(file: File, kind: SourceKind): Promise<{ data: ArrayBuffer; mime: string; width: number; height: number; decorations?: PageDecorations }> {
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
      // The document's own page size, margins, header and footer.
      const layout = await docxLayout(await file.arrayBuffer()).catch(() => null);
      const [mt, mr, mb, ml] = layout?.margins ?? [72, 72, 72, 72];
      const css = `@page { margin: ${mt}pt ${mr}pt ${mb}pt ${ml}pt; } body { margin: 0; }`;
      return { data: enc(htmlPage(value, css)), mime: "text/html", width: layout?.width ?? 612, height: layout?.height ?? 792, decorations: layout?.decorations };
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
