// Certificate (digital ID) signatures: preparing a signature field with a
// placeholder, and reading existing signatures back for checking. The
// cryptography itself (CMS / PKCS #7) runs on the main thread, in
// src/digitalid.ts, so private keys never enter the engine.

import * as mupdf from "mupdf";
import type { SignatureInfo, SignPrepareArgs } from "./protocol";

/** Bytes reserved for the signature value (written as hex, so twice this in the file). */
export const SIG_CONTENTS_BYTES = 16384;
/** ByteRange placeholder; real offsets are written over it, padded with spaces. */
export const BYTE_RANGE_PLACEHOLDER = 999999999;

function walkFields(field: mupdf.PDFObject, inheritedFT: string, out: mupdf.PDFObject[]): void {
  const ftObj = field.get("FT");
  const ft = ftObj.isName() ? ftObj.asName() : inheritedFT;
  const kids = field.get("Kids");
  if (kids.isArray() && kids.length && kids.get(0).isDictionary() && kids.get(0).get("T").isString()) {
    for (let i = 0; i < kids.length; i++) walkFields(kids.get(i), ft, out);
    return;
  }
  if (ft === "Sig") out.push(field);
}

function signatureFields(doc: mupdf.PDFDocument): mupdf.PDFObject[] {
  const out: mupdf.PDFObject[] = [];
  const root = doc.getTrailer().get("Root");
  const af = root.isDictionary() ? root.get("AcroForm") : null;
  const fields = af?.isDictionary() ? af.get("Fields") : null;
  if (!fields) return out;
  if (fields.isArray()) for (let i = 0; i < fields.length; i++) walkFields(fields.get(i), "", out);
  return out;
}

function fullName(field: mupdf.PDFObject): string {
  const parts: string[] = [];
  for (let f = field, n = 0; f.isDictionary() && n < 32; f = f.get("Parent"), n++) {
    const t = f.get("T");
    if (t.isString()) parts.unshift(t.asString());
  }
  return parts.join(".");
}

/** True when the document already holds at least one completed signature. */
export function hasSignatures(doc: mupdf.PDFDocument): boolean {
  return signatureFields(doc).some((f) => f.get("V").isDictionary());
}

function str(o: mupdf.PDFObject): string | null {
  return o.isString() ? o.asString() : null;
}

/** Find the page a widget sits on (via /P, or by searching the pages' /Annots). */
function pageOf(doc: mupdf.PDFDocument, widget: mupdf.PDFObject): number {
  const id = widget.isIndirect() ? widget.asIndirect() : -1;
  const p = widget.get("P");
  const n = doc.countPages();
  for (let i = 0; i < n; i++) {
    const page = doc.findPage(i);
    if (p.isIndirect() && page.isIndirect() && page.asIndirect() === p.asIndirect()) return i;
    const annots = page.get("Annots");
    if (annots.isArray() && id >= 0) for (let k = 0; k < annots.length; k++) if (annots.get(k).asIndirect() === id) return i;
  }
  return -1;
}

export function listSignatures(doc: mupdf.PDFDocument, source: Uint8Array | null): SignatureInfo[] {
  const out: SignatureInfo[] = [];
  for (const field of signatureFields(doc)) {
    const v = field.get("V");
    if (!v.isDictionary()) continue;
    const br = v.get("ByteRange");
    const byteRange: number[] = [];
    if (br.isArray()) for (let i = 0; i < br.length; i++) byteRange.push(br.get(i).asNumber());
    const contents = v.get("Contents");
    // The widget may be the field itself or its first kid.
    const kids = field.get("Kids");
    const widget = kids.isArray() && kids.length ? kids.get(0) : field;
    let signedData: ArrayBuffer | null = null;
    let coversWholeFile = false;
    if (source && byteRange.length === 4) {
      const [a, b, c, d] = byteRange;
      if (a >= 0 && b >= 0 && c >= a + b && c + d <= source.length) {
        const buf = new Uint8Array(b + d);
        buf.set(source.subarray(a, a + b), 0);
        buf.set(source.subarray(c, c + d), b);
        signedData = buf.buffer;
        coversWholeFile = a === 0 && c + d === source.length;
      }
    }
    out.push({
      field: fullName(field),
      page: pageOf(doc, widget),
      filter: v.get("Filter").isName() ? v.get("Filter").asName() : "",
      subFilter: v.get("SubFilter").isName() ? v.get("SubFilter").asName() : "",
      name: str(v.get("Name")),
      reason: str(v.get("Reason")),
      location: str(v.get("Location")),
      contactInfo: str(v.get("ContactInfo")),
      date: str(v.get("M")),
      byteRange,
      contents: contents.isString() ? contents.asByteString().slice().buffer : null,
      signedData,
      coversWholeFile,
      fileLength: source?.length ?? 0,
    });
  }
  return out;
}

