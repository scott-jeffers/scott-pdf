// Form fields, redaction and sanitizing.

import * as mupdf from "mupdf";
import type { FieldKind, FieldSpec, RedactSearch, SanitizeOptions, WidgetData } from "./protocol";

// ---- Form fields --------------------------------------------------------------

function kindOf(w: mupdf.PDFWidget): FieldKind {
  if (w.isText()) return "text";
  if (w.isCheckbox()) return "checkbox";
  if (w.isRadioButton()) return "radio";
  if (w.isComboBox()) return "combo";
  if (w.isListBox()) return "list";
  if (w.getFieldType() === "signature") return "signature";
  return "button";
}

function wid(w: mupdf.PDFAnnotation): number {
  const o = w.getObject();
  return o.isIndirect() ? o.asIndirect() : -1;
}

export function readWidgets(doc: mupdf.PDFDocument, index: number): WidgetData[] {
  const page = doc.loadPage(index);
  const [ox, oy] = page.getBounds();
  const out: WidgetData[] = [];
  for (const w of page.getWidgets()) {
    const [x0, y0, x1, y1] = w.getBounds();
    const kind = kindOf(w);
    const obj = w.getObject();
    // The "on" state name of a checkbox or radio button.
    let onState = "Yes";
    const ap = obj.get("AP").get("N");
    if (ap.isDictionary()) ap.forEach((_, k) => k !== "Off" && (onState = String(k)));
    out.push({
      id: wid(w),
      page: index,
      kind,
      name: w.getName(),
      label: safe(() => w.getLabel(), ""),
      rect: { x: x0 - ox, y: y0 - oy, width: x1 - x0, height: y1 - y0 },
      value: safe(() => w.getValue(), ""),
      options: kind === "combo" || kind === "list" ? safe(() => w.getOptions(), []) : [],
      readOnly: safe(() => w.isReadOnly(), false),
      multiline: kind === "text" && safe(() => w.isMultiline(), false),
      password: kind === "text" && safe(() => w.isPassword(), false),
      maxLen: kind === "text" ? safe(() => w.getMaxLen(), 0) : 0,
      onState,
      fontSize: fontSizeOf(obj),
      dateFormat: kind === "text" ? dateFormatOf(obj) : undefined,
      signed: kind === "signature" ? isSigned(obj) : undefined,
    });
  }
  page.destroy();
  return out;
}

function isSigned(obj: mupdf.PDFObject): boolean {
  let f = obj;
  for (let n = 0; n < 32 && f.isDictionary(); n++, f = f.get("Parent")) if (f.get("V").isDictionary()) return true;
  return false;
}

function dateFormatOf(obj: mupdf.PDFObject): string | undefined {
  const aa = obj.get("AA");
  if (!aa.isDictionary()) return undefined;
  const fa = aa.get("F");
  if (!fa.isDictionary()) return undefined;
  const f = fa.get("JS");
  const js = f.isString() ? f.asString() : f.isStream() ? f.readStream().asString() : "";
  const m = /AFDate_Format(?:Ex)?\(\s*"([^"]+)"/.exec(js);
  return m ? m[1] : undefined;
}

