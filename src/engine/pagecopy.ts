// Moving and copying pages without losing what's on them.
//
// MuPDF's page tools leave some things behind: rearrangePages() unlinks the form
// (AcroForm), and graftPage() copies a page without its comments, markup or form
// fields. These helpers put them back.

import * as mupdf from "mupdf";

const isWidget = (a: mupdf.PDFObject) => a.get("Subtype").isName() && a.get("Subtype").asName() === "Widget";
const isLink = (a: mupdf.PDFObject) => a.get("Subtype").isName() && a.get("Subtype").asName() === "Link";

function rootField(widget: mupdf.PDFObject): mupdf.PDFObject {
  let node = widget;
  for (let guard = 0; guard < 64 && node.get("Parent").isDictionary(); guard++) node = node.get("Parent");
  return node;
}

/** The form's fields, trimmed to the widgets still on the document's pages. */
function trimFields(doc: mupdf.PDFDocument, form: mupdf.PDFObject): void {
  const kept = new Set<number>();
  const roots = new Map<number, mupdf.PDFObject>();
  for (let i = 0, n = doc.countPages(); i < n; i++) {
    const annots = doc.findPage(i).get("Annots");
    if (!annots.isArray()) continue;
    for (let k = 0; k < annots.length; k++) {
      const a = annots.get(k);
      if (!a.isIndirect() || !isWidget(a)) continue;
      kept.add(a.asIndirect());
      const root = rootField(a);
      if (root.isIndirect()) roots.set(root.asIndirect(), root);
    }
  }
  // Drop widgets that went with removed pages; a field left with none goes too.
  const prune = (node: mupdf.PDFObject): boolean => {
    const kids = node.get("Kids");
    if (!kids.isArray()) return !isWidget(node) || (node.isIndirect() && kept.has(node.asIndirect()));
    for (let k = kids.length - 1; k >= 0; k--) if (!prune(kids.get(k))) kids.delete(k);
    return kids.length > 0;
  };
  const fields = doc.newArray();
  for (const root of roots.values()) if (prune(root)) fields.push(root);
  form.put("Fields", fields);
  // Calculation order may name fields that are gone.
  const co = form.get("CO");
  if (co.isArray()) {
    const keep = (f: mupdf.PDFObject): boolean => {
      for (const r of roots.values()) if (r.isIndirect() && f.isIndirect() && r.asIndirect() === rootField(f).asIndirect()) return prune(f);
      return false;
    };
    for (let k = co.length - 1; k >= 0; k--) if (!keep(co.get(k))) co.delete(k);
  }
}

/** rearrangePages(), keeping the document's form (fields, values, calculations). */
export function rearrangeKeepingForm(doc: mupdf.PDFDocument, order: number[]): void {
  const root = doc.getTrailer().get("Root");
  const form = root.get("AcroForm");
  const formRef = form.isIndirect() ? form : null;
  const formCopy = form.isDictionary() && !formRef ? form : null;
  doc.rearrangePages(order);
  const kept = formRef ? doc.newIndirect(formRef.asIndirect()) : formCopy;
  if (!kept || !kept.isDictionary()) return;
  doc.getTrailer().get("Root").put("AcroForm", kept);
  trimFields(doc, kept);
}

/** Where a link names a page of its own document, if it does. */
function linkTarget(link: mupdf.PDFObject): { holder: mupdf.PDFObject; key: string } | null {
  let dest = link.get("Dest");
  let holder = link;
  let key = "Dest";
  if (dest.isNull()) {
    const action = link.get("A");
    if (!action.isDictionary() || !action.get("S").isName() || action.get("S").asName() !== "GoTo") return null;
    dest = action.get("D");
    holder = action;
    key = "D";
  }
  if (!dest.isArray() || !dest.get(0).isIndirect()) return null;
  return { holder, key };
}

/**
 * Copy the comments, markup and form fields of a page of `src` (a throwaway document,
 * which this changes) onto page `to` of `dst`, after map.graftPage(). Each one's link
 * back to its page is cut first: grafting it would drag the whole document along.
 * Links to other pages of `src` are pointed at the copies in `dst` (pageMap: src → dst
 * index), or dropped when that page wasn't copied. Returns the root form fields.
 */