function pdfDate(d: Date): string {
  const p = (n: number) => String(Math.abs(n)).padStart(2, "0");
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  return `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${sign}${p(Math.floor(Math.abs(off) / 60))}'${p(Math.abs(off) % 60)}'`;
}

/** Escape text for a PDF string in a content stream (WinAnsi; other characters become "?"). */
function pdfText(s: string): string {
  let out = "";
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    if (ch === "(" || ch === ")" || ch === "\\") out += "\\" + ch;
    else if (code >= 32 && code < 127) out += ch;
    else if (code >= 160 && code < 256) out += "\\" + code.toString(8).padStart(3, "0");
    else out += "?";
  }
  return out;
}

function appearance(doc: mupdf.PDFDocument, width: number, height: number, lines: string[]): mupdf.PDFObject {
  const pad = 3;
  const size = Math.max(5, Math.min(10, (height - pad * 2) / (lines.length * 1.2), (width - pad * 2) / Math.max(1, ...lines.map((l) => l.length * 0.5))));
  let y = height - pad - size;
  let content = `q 1 1 1 rg 0 0 ${width.toFixed(2)} ${height.toFixed(2)} re f Q\n` + "q 0.2 0.35 0.7 RG 0.75 w 0.5 0.5 " + (width - 1).toFixed(2) + " " + (height - 1).toFixed(2) + " re S Q\nBT 0.1 0.1 0.1 rg\n";
  lines.forEach((line, i) => {
    content += `/Helv ${(i === 0 ? size * 1.05 : size).toFixed(2)} Tf 1 0 0 1 ${pad} ${y.toFixed(2)} Tm (${pdfText(line)}) Tj\n`;
    y -= size * 1.2;
  });
  content += "ET\n";
  const font = doc.newDictionary();
  font.put("Type", doc.newName("Font"));
  font.put("Subtype", doc.newName("Type1"));
  font.put("BaseFont", doc.newName("Helvetica"));
  font.put("Encoding", doc.newName("WinAnsiEncoding"));
  const fonts = doc.newDictionary();
  fonts.put("Helv", doc.addObject(font));
  const res = doc.newDictionary();
  res.put("Font", fonts);
  const dict = doc.newDictionary();
  dict.put("Type", doc.newName("XObject"));
  dict.put("Subtype", doc.newName("Form"));
  const bbox = doc.newArray();
  [0, 0, width, height].forEach((n) => bbox.push(doc.newReal(n)));
  dict.put("BBox", bbox);
  dict.put("Resources", res);
  return doc.addStream(content, dict);
}

/**
 * Put a signature dictionary with placeholders into a signature field, ready
 * for the caller to save, fill in the byte range and the signature value.
 */
export function prepareSignature(doc: mupdf.PDFDocument, args: SignPrepareArgs): void {
  const page = doc.loadPage(args.page);
  const widget = page.getWidgets().find((w) => {
    const o = w.getObject();
    return o.isIndirect() && o.asIndirect() === args.widgetId;
  });
  if (!widget) throw new Error("Couldn't find that signature field.");
  const wobj = widget.getObject();
  let field = wobj;
  while (!field.get("T").isString() && field.get("Parent").isDictionary()) field = field.get("Parent");
  if (field.get("V").isDictionary()) throw new Error("This field is already signed. Add another signature field to sign again.");

  const v = doc.newDictionary();
  v.put("Type", doc.newName("Sig"));
  v.put("Filter", doc.newName("Adobe.PPKLite"));
  v.put("SubFilter", doc.newName("adbe.pkcs7.detached"));
  const br = doc.newArray();
  [0, BYTE_RANGE_PLACEHOLDER, BYTE_RANGE_PLACEHOLDER, BYTE_RANGE_PLACEHOLDER].forEach((n) => br.push(doc.newInteger(n)));
  v.put("ByteRange", br);
  v.put("Contents", doc.newByteString(new Uint8Array(SIG_CONTENTS_BYTES)));
  v.put("M", doc.newString(pdfDate(new Date(args.date))));
  if (args.name) v.put("Name", doc.newString(args.name));
  if (args.reason) v.put("Reason", doc.newString(args.reason));
  if (args.location) v.put("Location", doc.newString(args.location));
  if (args.contactInfo) v.put("ContactInfo", doc.newString(args.contactInfo));
  field.put("V", doc.addObject(v));

  // A visible appearance, unless the field is too small to hold one.
  const [x0, y0, x1, y1] = widget.getRect();
  const width = x1 - x0;
  const height = y1 - y0;
  if (width > 4 && height > 4) {
    const ap = doc.newDictionary();
    ap.put("N", appearance(doc, width, height, args.lines));
    wobj.put("AP", ap);
  }
  wobj.put("F", doc.newInteger(4 | 128)); // print, locked
  const af = doc.getTrailer().get("Root").get("AcroForm");
  if (af.isDictionary()) {
    af.put("SigFlags", doc.newInteger(3));
    af.delete("NeedAppearances");
  }
}
