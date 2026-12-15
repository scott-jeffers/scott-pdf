// Flatten markup so it can be brought back, and bring it back (unflatten).
//
// MuPDF's bake draws each markup's appearance into the page as a Form XObject
// (`/AnnotN Do`, one resource name per markup) and drops the markup from the
// page's /Annots (and the whole /AcroForm when fields are baked). To undo that
// later, after the file has been saved and reopened, flatten keeps:
//   - on each page, /SPDFFlattened: an array of << /Annots [refs] /XObjects [names] >>,
//     one entry per flatten, holding the markups that left /Annots and the
//     XObject names bake added for them;
//   - on the catalog, /SPDFFlattenedForm: the /AcroForm that bake removed.
// Unflatten removes those `Do` operators from the page content, removes the
// XObject names, and puts the markups (and form) back.
//
// Markup flattened by other apps can't be restored: they keep no copy of the
// markups, only their drawing, which is indistinguishable from page content.

import * as mupdf from "mupdf";
import { bytes, filterContent, latin1 } from "./extras";

const PAGE_KEY = "SPDFFlattened";
const FORM_KEY = "SPDFFlattenedForm";

function refs(arr: mupdf.PDFObject): mupdf.PDFObject[] {
  const out: mupdf.PDFObject[] = [];
  if (arr.isArray()) for (let i = 0; i < arr.length; i++) out.push(arr.get(i));
  return out;
}

const same = (a: mupdf.PDFObject, b: mupdf.PDFObject) => a.isIndirect() && b.isIndirect() && a.asIndirect() === b.asIndirect();

function xobjectNames(pageObj: mupdf.PDFObject): Set<string> {
  const res = pageObj.getInheritable("Resources");
  const x = res.isDictionary() ? res.get("XObject") : null;
  const names = new Set<string>();
  if (x?.isDictionary()) x.forEach((_v, k) => names.add(String(k)));
  return names;
}

/**
 * Flatten markup (and/or form fields) into the page. With `recoverable`, a copy
 * of what was flattened is kept in the file so unflatten() can restore it.
 */
export function flatten(doc: mupdf.PDFDocument, annotations: boolean, forms: boolean, recoverable: boolean): void {
  if (!recoverable) {
    doc.bake(annotations, forms);
    return;
  }
  const n = doc.countPages();
  const before: { annots: mupdf.PDFObject[]; xobjects: Set<string> }[] = [];
  for (let i = 0; i < n; i++) {
    const p = doc.findPage(i);
    before.push({ annots: refs(p.get("Annots")), xobjects: xobjectNames(p) });
  }
  const root = doc.getTrailer().get("Root");
  const form = root.get("AcroForm");

  doc.bake(annotations, forms);

  for (let i = 0; i < n; i++) {
    const p = doc.findPage(i);
    const now = refs(p.get("Annots"));
    // Only indirect markups can be kept by reference (MuPDF always makes them so).
    const gone = before[i].annots.filter((a) => a.isIndirect() && !now.some((b) => same(a, b)));
    if (!gone.length) continue;
    const added = [...xobjectNames(p)].filter((k) => !before[i].xobjects.has(k));
    const entry = doc.newDictionary();
    const annotsArr = doc.newArray();
    for (const a of gone) annotsArr.push(a);
    const namesArr = doc.newArray();
    for (const k of added) namesArr.push(doc.newName(k));
    entry.put("Annots", annotsArr);
    entry.put("XObjects", namesArr);
    let list = p.get(PAGE_KEY);
    if (!list.isArray()) {
      list = doc.newArray();
      p.put(PAGE_KEY, list);
    }
    list.push(entry);
  }
  // Keep the form only if bake dropped it; never replace one already kept.
  if (form.isIndirect() && root.get("AcroForm").isNull() && root.get(FORM_KEY).isNull()) root.put(FORM_KEY, form);
}

/** How many flattened markups and fields this file can bring back. */
export function countRecoverable(doc: mupdf.PDFDocument): number {
  let count = 0;
  for (let i = 0, n = doc.countPages(); i < n; i++) {
    for (const e of refs(doc.findPage(i).get(PAGE_KEY))) count += countShown(e.get("Annots"));
  }
  return count;
}

/** Markups only, not their popups: what a person would count. */
function countShown(annots: mupdf.PDFObject): number {
  return refs(annots).filter((a) => {
    const st = a.get("Subtype");
    return !(st.isName() && st.asName() === "Popup");
  }).length;
}

/**
 * Bring back every markup and form field this app flattened. Returns how many
 * were restored (popups not counted).
 */
export function unflatten(doc: mupdf.PDFDocument): number {
  let restored = 0;
  for (let i = 0, n = doc.countPages(); i < n; i++) {
    const p = doc.findPage(i);
    const entries = refs(p.get(PAGE_KEY));
    if (!entries.length) continue;
    const names = new Set<string>();
    let annots = p.get("Annots");
    if (!annots.isArray()) {
      annots = doc.newArray();
      p.put("Annots", annots);
    }
    for (const e of entries) {
      for (const nm of refs(e.get("XObjects"))) if (nm.isName()) names.add(nm.asName());
      const present = refs(annots);
      for (const a of refs(e.get("Annots"))) {
        if (!a.isDictionary() || present.some((b) => same(a, b))) continue;
        annots.push(a);
      }
      restored += countShown(e.get("Annots"));
    }
    // Take the baked drawings out of the page content.
    if (names.size) {
      const contents = p.get("Contents");
      let src = "";
      if (contents.isArray()) for (let k = 0; k < contents.length; k++) src += latin1(contents.get(k).readStream().asUint8Array()) + "\n";
      else if (contents.isStream()) src = latin1(contents.readStream().asUint8Array());
      if (src) p.put("Contents", doc.addStream(bytes(filterContent(src, () => false, (name) => names.has(name))), doc.newDictionary()));
      const res = p.getInheritable("Resources");
      const x = res.isDictionary() ? res.get("XObject") : null;
      if (x?.isDictionary()) for (const nm of names) x.delete(nm);
    }
    p.delete(PAGE_KEY);
  }
  const root = doc.getTrailer().get("Root");
  const kept = root.get(FORM_KEY);
  if (kept.isDictionary()) {
    const form = root.get("AcroForm");
    if (!form.isDictionary()) root.put("AcroForm", kept);
    else {
      // Fields were added since: merge the kept ones back in.
      let fields = form.get("Fields");
      if (!fields.isArray()) {
        fields = doc.newArray();
        form.put("Fields", fields);
      }
      const present = refs(fields);
      for (const f of refs(kept.get("Fields"))) if (!present.some((b) => same(f, b))) fields.push(f);
    }
    root.delete(FORM_KEY);
  }
  return restored;
}

/** Drop the recovery copies (for "Remove hidden information"). */
export function forgetFlattened(doc: mupdf.PDFDocument): void {
  for (let i = 0, n = doc.countPages(); i < n; i++) doc.findPage(i).delete(PAGE_KEY);
  doc.getTrailer().get("Root").delete(FORM_KEY);
}
