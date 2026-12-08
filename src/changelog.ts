// What's new, newest first. Shown after an update and from Help.

export interface Release {
  version: string;
  date: string;
  notes: string[];
}

export const RELEASES: Release[] = [
  {
    version: "0.2.1",
    date: "2026-12-08",
    notes: [
      "Printing rebuilt: every page prints at its own size and orientation (no more surprise landscape).",
      "Chrome and Edge print the real PDF, so lines and text stay sharp; iPhone and iPad print through the share sheet.",
      "Print all pages, the current page, pages selected in Organize, or a range, with or without comments and markup.",
      "OCR is much faster: several pages are recognized at once, with a progress bar, time left and a Stop button (finished pages are kept).",
      "Extract, Split, deleting or reordering pages, duplicating pages and inserting files now keep comments, markup, links and form fields.",
      "Present mode has an Exit button (and Esc) that works even where full screen isn't allowed, like iPhone; tap the right or left of the page to move.",
      "Right-click a page for Add note, Add text, Edit text, Rotate, Move to…, Find and Print. Move pages to any position (works on phones too).",
      "Search updates after undo, redo and replace. Tools confirm what they did, and no longer show a success message after an error.",
      "Better snapping on drawings: midpoints, intersections, centres of circles, perpendicular from your last point, and an Ortho lock (horizontal and vertical). The marker says what it snapped to; choose snap types from ▾ beside the snap button.",
      "A tidier Markup bar: tools are grouped into families (Edit page, Highlight, Comment, Draw, Stamp & sign, Form fields, Measure). Each shows the tool you used last; click it again or press ▾ for the rest. One row on laptops and phones.",
      "New measuring tools: angle, radius, diameter, arc length and volume (an area times its depth, in cubic yards and feet).",
      "Type an exact length while drawing a perimeter or area: start typing (10', 10' 6\", 3.5 m) and press Enter to place the next point toward the pointer.",
      "Cutouts: draw a hole inside an area or volume and it's subtracted. Right-click a measurement for Measurement properties to set a depth or a slope (6:12, 8% or 30°) for true lengths and areas.",
      "Measurements keep their value: change the page scale and every label updates. Edit label lets you add your own words around {value}, or switch back to the calculated value.",
      "Viewports: drag a box around a detail or inset plan and give it its own scale. Measurements that start inside it use that scale; click its tag to rename it, change its scale, or calibrate inside it.",
      "Takeoff panel (a new sidebar tab): make items like “Interior wall” or “Concrete slab” with a kind, colour, unit cost and depth. Click one to measure with it; quantities and costs total live, grouped by item. Right-click measurements to add them to an item. Export to Excel (with formulas) or CSV.",
      "Dynamic Fill: click inside a room on a drawing and its area is traced and measured for you. Draw a line across a doorway to close it first.",
      "Clearer Markup bar: redrawn tool icons, and each tool family has its own colour (softened until you pick it), in light and dark. On phones the tools fit on one row.",
      "Sheets & links (Tools): reads each sheet's number and title from its title block, names the pages (shown under thumbnails and in Acrobat and Bluebeam), and links every reference like A-201 or 3/A-501 to that sheet. Type a sheet number in the page box to jump to it.",
      "Overlay a revision (Tools): see another version laid over this one in the viewer, the other in red and this one in blue, with sheets matched by number. Fade it, or click two points on each to line them up.",
      "Slip sheet (Tools): swap in a new revision's sheets, matched by sheet number or order. Your markups, measurements, scale and viewports move onto the new sheets.",
      "Tidy markups: select several and right-click to align them (left, centre, right, top, middle, bottom), space them evenly, group them so they select and move together, or lock them so they can't be moved or deleted by accident.",
      "Fill patterns: right-click a rectangle, ellipse, polygon or area to add a hatch (diagonal, crosshatch, grid, dots and more) in its line colour.",
      "Tool Chest (on the Markup bar): select any markups, right-click and Add to Tool Chest, then place them again with a click in any document. A set is placed as a group. Export and import your chest to share it.",
      "Right-click any tool on the Markup bar (or in its menu) and Add to Tool Chest to keep it with its colour, line and fill, like a blue revision cloud. The Tool Chest now sits after Measure.",
      "Form fields move like markups: with Markup open, drag a field to move it, drag a corner to resize it, nudge it with the arrow keys (Shift for bigger steps), press Delete to remove it, or double-click for its properties. Close Markup to fill the form in.",
      "The snap button is now a red horseshoe magnet with silver tips when snapping is on, and grey when it's off, so it no longer looks like a Measure tool.",
      "A tidier Tools menu: tools are grouped into Pages, Add to pages, Drawings & takeoff, Review & compare, Text & conversion, Forms, Protect & sign and File, with a Find box at the top (type and press Enter).",
      "Fixed: the Unsaved badge could stay on after saving. It now counts only your own edits since the last save, and if an edit can't be rebuilt after saving, the app carries on from the saved file instead of losing anything.",
      "Drag document tabs to reorder them. Right-click a tab to switch, save, move it, or close it, other tabs, or tabs to the right.",
      "Right-click is always ScottPDF's own menu, never the browser's: text boxes get Cut, Copy, Paste and Select all.",
      "Visual search (Tools): box a symbol and find every copy on this page or the whole set, including turned copies. Matches become count markers (totalled in Takeoff, optionally under an item) or boxes to review.",
      "Spaces (Measure menu): outline a room, or right-click an area and Make a space. Measurements inside are totalled by room with By space in the Takeoff tab, and in a By space sheet in the Excel export.",
      "Legends (Comment menu): a key of the markups on a sheet, with a sample of each, counts and totals. It updates itself as you mark up.",
      "Split screen (Tools, or right-click a page): a second view beside the first (stacked on phones), showing another page of this document or a different PDF. Type a page or sheet number to jump.",
      "Sign & seal (Stamp & sign menu): drag a box to place your professional seal and sign with your digital ID in one go. The seal becomes part of the sheet, so the signature shows if anything changes afterwards. Your seal can be remembered in this browser.",
      "Measurements stay live: changing the scale (or reshaping a measurement) recalculates every value and label. Labels can mix words with the value (“North wall: {value}”), and Edit label has a switch to show the calculated value again.",
      "Rotate markups from the right-click menu: 90° either way or any angle (lines, arrows, shapes, drawings, measurements, stamps and signatures); text boxes turn in quarter turns. Several selected turn together.",
      "PowerPoint files keep their slides: layout, pictures, shapes, tables, charts (bar, column, line, area, pie, doughnut) and SmartArt, with real searchable text.",
      "Word files keep their page size, margins, headers and footers (with page numbers and logos).",
      "Dark mode by default, with a sun/moon switch in the toolbar and Light / Dark / Match system in Help.",
      "Better file conversion: wide spreadsheets fit the page, CSV becomes a table, Markdown tables, styled web pages and Word titles; WebP, AVIF and SVG images open (and HEIC where the browser can read it).",
      "A refreshed start screen: a clear drop area, recent files first, and a ⋯ menu (or right-click) on each to open, rename, discard unsaved changes or remove it.",
      "Cleaner toolbar: the logo is Home, Save has a menu for Save as and Save a copy, and the file name no longer moves the buttons.",
    ],
  },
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
