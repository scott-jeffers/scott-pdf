// Small helpers: page ranges, downloads, zip files, file types, sizes.

import type { FileKind } from "./engine/protocol";

/**
 * Parse a page range like "1-3, 5, 8-" into zero-based page indices.
 * Pages are 1-based for people. An empty string means every page.
 */
export function parseRanges(text: string, pageCount: number): number[] {
  const t = text.trim();
  if (!t || /^all$/i.test(t)) return [...Array(pageCount).keys()];
  const out: number[] = [];
  for (const part of t.split(/[,;]+/)) {
    const p = part.trim();
    if (!p) continue;
    const m = /^(\d*)\s*[-–]\s*(\d*)$/.exec(p);
    let a: number;
    let b: number;
    if (m) {
      a = m[1] ? parseInt(m[1], 10) : 1;
      b = m[2] ? parseInt(m[2], 10) : pageCount;
    } else if (/^\d+$/.test(p)) {
      a = b = parseInt(p, 10);
    } else if (/^last$/i.test(p)) {
      a = b = pageCount;
    } else {
      throw new Error(`“${p}” isn't a page or range. Use something like 1-3, 5, 8-.`);
    }
    if (a < 1 || b < 1 || a > pageCount || b > pageCount) throw new Error(`Pages go from 1 to ${pageCount}.`);
    const step = a <= b ? 1 : -1;
    for (let i = a; i !== b + step; i += step) out.push(i - 1);
  }
  if (!out.length) throw new Error("No pages chosen.");
  return out;
}

/** Turn page indices back into a compact range string, e.g. "1-3, 5". */
export function formatRanges(pages: number[]): string {
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(i === j ? `${sorted[i] + 1}` : `${sorted[i] + 1}-${sorted[j] + 1}`);
    i = j + 1;
  }
  return parts.join(", ");
}

export function download(data: BlobPart, name: string, type = "application/pdf"): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function baseName(name: string): string {
  return name.replace(/\.[^.]+$/, "") || "document";
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 2 : 1)} MB`;
}

const IMAGE_TYPES = /^image\/(png|jpe?g|gif|bmp|tiff|webp|avif|svg\+xml|hei[cf]|x-portable|jxr|vnd\.ms-photo)/;
const IMAGE_EXT = /\.(png|jpe?g|gif|bmp|tiff?|webp|avif|svg|hei[cf]|jxr|pnm|pbm|pgm|ppm|pam)$/i;

export function fileKind(file: File): FileKind | null {
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) return "pdf";
  if (IMAGE_TYPES.test(file.type) || IMAGE_EXT.test(file.name)) return "image";
  return null;
}

/** Sniff the first bytes when the name and type don't say. */
export function sniffKind(bytes: Uint8Array): FileKind | null {
  const s = String.fromCharCode(...bytes.subarray(0, 1024));
  if (s.includes("%PDF-")) return "pdf";
  if (bytes[0] === 0x89 && s.startsWith("\x89PNG")) return "image";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image";
  if (s.startsWith("GIF8") || s.startsWith("BM") || s.startsWith("II*") || s.startsWith("MM\0*")) return "image";
  if (s.startsWith("RIFF") && s.slice(8, 12) === "WEBP") return "image";
  if (/^....ftyp(avif|heic|heix|mif1|msf1)/.test(s)) return "image";
  if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(s)) return "image";
  return null;
}

/** Formats the PDF engine reads itself (PNG, JPEG, GIF, BMP, TIFF, JPEG XR, JPEG 2000, PNM). */
function engineReads(b: Uint8Array): boolean {
  const s = String.fromCharCode(...b.subarray(0, 12));
  return (
    s.startsWith("\x89PNG") ||
    (b[0] === 0xff && b[1] === 0xd8) ||
    s.startsWith("GIF8") ||
    s.startsWith("BM") ||
    s.startsWith("II*\0") ||
    s.startsWith("MM\0*") ||
    s.startsWith("II\xbc") ||
    s.startsWith("\0\0\0\x0cjP") ||
    /^P[1-7]\s/.test(s)
  );
}

/**
 * Image bytes the PDF engine can use. Formats it doesn't read (WebP, AVIF, SVG,
 * HEIC where the browser supports it…) are drawn by the browser and handed over as
 * PNG (with transparency) or JPEG (photos).
 */
export async function engineImage(file: Blob, name = ""): Promise<ArrayBuffer> {
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  if (engineReads(head)) return file.arrayBuffer();
  const svg = /svg/.test(file.type) || /\.svg$/i.test(name) || sniffKind(new Uint8Array(await file.slice(0, 1024).arrayBuffer())) === "image" && /<svg/i.test(await file.slice(0, 1024).text());
  const url = URL.createObjectURL(svg && !file.type ? new Blob([file], { type: "image/svg+xml" }) : file);
  try {
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
    } catch {
      const heic = /hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(name);
      throw new Error(
        heic
          ? "This browser can't read HEIC photos. Open it in Safari, or save it as JPEG first (on iPhone: Settings → Camera → Formats → Most Compatible)."
          : "This browser can't read that image.",
      );
    }
    let w = img.naturalWidth || 800;
    let h = img.naturalHeight || 600;
    // Vector images are drawn large enough to stay sharp.
    if (svg) {
      const k = Math.min(4, 3000 / Math.max(w, h));
      w = Math.round(w * k);
      h = Math.round(h * k);
    }
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0, w, h);
    const type = svg || /png|webp|avif|gif/.test(file.type) ? "image/png" : "image/jpeg";
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, type, 0.92));
    if (!blob) throw new Error("This browser can't read that image.");
    return blob.arrayBuffer();
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---- Zip (store only; PDFs and images are already compressed) -------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function zip(files: { name: string; data: Uint8Array }[]): Blob {
  const enc = new TextEncoder();
  const chunks: BlobPart[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, f.data.length, true);
    local.setUint32(22, f.data.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(local.buffer, name as BlobPart, f.data as BlobPart);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(12, time, true);
    cd.setUint16(14, date, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, f.data.length, true);
    cd.setUint32(24, f.data.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    const entry = new Uint8Array(46 + name.length);
    entry.set(new Uint8Array(cd.buffer), 0);
    entry.set(name, 46);
    central.push(entry);
    offset += 30 + name.length + f.data.length;
  }
  const cdSize = central.reduce((a, c) => a + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...chunks, ...(central as BlobPart[]), end.buffer], { type: "application/zip" });
}

/** Download one file as is, or several as a zip. */
export function downloadFiles(files: { name: string; data: Uint8Array; type: string }[], zipName: string): void {
  if (files.length === 1) download(files[0].data as BlobPart, files[0].name, files[0].type);
  else download(zip(files), zipName, "application/zip");
}

/** Rewords a mouse hint for fingers: taps instead of clicks, no keyboard-only steps. */
export function touchHint(text: string): string {
  return text
    .split(" · ")
    .filter((part) => !/\b(Esc|Shift|Del|Ctrl|arrow keys)\b/.test(part))
    .map((part) =>
      part
        .replace(/double-click or Enter/g, "double-tap")
        .replace(/double-click/g, "double-tap")
        .replace(/\bClick/g, "Tap")
        .replace(/\bclick/g, "tap")
        .replace(/ \(or drag\)/g, ""),
    )
    .join(" · ");
}
