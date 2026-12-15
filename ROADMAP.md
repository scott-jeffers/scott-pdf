# ScottPDF Roadmap

The target is a full professional PDF editor: everything people pay Adobe Acrobat Pro or Bluebeam for, free, in the browser, with no uploads. Phases are ordered by what people need most and what later work depends on. Every feature runs locally on the user's device unless marked otherwise.

## Phase 0 — Foundation

- [x] MuPDF engine running in a Web Worker
- [x] Open PDFs by button, drag-and-drop, or as the system's PDF app (installed PWA)
- [x] Continuous-scroll viewer with lazy page rendering
- [x] Zoom (in, out, fit width, fit page), page navigation, keyboard shortcuts
- [x] Thumbnail sidebar and document outline (bookmarks)
- [x] Installable and works offline
- [x] Password-protected PDFs (prompt and unlock)
- [x] Text selection and copy
- [x] Search within document, with highlighted results
- [x] Hi-DPI rendering tuned for large drawings; sharp detail of the visible area at high zoom
- [x] Automated tests and continuous integration

## Phase 1 — Organize and everyday tools

- [x] Page organizer: reorder by drag, rotate, delete, duplicate, insert blank
- [x] Merge multiple PDFs; insert pages from another file
- [x] Split by range, by every N pages, by bookmarks, or by size
- [x] Extract pages
- [x] Compress (image downsampling, font subsetting, object cleanup), with before/after size
- [x] Crop pages, resize pages to a paper size
- [x] Images to PDF; PDF to PNG/JPEG
- [x] Headers, footers, page numbers, Bates numbering
- [x] Text watermarks
- [x] Image watermarks and logos
- [x] Encrypt and decrypt; set permissions
- [x] Edit metadata (title, author, keywords)
- [x] Batch mode: compress, number, watermark, protect, sanitize, flatten, PDF/A or rotate many files at once

## Phase 2 — Annotation and markup

- [x] Highlight, underline, strikeout, squiggly (text-aware)
- [x] Sticky notes and comment threads with replies and status
- [x] Text boxes
- [x] Callouts (text box with leader line)
- [x] Shapes: line, arrow, rectangle, ellipse, polygon, polyline, cloud
- [x] Freehand ink (mouse, pen, touch)
- [x] Pressure-sensitive pen (saved as a filled outline, since PDF ink has one width)
- [x] Stamps: standard (Approved, Draft…) and custom image stamps
- [x] Markup properties panel: color, opacity, line width, fonts
- [x] Markups list: filter, sort, jump to, export to CSV
- [x] All markups saved as standard PDF annotations (open correctly in Acrobat, Preview, etc.)
- [x] Flatten annotations
- [x] Unflatten: markup flattened in ScottPDF comes back as editable markup, even after saving
- [x] Import and export annotations (XFDF)
- [x] Undo and redo for everything

## Phase 3 — Saving work and projects

- [x] Save directly back to the original file (File System Access API where the browser supports it)
- [x] Autosave working sessions in local browser storage; restore after closing the tab
- [x] Recent files list
- [x] Incremental saves that preserve digital signatures
- [x] Multiple documents open in tabs (undo history restarts when switching)

## Phase 4 — Forms and signatures

- [x] Fill any AcroForm; tab between fields
- [x] Create forms: text, checkbox, radio, dropdown, signature fields
- [x] Create list boxes and date fields (date picker when filling)
- [x] Create push buttons (print, clear form, open a link, go to a page)
- [x] Auto-detect fields on flat forms (blank lines, underlines, boxes)
- [x] Form calculations (sum, product, average, min, max, formulas), number/currency/percent/date/phone/ZIP/SSN formats, range checks, required fields; compatible with Acrobat's standard scripts
- [x] Export and import form data (XFDF/CSV/JSON)
- [x] Fill-and-sign: draw, type or upload a signature; saved signatures; initials; date
- [x] Certificate-based digital signatures: sign with a .p12/.pfx digital ID (or make one), check signatures on open
- [ ] Signature timestamps from a timestamp server, and checking certificates against trusted authorities

