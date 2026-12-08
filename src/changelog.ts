// What's new, newest first. Shown after an update and from Help.

export interface Release {
  version: string;
  date: string;
  notes: string[];
}

export const RELEASES: Release[] = [
  {
    version: "0.2.0",
    date: "2026-12-07",
    notes: [
      "Install ScottPDF as an app (no installer, no admin rights), and open PDFs with it from your computer.",
      "Updates when you choose: an Update button appears, and your open work comes back right where it was.",
      "Undo and redo survive saving, closing the page and updating.",
      "Edit paragraphs in their original font; Match font for new text.",
      "Form calculations, formats and checks; push buttons.",
      "Right-click menus, multi-select, snapping, custom scales, snapshot, rotate view, flatten layers.",
      "Certificate digital signatures, with checking.",
      "Phone layout: a two-row toolbar.",
    ],
  },
  {
    version: "0.1.0",
    date: "2026-12-06",
    notes: ["First release: viewing, markup, forms, signatures, redaction, OCR, compare, measurement, conversion and page tools."],
  },
];