function fontSizeOf(obj: mupdf.PDFObject): number {
  const da = obj.getInheritable("DA");
  const m = da.isString() ? /([\d.]+)\s+Tf/.exec(da.asString()) : null;
  return m ? Number(m[1]) : 0;
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

function findWidget(page: mupdf.PDFPage, id: number): mupdf.PDFWidget {
  const w = page.getWidgets().find((x) => wid(x) === id);
  if (!w) throw new Error("That form field no longer exists.");
  return w;
}

/** Set a field's value. For checkboxes and radios, value "on"/"off". */
export function setField(doc: mupdf.PDFDocument, index: number, id: number, value: string): void {
  const page = doc.loadPage(index);
  const w = findWidget(page, id);
  const kind = kindOf(w);
  if (kind === "checkbox" || kind === "radio") {
    const isOn = w.getValue() !== "Off" && w.getValue() !== "";
    if ((value === "on") !== isOn) w.toggle();
  } else if (kind === "combo" || kind === "list") {
    w.setChoiceValue(value);
  } else if (kind === "text") {
    w.setTextValue(value);
  }
  w.update();
  page.update();
  page.destroy();
}

function ensureAcroForm(doc: mupdf.PDFDocument): mupdf.PDFObject {
  const root = doc.getTrailer().get("Root");
  let af = root.get("AcroForm");
  if (af.isNull()) {
    root.put("AcroForm", doc.newDictionary());
    af = root.get("AcroForm");
  }
  if (af.get("Fields").isNull()) af.put("Fields", doc.newArray());
  if (af.get("DA").isNull()) af.put("DA", doc.newString("/Helv 0 Tf 0 g"));
  let dr = af.get("DR");
  if (dr.isNull()) {
    af.put("DR", doc.newDictionary());
    dr = af.get("DR");
  }
  let fonts = dr.get("Font");
  if (fonts.isNull()) {
    dr.put("Font", doc.newDictionary());
    fonts = dr.get("Font");
  }
  if (fonts.get("Helv").isNull()) fonts.put("Helv", doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin"));
  if (fonts.get("ZaDb").isNull()) fonts.put("ZaDb", doc.addSimpleFont(new mupdf.Font("ZapfDingbats")));
  return af;
}

function uniqueName(doc: mupdf.PDFDocument, base: string): string {
  const names = new Set<string>();
  const n = doc.countPages();
  for (let i = 0; i < n; i++) {
    const page = doc.loadPage(i);
    for (const w of page.getWidgets()) names.add(w.getName());
    page.destroy();
  }
  if (!names.has(base)) return base;
  for (let k = 2; ; k++) if (!names.has(`${base} ${k}`)) return `${base} ${k}`;
}

type NewField = FieldSpec;

export function addField(doc: mupdf.PDFDocument, index: number, f: NewField): number {
  const af = ensureAcroForm(doc);
  const pageObj = doc.findPage(index);
  const w = doc.addObject(doc.newDictionary());
  w.put("Type", doc.newName("Annot"));
  w.put("Subtype", doc.newName("Widget"));
  w.put("P", pageObj);
  w.put("F", 4); // print
  const placeholder = doc.newArray();
  for (const v of [0, 0, 10, 10]) placeholder.push(v);
  w.put("Rect", placeholder);
  const base = { text: "Text", checkbox: "Check Box", radio: "Radio", combo: "Dropdown", list: "List", signature: "Signature", button: "Button", date: "Date" }[f.kind];
  w.put("T", doc.newString(f.name?.trim() || uniqueName(doc, base)));
  w.put("DA", doc.newString(`/Helv ${f.fontSize ?? 0} Tf 0 g`));
  const mk = doc.newDictionary();
  const border = doc.newArray();
  for (const v of [0.6, 0.6, 0.6]) border.push(v);
  mk.put("BC", border);
  let flags = f.required ? 2 : 0;
  switch (f.kind) {
    case "text":
      w.put("FT", doc.newName("Tx"));
      if (f.multiline) flags |= 4096;
      break;
    case "date": {
      // A text field with the standard date format and check actions other PDF apps use.
      w.put("FT", doc.newName("Tx"));
      const aa = doc.newDictionary();
      const js = (code: string) => {
        const d = doc.newDictionary();
        d.put("S", doc.newName("JavaScript"));
        d.put("JS", doc.newString(code));
        return d;
      };
      aa.put("F", js('AFDate_FormatEx("mm/dd/yyyy");'));
      aa.put("K", js('AFDate_KeystrokeEx("mm/dd/yyyy");'));
      w.put("AA", aa);
      break;
    }
    case "checkbox": {
      w.put("FT", doc.newName("Btn"));
      mk.put("CA", doc.newString("4")); // ZapfDingbats check mark
      w.put("DA", doc.newString("/ZaDb 0 Tf 0 g"));
      w.put("V", doc.newName("Off"));
      w.put("AS", doc.newName("Off"));
      break;
    }
    case "radio":
      w.put("FT", doc.newName("Btn"));
      flags |= 1 << 15;
      mk.put("CA", doc.newString("l"));
      w.put("DA", doc.newString("/ZaDb 0 Tf 0 g"));
      w.put("V", doc.newName("Off"));
      w.put("AS", doc.newName("Off"));
      break;
    case "combo":
    case "list": {
      w.put("FT", doc.newName("Ch"));
      if (f.kind === "combo") flags |= 1 << 17;
      const opt = doc.newArray();
      for (const o of f.options ?? []) opt.push(doc.newString(o));
      w.put("Opt", opt);
      break;
    }
    case "signature":
      w.put("FT", doc.newName("Sig"));
      break;
    default:
      w.put("FT", doc.newName("Btn"));
      flags |= 1 << 16;
  }
  w.put("MK", mk);
  if (flags) w.put("Ff", flags);
  let annots = pageObj.get("Annots");
  if (annots.isNull()) {
    pageObj.put("Annots", doc.newArray());
    annots = pageObj.get("Annots");
  }
  annots.push(w);
  af.get("Fields").push(w);
  if (f.kind === "signature") af.put("SigFlags", 1);

  // Now position it in page coordinates and build its appearance.
  const page = doc.loadPage(index);
  const [ox, oy] = page.getBounds();
  const id = w.asIndirect();
  const widget = page.getWidgets().find((x) => wid(x) === id);
  if (widget) {
    widget.setRect([f.rect.x + ox, f.rect.y + oy, f.rect.x + ox + f.rect.width, f.rect.y + oy + f.rect.height]);
    if (f.kind === "checkbox" || f.kind === "radio") {
      // Make sure there is an "on" appearance to toggle to.
      widget.toggle();
      widget.update();
      widget.toggle();
    }
    widget.update();
  }
  page.update();
  page.destroy();
  return id;
}

export function updateField(doc: mupdf.PDFDocument, index: number, id: number, f: Partial<NewField>): void {
  const page = doc.loadPage(index);
  const w = findWidget(page, id);
  const o = w.getObject();
  if (f.name) o.put("T", doc.newString(f.name));
  if (f.options) {
    const opt = doc.newArray();
    for (const x of f.options) opt.push(doc.newString(x));
    o.put("Opt", opt);
  }
  if (f.multiline !== undefined || f.required !== undefined) {
    let flags = o.get("Ff").isNumber() ? o.get("Ff").asNumber() : 0;
    if (f.multiline !== undefined) flags = f.multiline ? flags | 4096 : flags & ~4096;
    if (f.required !== undefined) flags = f.required ? flags | 2 : flags & ~2;
    o.put("Ff", flags);
  }
  if (f.fontSize !== undefined) o.put("DA", doc.newString(`/Helv ${f.fontSize} Tf 0 g`));
  if (f.rect) {
    const [ox, oy] = page.getBounds();
    w.setRect([f.rect.x + ox, f.rect.y + oy, f.rect.x + ox + f.rect.width, f.rect.y + oy + f.rect.height]);
  }
  w.update();
  page.update();
  page.destroy();
}

export function deleteField(doc: mupdf.PDFDocument, index: number, id: number): void {
  const pageObj = doc.findPage(index);
  removeRef(pageObj.get("Annots"), id);
  const af = doc.getTrailer().get("Root").get("AcroForm");
  if (!af.isNull()) removeRefDeep(af.get("Fields"), id);
}

function removeRef(arr: mupdf.PDFObject, id: number): void {
  if (!arr.isArray()) return;
  for (let i = arr.length - 1; i >= 0; i--) {
    const v = arr.get(i);
    if (v.isIndirect() && v.asIndirect() === id) arr.delete(i);
  }
}

function removeRefDeep(arr: mupdf.PDFObject, id: number): void {
  if (!arr.isArray()) return;
  removeRef(arr, id);
  arr.forEach((f) => removeRefDeep(f.get("Kids"), id));
}

/** All field values by name. */
export function formData(doc: mupdf.PDFDocument): { name: string; kind: FieldKind; value: string; page: number }[] {
  const out: { name: string; kind: FieldKind; value: string; page: number }[] = [];
  const seen = new Set<string>();
  const n = doc.countPages();
  for (let i = 0; i < n; i++) {
    for (const w of readWidgets(doc, i)) {
      if (seen.has(w.name) || w.kind === "button" || w.kind === "signature") continue;
      seen.add(w.name);
      out.push({ name: w.name, kind: w.kind, value: w.value, page: i });
    }
  }
  return out;
}

export function fillForm(doc: mupdf.PDFDocument, values: Record<string, string>): number {
  let count = 0;
  const n = doc.countPages();
  for (let i = 0; i < n; i++) {
    for (const w of readWidgets(doc, i)) {
      if (!(w.name in values) || w.readOnly) continue;
      let v = values[w.name];
      if (w.kind === "checkbox" || w.kind === "radio") {
        const on = v !== "" && v !== "Off" && v !== "false" && v !== "0" && (w.kind === "checkbox" || v === w.onState);
        v = on ? "on" : "off";
      }
      setField(doc, i, w.id, v);
      count++;
    }
  }
  return count;
}

export function resetForm(doc: mupdf.PDFDocument): void {
  const n = doc.countPages();
  for (let i = 0; i < n; i++) {
    for (const w of readWidgets(doc, i)) {
      if (w.readOnly || w.kind === "button" || w.kind === "signature") continue;
      setField(doc, i, w.id, w.kind === "checkbox" || w.kind === "radio" ? "off" : "");
    }
  }
}

// ---- Redaction ----------------------------------------------------------------

interface CharBox {
  c: string;
  q: mupdf.Quad;
}

/** Characters of a page in reading order with their quads; lines end with "\n". */
function pageChars(page: mupdf.PDFPage): CharBox[] {
  const st = page.toStructuredText("preserve-whitespace");
  const chars: CharBox[] = [];
  st.walk({
    onChar(c: string, _origin: mupdf.Point, _font: mupdf.Font, _size: number, quad: mupdf.Quad) {
      chars.push({ c, q: quad });
    },
    endLine() {
      chars.push({ c: "\n", q: [0, 0, 0, 0, 0, 0, 0, 0] });
    },
  });
  st.destroy();
  return chars;
}

const PATTERNS: Record<string, string> = {
  email: String.raw`[\w.+-]+@[\w-]+(?:\.[\w-]+)+`,
  phone: String.raw`(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}`,
  ssn: String.raw`\b\d{3}-\d{2}-\d{4}\b`,
  card: String.raw`\b(?:\d[ -]?){13,16}\b`,
  date: String.raw`\b(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2})\b`,
  url: String.raw`https?://\S+|www\.\S+`,
};

/** Mark text matches for redaction. Returns the number of matches marked. */
export function markRedactions(doc: mupdf.PDFDocument, s: RedactSearch): number {
  const sources: string[] = [];
  for (const term of s.terms) {
    const t = term.trim();
    if (!t) continue;
    const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    sources.push(s.wholeWord ? `\\b${escaped}\\b` : escaped);
  }
  for (const p of s.patterns) if (PATTERNS[p]) sources.push(PATTERNS[p]);
  if (s.regex) sources.push(s.regex);
  if (!sources.length) return 0;
  const re = new RegExp(sources.map((x) => `(?:${x})`).join("|"), s.caseSensitive ? "g" : "gi");
  let count = 0;
  const n = doc.countPages();
  const pages = s.pages ?? [...Array(n).keys()];
  for (const i of pages) {
    const page = doc.loadPage(i);
    const chars = pageChars(page);
    const text = chars.map((c) => c.c).join("");
    // Map string offsets (code units) back to chars.
    const offsets: number[] = [];
    let off = 0;
    for (let k = 0; k < chars.length; k++) {
      offsets.push(off);
      off += chars[k].c.length;
    }
    for (const m of text.matchAll(re)) {
      if (!m[0].trim()) continue;
      const start = m.index!;
      const end = start + m[0].length;
      const quads: mupdf.Quad[] = [];
      let line: mupdf.Quad | null = null;
      for (let k = 0; k < chars.length; k++) {
        if (offsets[k] < start || offsets[k] >= end) continue;
        const ch = chars[k];
        if (ch.c === "\n") {
          if (line) quads.push(line);
          line = null;
          continue;
        }
        const q = ch.q;
        if (!line) line = [...q] as mupdf.Quad;
        else {
          // extend: keep left edge, take this char's right edge
          line[2] = q[2];
          line[3] = q[3];
          line[6] = q[6];
          line[7] = q[7];
        }
      }
      if (line) quads.push(line);
      if (!quads.length) continue;
      const a = page.createAnnotation("Redact");
      a.setQuadPoints(quads);
      if (s.label) a.setContents(s.label);
      a.update();
      count++;
    }
    page.update();
    page.destroy();
  }
  return count;
}

export function applyRedactions(doc: mupdf.PDFDocument, blackBoxes: boolean): number {
  let pages = 0;
  const n = doc.countPages();
  for (let i = 0; i < n; i++) {
    const page = doc.loadPage(i);
    if (page.getAnnotations().some((a) => a.getType() === "Redact")) {
      page.applyRedactions(blackBoxes, mupdf.PDFPage.REDACT_IMAGE_PIXELS, mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED, mupdf.PDFPage.REDACT_TEXT_REMOVE);
      pages++;
    }
    page.destroy();
  }
  return pages;
}

// ---- Sanitize -----------------------------------------------------------------

export function sanitize(doc: mupdf.PDFDocument, o: SanitizeOptions): string[] {
  const done: string[] = [];
  const trailer = doc.getTrailer();
  const root = trailer.get("Root");
  if (o.metadata) {
    trailer.delete("Info");
    root.delete("Metadata");
    const n = doc.countPages();
    for (let i = 0; i < n; i++) doc.findPage(i).delete("Metadata");
    done.push("metadata");
  }
  if (o.javascript) {
    const names = root.get("Names");
    if (!names.isNull()) names.delete("JavaScript");
    const oa = root.get("OpenAction");
    if (oa.isDictionary() && oa.get("S").isName() && oa.get("S").asName() === "JavaScript") root.delete("OpenAction");
    root.delete("AA");
    const n = doc.countPages();
    for (let i = 0; i < n; i++) {
      const p = doc.findPage(i);
      p.delete("AA");
      const annots = p.get("Annots");
      if (annots.isArray()) annots.forEach((a) => {
        a.delete("AA");
        const act = a.get("A");
        if (act.isDictionary() && act.get("S").isName() && ["JavaScript", "Launch", "SubmitForm", "ImportData"].includes(act.get("S").asName())) a.delete("A");
      });
    }
    done.push("scripts and actions");
  }
  if (o.attachments) {
    const names = root.get("Names");
    if (!names.isNull()) names.delete("EmbeddedFiles");
    root.delete("AF");
    const n = doc.countPages();
    for (let i = 0; i < n; i++) {
      const p = doc.findPage(i);
      const annots = p.get("Annots");
      if (!annots.isArray()) continue;
      for (let k = annots.length - 1; k >= 0; k--) {
        const st = annots.get(k).get("Subtype");
        if (st.isName() && st.asName() === "FileAttachment") annots.delete(k);
      }
    }
    done.push("attachments");
  }
  if (o.comments) {
    const n = doc.countPages();
    for (let i = 0; i < n; i++) {
      const p = doc.findPage(i);
      const annots = p.get("Annots");
      if (!annots.isArray()) continue;
      for (let k = annots.length - 1; k >= 0; k--) {
        const st = annots.get(k).get("Subtype");
        if (st.isName() && !["Widget", "Link"].includes(st.asName())) annots.delete(k);
      }
    }
    done.push("comments");
  }
  if (o.hiddenLayers) {
    root.delete("OCProperties");
    done.push("layers");
  }
  if (o.thumbnails) {
    const n = doc.countPages();
    for (let i = 0; i < n; i++) doc.findPage(i).delete("Thumb");
    done.push("thumbnails");
  }
  return done;
}