## Phase 5 — Security and redaction

- [x] True redaction: search-and-redact, area redaction, pattern redaction (emails, phone numbers, SSNs)
- [x] Redaction review before applying; content is removed, not covered
- [x] Sanitize: remove metadata, hidden layers, embedded files, JavaScript

## Phase 6 — OCR and text

- [x] OCR for scanned PDFs (local, Tesseract WebAssembly), English
- [x] OCR in 29 languages (English built in, others downloaded once)
- [x] Make scanned PDFs searchable and selectable
- [x] Edit existing text line by line (matched to a standard font of the same style, size and color)
- [x] Edit whole paragraphs in their original embedded font, re-flowed to fit (a similar standard font fills in letters the embedded subset lacks); find & replace keeps fonts too
- [x] Move, resize, replace and delete images
- [x] Clickable links (web and in-document)
- [x] Create and remove links

## Phase 7 — Professional and technical

- [x] Measurement tools: calibrate scale, distance, perimeter, area, count
- [x] Compare two PDFs: changed areas clouded, with words added and removed
- [x] Compare: side-by-side and overlay views
- [x] Layers: show and hide (saved as the default view)
- [x] Layers: flatten (hidden layers deleted, the rest becomes ordinary content)
- [x] PDF/A-2b conversion (best effort: embeds standard fonts, sRGB output intent, XMP, removes forbidden content)
- [x] PDF/A and accessibility check (key requirements)
- [ ] Full PDF/A validation (every rule, like veraPDF)
- [ ] Accessibility: tag checking, reading order, alt text
- [ ] Print production: color separations preview, output intents, PDF/X

## Phase 8 — Conversion

- [x] PDF to Word (paragraphs, styles, simple tables, pictures), Excel (positional rows/columns), PowerPoint (page pictures), HTML, text, Markdown
- [x] Word, Excel, HTML, Markdown, text and EPUB to PDF
- [ ] PowerPoint to PDF with full layout (currently text only)
- [x] EPUB and other formats MuPDF reads

High-fidelity Office conversion is the hardest problem on this list. The goal is to do it locally. If that isn't good enough, any server-based option would be strictly opt-in, clearly labelled, and self-hostable.

## Viewing

- [x] Print
- [x] Custom text stamps
- [x] Measurement totals and takeoff CSV
- [x] Comment summary PDF report
- [x] Attachments: view, download, add, remove
- [x] Measurement labels move with their shapes
- [x] Two-page view and full-screen presentation
- [x] Edit bookmarks
- [x] Search: match case, whole words, find & replace
- [x] Keyboard shortcuts help
- [x] Right-click menus (text, markup, fields, links, pages)
- [x] Snapshot tool
- [x] Rotate view
- [x] Multi-select markups (box select, Shift-click, Ctrl+A), move/nudge/restyle/delete together
- [x] Snapping for drawing and measuring (corners, ends, lines; Shift for 15° angles)
- [x] Custom drawing scales
- [x] Colour-coded tools
- [x] Undo/redo kept through saves and page reloads (edit log replay)
- [x] Interface passes an automated accessibility audit (axe): contrast, landmarks, headings

## Later

- [ ] Desktop app (same code wrapped with Tauri) for deep OS integration
- [x] Phone and tablet layout, pinch to zoom
- [ ] Translations of the interface
- [ ] Plugin system for community tools
- [ ] "Report a problem" in Help: no account or email needed. A small Cloudflare Worker files it as a GitHub issue (labelled "user report"), with Turnstile and rate limiting against spam. Sends only what the person typed plus version, browser and recent errors, shown before sending; never the PDF.

## Principles

1. **Nothing leaves the device** unless the user explicitly chooses an online feature.
2. **No limits, no accounts, no ads, no tracking.**
3. **Standards first.** Everything ScottPDF writes must open correctly in other PDF apps.
4. **Fast on big files.** Professionals open 500-page drawing sets; that has to feel smooth.
5. **Keyboard-friendly and accessible.**