export function copyPageAnnots(
  map: mupdf.PDFGraftMap,
  src: mupdf.PDFDocument,
  from: number,
  dst: mupdf.PDFDocument,
  to: number,
  pageMap: Map<number, number>,
): mupdf.PDFObject[] {
  const annots = src.findPage(from).get("Annots");
  if (!annots.isArray()) return [];
  const srcPages = new Map<number, number>();
  for (let i = 0, n = src.countPages(); i < n; i++) srcPages.set(src.findPage(i).asIndirect(), i);
  const page = dst.findPage(to);
  const out = dst.newArray();
  const roots: mupdf.PDFObject[] = [];
  for (let k = 0; k < annots.length; k++) {
    const a = annots.get(k);
    if (!a.isDictionary()) continue;
    a.delete("P");
    let target = -1;
    let holder: mupdf.PDFObject | null = null;
    let key = "";
    if (isLink(a)) {
      const t = linkTarget(a);
      if (t) {
        const dest = t.holder.get(t.key);
        const n = dest.get(0).asIndirect();
        target = pageMap.get(srcPages.get(n) ?? -1) ?? -1;
        if (target < 0) continue;
        dest.put(0, null);
        holder = t.holder;
        key = t.key;
      }
    }
    const copy = map.graftObject(a);
    copy.put("P", page);
    if (holder && target >= 0) {
      const destCopy = (holder === a ? copy : copy.get("A")).get(key);
      destCopy.put(0, dst.findPage(target));
    }
    out.push(copy);
    if (isWidget(copy)) roots.push(rootField(copy));
  }
  if (out.length) page.put("Annots", out);
  return roots;
}

/** A duplicate page in the same document gets copies of its comments, markup and
 *  links (not form fields, which would then appear twice). */
export function copyAnnotsWithin(doc: mupdf.PDFDocument, from: number, to: number): void {
  const annots = doc.findPage(from).get("Annots");
  if (!annots.isArray()) return;
  const page = doc.findPage(to);
  const out = doc.newArray();
  for (let k = 0; k < annots.length; k++) {
    const a = annots.get(k);
    if (!a.isDictionary() || isWidget(a)) continue;
    const sub = a.get("Subtype").asName();
    if (sub === "Popup") continue;
    const copy = doc.newDictionary();
    a.forEach((v, key) => {
      if (key === "P" || key === "Popup" || key === "IRT" || key === "NM") return;
      copy.put(key, v);
    });
    copy.put("P", page);
    out.push(doc.addObject(copy));
  }
  if (out.length) page.put("Annots", out);
}

/** Add fields that came with copied pages to the document's form. */
export function addFields(doc: mupdf.PDFDocument, roots: mupdf.PDFObject[], srcDoc: mupdf.PDFDocument, map: mupdf.PDFGraftMap): void {
  if (!roots.length) return;
  const root = doc.getTrailer().get("Root");
  let form = root.get("AcroForm");
  if (!form.isDictionary()) {
    form = doc.addObject(doc.newDictionary());
    root.put("AcroForm", form);
  }
  // Default font and resources, so the new fields draw properly.
  const srcForm = srcDoc.getTrailer().get("Root").get("AcroForm");
  if (srcForm.isDictionary()) {
    for (const key of ["DA", "DR"]) if (form.get(key).isNull() && !srcForm.get(key).isNull()) form.put(key, map.graftObject(srcForm.get(key)));
  }
  let fields = form.get("Fields");
  if (!fields.isArray()) {
    fields = doc.newArray();
    form.put("Fields", fields);
  }
  const have = new Set<number>();
  for (let k = 0; k < fields.length; k++) if (fields.get(k).isIndirect()) have.add(fields.get(k).asIndirect());
  for (const r of roots) {
    if (r.isIndirect() && have.has(r.asIndirect())) continue;
    if (r.isIndirect()) have.add(r.asIndirect());
    fields.push(r);
  }
}
