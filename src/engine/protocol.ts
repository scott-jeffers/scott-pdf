// Messages shared by the UI thread and the engine worker.
// Every request carries an id; the worker answers with the same id.

import type { ButtonAction, CalcSpec, FormatSpec, ValidateSpec } from "./formcalc";
import type { LabelFormat } from "./measurefmt";
import type { LegendOptions, LegendRow } from "./legendlayout";
export type { ButtonAction, CalcSpec, FormatSpec, ValidateSpec } from "./formcalc";

export interface PageSize {
  /** Width in PDF points (1/72 inch), after the page's own rotation. */
  width: number;
  /** Height in PDF points (1/72 inch), after the page's own rotation. */
  height: number;
  /** Top-left corner of the page box; text and search positions are relative to it. */
  x0: number;
  y0: number;
}

/** One line of text on a page, in PDF points relative to the page's top-left. */
export interface TextLine {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Font size in points. */
  size: number;
  /** Font family hint from the PDF: "serif", "sans-serif" or "monospace". */
  family: string;
  bold: boolean;
  italic: boolean;
  /** Writing direction of the line as a unit vector; [1, 0] for ordinary text. */
  dir: [number, number];
  text: string;
}

/** A search match: one or more rectangles (a match can wrap across lines). */
export type SearchHit = { x: number; y: number; width: number; height: number }[];

export interface OutlineEntry {
  title: string;
  /** Zero-based page index, or null when the entry points outside the document. */
  page: number | null;
  uri: string | null;
  children: OutlineEntry[];
}

export interface Metadata {
  title: string;
  author: string;
  subject: string;
  keywords: string;
  creator: string;
  producer: string;
}

export interface History {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  /** True when there are changes that have not been saved. */
  dirty: boolean;
}

/** A drawing scale: real-world units per PDF point. */
export interface PageScale {
  unitsPerPoint: number;
  unit: string;
  label: string;
}

/** A region of a page drawn at its own scale (a detail, a section, an inset plan). */
export interface Viewport {
  name: string;
  /** In page coordinates, like markups. */
  rect: { x: number; y: number; width: number; height: number };
  scale: PageScale;
}

/** A named room or area on a sheet; markups inside it belong to it. */
export interface Space {
  name: string;
  /** Outline in page coordinates. */
  points: Pt[];
  color: RGB;
}

export interface DocumentInfo {
  pageCount: number;
  pages: PageSize[];
  /** Measurement scale per page (null = not calibrated). */
  scales: (PageScale | null)[];
  /** Page labels (sheet numbers and names), or null when the document has none. */
  labels: string[] | null;
  /** Spaces on each page (empty when none). */
  spaces: Space[][];
  /** Viewports on each page (empty when none). */
  viewports: Viewport[][];
  title: string | null;
  author: string | null;
  metadata: Metadata;
  outline: OutlineEntry[];
  /** The file was opened with a password. */
  encrypted: boolean;
  history: History;
}

export type OpenResult =
  | { status: "ok"; info: DocumentInfo }
  | { status: "needs-password" }
  | { status: "wrong-password" };

/** Edits that change only markups and form fields, never a page's own drawing. */
export const MARKUP_ONLY: ReadonlySet<string> = new Set<EditOp["op"]>([
  "annot-add", "annot-add-many", "annot-add-batch", "annot-update", "annot-update-many", "annot-order", "annot-order-many", "annot-delete", "annot-rotate", "annot-import",
  "measure", "measure-batch", "measure-kind", "measure-label", "measure-props", "measure-cutout", "measure-meta", "legend-add", "legend-update",
  "field-set", "field-add", "field-update", "field-delete", "form-fill", "form-reset",
]);

/** Line work on a page, in page space (see engine/geometry.ts). */
export interface PageLines {
  segments: number[];
  points: number[];
  centers: number[];
}

export interface GreyClip {
  /** Pixel position of the clip's top-left corner on the page at this scale. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** One byte per pixel, 0 = black. */
  grey: Uint8Array;
}

export interface RenderResult {
  page: number;
  width: number;
  height: number;
  /** RGBA pixels, transferred (not copied) from the worker. Empty when `bitmap` is given. */
  pixels: ArrayBuffer;
  /** The same pixels as a ready-to-show bitmap, when asked for with `bitmap` and the browser can make one in a worker. */
  bitmap?: ImageBitmap;
}

export type FileKind = "pdf" | "image";

export type Pt = [number, number];
export type RGB = [number, number, number];

/** An annotation as the interface sees it. Positions are page-relative points. */
export interface AnnotData {
  /** PDF object number; stable while the document is open. */
  id: number;
  page: number;
  type: string;
  editable: boolean;
  rect: { x: number; y: number; width: number; height: number };
  color: RGB | null;
  interior: RGB | null;
  opacity: number;
  borderWidth: number;
  contents: string;
  author: string;
  /** ISO date. */
  modified: string;
  replyTo: number | null;
  /** Review state such as "Accepted" (on replies that set a status). */
  state: string | null;
  /** Can be turned (lines, shapes, drawings, stamps, text boxes). */
  rotatable?: boolean;
  /** A measurement: its kind and label template ({value} = the calculated value). */
  hatch?: HatchPattern;
  locked?: boolean;
  group?: string;
  measure?: { kind: string; template: string; format?: LabelFormat; value: number; unit: string; depth?: number; slope?: number; slopeText?: string; cutouts?: number; subject?: string; cost?: number };
  quads?: number[][];
  vertices?: Pt[];
  ink?: Pt[][];
  line?: [Pt, Pt];
  lineEnds?: [string, string];
  cloudy?: boolean;
  icon?: string;
  fontSize?: number;
  font?: string;
  textColor?: RGB | null;
  /** Callout text boxes: the leader line, [arrow tip, knee, box edge] (or [tip, box edge]). */
  /** Dash pattern of the border or line (in points), when it's dashed. */
  dash?: number[];
  callout?: Pt[];
  /** Callouts: where the arrow meets the box was set by hand, so it no longer follows the tip. */
  calloutPinned?: boolean;
  /** Callout text boxes: the box the text sits in (`rect` also takes in the arrow). */
  textRect?: { x: number; y: number; width: number; height: number };
  /** A legend: what it shows (its title is `contents`). */
  legend?: LegendOptions;
}

/** What to create or change. */
export interface AnnotSpec {
  type: string;
  rect?: { x: number; y: number; width: number; height: number };
  color?: RGB | null;
  interior?: RGB | null;
  opacity?: number;
  borderWidth?: number;
  contents?: string;
  author?: string;
  quads?: number[][];
  vertices?: Pt[];
  ink?: Pt[][];
  line?: [Pt, Pt];
  lineEnds?: [string, string];
  cloudy?: boolean;
  icon?: string;
  fontSize?: number;
  /** Text boxes: Helv, TiRo or Cour. */
  font?: string;
  textColor?: RGB;
  /** Dash pattern in points; null or [] for a solid line. */
  dash?: number[] | null;
  /** Leader line for a callout text box: [arrow tip, knee, box edge]. */
  callout?: Pt[];
  /** Callouts: keep the arrow's end on the box where it was put by hand (false: follow the tip). */
  calloutPinned?: boolean;
  replyTo?: number | null;
  state?: string | null;
  /** What to call it in Undo ("signature"), when its type alone would mislead. */
  kindLabel?: string;
  /** Image bytes for a custom stamp. */
  image?: ArrayBuffer;
  /** Draw multiplied over the page (a highlighter stroke), so dark text shows through. */
  multiply?: boolean;
  /** Closed shapes: a hatch pattern over the fill (null removes it). */
  hatch?: HatchPattern | null;
  /** Locked markups can't be moved, resized or deleted until unlocked. */
  locked?: boolean;
  /** Markups in the same group are selected and moved together (null ungroups). */
  group?: string | null;
}

export type HatchPattern = "diagonal" | "back-diagonal" | "crosshatch" | "horizontal" | "vertical" | "grid" | "dots";

// ---- Slides (PowerPoint), laid out in the page and drawn by the engine ----------

export interface SlideRun {
  text: string;
  /** Points. */
  size: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: RGB;
  alpha: number;
  family: "sans" | "serif" | "mono";
  /** Horizontal squeeze to match the original font's width (Calibri is narrower than Helvetica). */
  squeeze: number;
  /** Superscript (+) or subscript (−), as a fraction of the size. */
  baseline: number;
}

export interface SlidePara {
  runs: SlideRun[];
  align: "l" | "ctr" | "r" | "just";
  /** Left margin of the text, points. */
  marL: number;
  /** First-line offset from marL (negative = hanging, where bullets sit). */
  indent: number;
  bullet: { text: string; color: RGB; scale: number; family: SlideRun["family"] } | null;
  spaceBefore: number;
  spaceAfter: number;
  /** Line height as a multiple of the font size (1.2 is single spacing), or fixed points when `lineFixed`. */
  line: number;
  lineFixed: boolean;
  /** Size to use for an empty paragraph's height. */
  emptySize: number;
}

export interface SlideText {
  paras: SlidePara[];
  anchor: "t" | "ctr" | "b";
  insets: [number, number, number, number];
  wrap: boolean;
  /** Shrink text to fit the box (PowerPoint's "shrink text on overflow"), with its saved scale. */
  shrink: boolean;
  fontScale: number;
  lineReduction: number;
  /** Vertical text, in degrees (90 or 270), drawn rotated. */
  vert: number;
}

export interface SlideShape {
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  flipH: boolean;
  flipV: boolean;
  geom: "rect" | "roundRect" | "ellipse" | "line" | "triangle" | "rtTriangle" | "diamond" | "chevron" | "rightArrow" | "leftArrow" | "homePlate" | "path" | "none";
  /** For geom "path": points in shape space (0,0)-(w,h). */
  path?: { points: [number, number][]; closed: boolean };
  /** Corner radius for roundRect, as a fraction of the shorter side. */
  radius: number;
  fill: { color: RGB; alpha: number } | null;
  line: { color: RGB; alpha: number; width: number; dash: boolean; headEnd: boolean; tailEnd: boolean } | null;
  image: { index: number; crop: [number, number, number, number] } | null;
  text: SlideText | null;
}

export interface Slide {
  background: { color: RGB } | { image: number } | null;
  shapes: SlideShape[];
}

export interface SlideDeck {
  width: number;
  height: number;
  slides: Slide[];
}

/** Headers and footers carried over from a Word file, added to every page. */
export interface PageDecorations {
  stamps: StampSpec[];
  /** Pictures (logos) in the header or footer; rect from the page's top-left, in points. */
  images: { data: ArrayBuffer; x: number; y: number; width: number; height: number; fromBottom: boolean }[];
  /** A different header and footer on the first page (Word's "Different first page"). */
  first?: { stamps: StampSpec[]; images: PageDecorations["images"] };
}

export type StampPosition = "top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right" | "center";

/** Text added to pages: page numbers, headers, footers, Bates numbers, watermarks. */
export interface StampSpec {
  /** Text with tokens: {n} page number, {total} page count, {bates} Bates number, {date} today. */
  text: string;
  position: StampPosition;
  /** Font size in points. */
  size: number;
  font: "Helvetica" | "Helvetica-Bold" | "Times-Roman" | "Courier";
  /** RGB, 0–1. */
  color: [number, number, number];
  opacity: number;
  /** Degrees counter-clockwise. */
  rotation: number;
  /** Distance from the page edge in points. */
  margin: number;
  /** Distance from the left or right edge, when it differs from `margin` (headers follow the page margins). */
  marginX?: number;
  /** Number shown on the first stamped page. */
  startNumber: number;
  batesPrefix: string;
  batesDigits: number;
}

export type EditOp =
  | { op: "rotate"; pages: number[]; degrees: number }
  /** New page order; indices may repeat (duplicate) or be left out (delete). */
  | { op: "rearrange"; order: number[]; label: string }
  | { op: "insert-blank"; at: number; width: number; height: number; count: number }
  | { op: "insert-file"; at: number; data: ArrayBuffer; kind: FileKind; password?: string }
  | { op: "crop"; pages: number[]; margins: { top: number; right: number; bottom: number; left: number } }
  | { op: "resize"; pages: number[]; width: number; height: number }
  | { op: "metadata"; metadata: Partial<Metadata> }
  | { op: "stamp"; pages: number[]; stamps: StampSpec[]; label: string }
  | { op: "compress-images"; maxDpi: number; quality: number }
  | { op: "annot-add"; page: number; spec: AnnotSpec }
  /** Several markups at once (one undo step), e.g. a Tool Chest tool. */
  | { op: "annot-add-many"; page: number; specs: AnnotSpec[]; label?: string }
  /** Markups on any pages, one undo step. */
  | { op: "annot-add-batch"; items: { page: number; spec: AnnotSpec }[]; label: string }
  /** Several measurements at once (e.g. counts from Visual Search), one undo step. */
  | { op: "measure-batch"; items: Omit<Extract<EditOp, { op: "measure" }>, "op">[]; label: string }
  | { op: "annot-update"; page: number; id: number; spec: Partial<AnnotSpec>; move?: { dx: number; dy: number } }
  | { op: "annot-order"; page: number; id: number; to: "front" | "back" }
  | { op: "annot-update-many"; items: { page: number; id: number; spec: Partial<AnnotSpec>; move?: { dx: number; dy: number } }[] }
  | { op: "annot-order-many"; items: { page: number; id: number }[]; to: "front" | "back" }
  | { op: "annot-delete"; items: { page: number; id: number }[] }
  /** Turn markups clockwise by `degrees` (several together turn about their shared centre). */
  | { op: "annot-rotate"; items: { page: number; id: number }[]; degrees: number }
  | { op: "annot-import"; items: XfdfAnnot[] }
  | { op: "flatten"; annotations: boolean; forms: boolean; /** Keep a copy so Unflatten can restore it (default true). */ recoverable?: boolean }
  | { op: "unflatten" }
  | { op: "field-set"; page: number; id: number; value: string }
  | { op: "field-add"; page: number; field: FieldSpec }
  | { op: "field-update"; page: number; id: number; field: Partial<FieldSpec> }
  | { op: "field-delete"; page: number; id: number }
  | { op: "form-fill"; values: Record<string, string> }
  | { op: "form-reset" }
  | { op: "redact-mark"; search: RedactSearch }
  | { op: "redact-apply"; blackBoxes: boolean }
  | { op: "sanitize"; options: SanitizeOptions }
  | { op: "text-replace"; page: number; run: TextRun; text: string }
  | { op: "text-block-replace"; page: number; block: TextBlock; text: string }
  | {
      op: "text-add";
      page: number;
      x: number;
      baseline: number;
      text: string;
      font: string;
      size: number;
      color: RGB;
      /** Write in an embedded font from the document (matched from existing text); standard fonts fill any gaps. */
      match?: { fontName?: string; family: "serif" | "sans" | "mono"; bold: boolean; italic: boolean };
    }
  | { op: "pdfa" }
  | { op: "a11y-basics"; lang: string; title: string }
  | { op: "link-add"; page: number; rect: { x: number; y: number; width: number; height: number }; uri: string | null; target: number | null }
  | { op: "link-delete"; page: number; index: number }
  | { op: "attachment-add"; name: string; mime: string; data: ArrayBuffer }
  | { op: "attachment-delete"; name: string }
  | { op: "layers"; visible: Record<number, boolean> }
  | { op: "layers-flatten" }
  | { op: "image-delete"; page: number; rect: { x: number; y: number; width: number; height: number } }
  | { op: "image-place"; page: number; rect: { x: number; y: number; width: number; height: number }; data: ArrayBuffer; opacity: number; replace?: { x: number; y: number; width: number; height: number } }
  | { op: "image-stamp"; pages: number[]; data: ArrayBuffer; imgWidth: number; imgHeight: number; scale: number; position: StampPosition; opacity: number }
  | { op: "detect-fields"; pages: number[] }
  | { op: "outline-set"; items: OutlineInput[] }
  | { op: "find-replace"; find: string; replace: string; matchCase: boolean; wholeWord: boolean; pages?: number[] }
  | { op: "ocr-text"; pages: { page: number; words: { text: string; x: number; y: number; width: number; height: number }[] }[] }
  | { op: "compare"; data: ArrayBuffer; password?: string; color: RGB }
  | { op: "set-scale"; pages: number[]; scale: PageScale | null }
  /** Add a viewport, or change or remove one (by its index on the page). */
  | { op: "viewport-add"; page: number; viewport: Viewport }
  /** Label pages (sheet number and name); null or "" leaves a plain page number. */
  | { op: "page-labels"; labels: (string | null)[] }
  | { op: "space-add"; page: number; space: Space }
  | { op: "space-update"; page: number; index: number; space: Space }
  | { op: "space-delete"; page: number; index: number }
  /** A live legend of the page's markups, top-left at a point. */
  | { op: "legend-add"; page: number; at: Pt; title: string }
  /** Change a legend's title and options; `at` moves its top-left corner (a resize). */
  | { op: "legend-update"; page: number; id: number; title: string; options: LegendOptions; at?: Pt }
  /** Link every mention of a sheet number to that sheet (in this file, or in another file of a set beside it). */
  | { op: "link-sheets"; sheets: { page: number; number: string }[]; external?: { number: string; file: string; page: number }[] }
  /** Replace pages with a new revision's, keeping their markups, scale and viewports. */
  | { op: "slip-sheet"; data: ArrayBuffer; pairs: { target: number; source: number }[] }
  | { op: "viewport-update"; page: number; index: number; viewport: Viewport }
  | { op: "viewport-delete"; page: number; index: number }
  /** A measurement's label: {value} stands for the calculated value. */
  | { op: "measure-label"; page: number; id: number; template: string; format?: LabelFormat }
  | { op: "measure"; page: number; kind: "distance" | "perimeter" | "area" | "volume" | "count" | "angle" | "radius" | "diameter" | "arc"; points: Pt[]; label: string; color: RGB; width: number; author?: string; value?: number; unit?: string; depth?: number; slope?: number; slopeText?: string; subject?: string; cost?: number; template?: string; format?: LabelFormat }
  /** Depth (area → volume) and slope of a measurement; null removes. */
  | { op: "measure-props"; page: number; id: number; depth: number | null; slope: number | null; slopeText: string | null }
  /** Cut a hole out of an area measurement. */
  | { op: "measure-cutout"; page: number; id: number; points: Pt[] }
  /** Put measurements in a takeoff item (their subject) and set its unit cost; null clears. */
  /** Measure the same shape as another kind (area ⇄ perimeter ⇄ length), keeping its type, colour, price and label name. */
  | { op: "measure-kind"; page: number; id: number; kind: "area" | "perimeter" | "distance" }
  | { op: "measure-meta"; items: { page: number; id: number }[]; subject?: string | null; cost?: number | null; color?: RGB }

/** A line of existing text, with the style needed to rewrite it. */
export interface TextRun {
  text: string;
  rect: { x: number; y: number; width: number; height: number };
  x: number;
  baseline: number;
  size: number;
  family: "serif" | "sans" | "mono";
  bold: boolean;
  italic: boolean;
  color: [number, number, number];
  horizontal: boolean;
  /** The embedded font's name, to reuse it when writing. */
  fontName?: string;
}

/** A paragraph of page text, for editing as a whole. */
export interface TextBlock {
  text: string;
  rect: { x: number; y: number; width: number; height: number };
  /** Each line's box (text inside them is replaced). */
  lines: { x: number; y: number; width: number; height: number }[];
  x: number;
  firstBaseline: number;
  lineGap: number;
  size: number;
  color: [number, number, number];
  family: "serif" | "sans" | "mono";
  bold: boolean;
  italic: boolean;
  fontName: string;
  /** Font name without the subset prefix, for showing. */
  displayFont: string;
  align: "left" | "center" | "right" | "justify";
  /** More than one font, size or colour (they become the main style). */
  mixedStyles: boolean;
  horizontal: boolean;
  /** Recognized (OCR) text, invisible over a scan: editing it paints over the scanned words. */
  ocr?: boolean;
  /** Horizontal scale of the letters, when recognized text is narrower than the font (1 = normal). */
  stretch?: number;
  /** The colour behind the text (paper, or a coloured band), so the editor can sit on the page unseen. */
  backdrop?: [number, number, number];
}

export interface StructLine {
  x: number;
  y: number;
  width: number;
  height: number;
  runs: { text: string; size: number; bold: boolean; italic: boolean; color: [number, number, number]; family: string }[];
  cells: { x: number; text: string }[];
}

export interface PageStructure {
  width: number;
  height: number;
  blocks: (
    | { kind: "text"; x: number; y: number; lines: StructLine[] }
    | { kind: "image"; x: number; y: number; width: number; height: number; png: ArrayBuffer }
  )[];
}

export interface OutlineInput {
  title: string;
  page: number;
  children: OutlineInput[];
}

export interface LinkData {
  rect: { x: number; y: number; width: number; height: number };
  uri: string;
  /** Target page for links inside the document. */
  page: number | null;
}

export interface LayerInfo {
  index: number;
  name: string;
  visible: boolean;
}

export interface ImageInfo {
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CheckReport {
  pdfa: { ok: boolean; text: string }[];
  a11y: { ok: boolean; text: string }[];
}

export interface MeasureItem {
  page: number;
  kind: string;
  value: number;
  unit: string;
  label: string;
}

export interface PdfaReport {
  fixed: string[];
  problems: string[];
}

export type FieldKind = "text" | "checkbox" | "radio" | "combo" | "list" | "signature" | "button" | "date";

export interface WidgetData {
  id: number;
  page: number;
  kind: FieldKind;
  name: string;
  label: string;
  rect: { x: number; y: number; width: number; height: number };
  value: string;
  options: string[];
  readOnly: boolean;
  multiline: boolean;
  password: boolean;
  maxLen: number;
  /** Export value when a checkbox/radio is on. */
  onState: string;
  /** 0 = auto size. */
  fontSize: number;
  /** Date format when the field is a date (e.g. "mm/dd/yyyy"). */
  dateFormat?: string;
  /** Signature fields: already holds a digital signature. */
  signed?: boolean;
  required?: boolean;
  calc?: CalcSpec;
  format?: FormatSpec;
  validate?: ValidateSpec;
  /** Push buttons. */
  caption?: string;
  action?: ButtonAction;
}

export interface FieldSpec {
  kind: FieldKind;
  rect: { x: number; y: number; width: number; height: number };
  name?: string;
  options?: string[];
  multiline?: boolean;
  fontSize?: number;
  required?: boolean;
  /** null removes it. */
  calc?: CalcSpec | null;
  format?: FormatSpec | null;
  validate?: ValidateSpec | null;
  /** Push buttons. */
  caption?: string;
  action?: ButtonAction;
}

export interface RedactSearch {
  terms: string[];
  /** Named patterns: email, phone, ssn, card, date, url. */
  patterns: string[];
  regex?: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  pages?: number[];
  label?: string;
}

export interface SanitizeOptions {
  metadata: boolean;
  javascript: boolean;
  attachments: boolean;
  comments: boolean;
  hiddenLayers: boolean;
  thumbnails: boolean;
}

/** An annotation in raw PDF coordinates (bottom-left origin), as XFDF stores it. */
export interface XfdfAnnot {
  page: number;
  type: string;
  rect: number[];
  color?: RGB;
  interior?: RGB;
  opacity?: number;
  width?: number;
  contents?: string;
  author?: string;
  date?: string;
  quads?: number[];
  vertices?: number[];
  ink?: number[][];
  line?: number[];
  lineEnds?: [string, string];
  icon?: string;
  cloudy?: boolean;
  fontSize?: number;
}

export interface SaveOptions {
  /** Remove unused objects and compact the file. */
  garbage?: boolean;
  /** Pack objects into compressed object streams (smaller files). */
  objectStreams?: boolean;
  subsetFonts?: boolean;
  /** Treat this as saving the document (clears unsaved changes). Default true. */
  markSaved?: boolean;
  encryption?:
    | { mode: "keep" }
    | { mode: "remove" }
    | { mode: "set"; userPassword: string; ownerPassword: string; permissions: Permission[] };
}

export type Permission = "print" | "print-hq" | "copy" | "edit" | "annotate" | "form" | "accessibility" | "assemble";

export interface SignPrepareArgs {
  page: number;
  widgetId: number;
  /** Signing time, as milliseconds since 1970. */
  date: number;
  name?: string;
  reason?: string;
  location?: string;
  contactInfo?: string;
  /** Lines of text for the field's visible appearance. */
  lines: string[];
}

export interface SignatureInfo {
  field: string;
  page: number;
  filter: string;
  subFilter: string;
  name: string | null;
  reason: string | null;
  location: string | null;
  contactInfo: string | null;
  /** PDF date string (D:YYYYMMDD…). */
  date: string | null;
  byteRange: number[];
  /** The CMS / PKCS #7 signature value. */
  contents: ArrayBuffer | null;
  /** The bytes the signature covers, from the file as opened. */
  signedData: ArrayBuffer | null;
  /** False when more was added to the file after this signature. */
  coversWholeFile: boolean;
  fileLength: number;
}

/** One logged edit (opaque to the page; stored by autosave). */
export interface HistoryEntry {
  op: EditOp | { op: "subset-fonts" };
  time: number;
  label: string;
}

export interface EngineCalls {
  open: { args: { data: ArrayBuffer; kind: FileKind; dirty?: boolean; replay?: { log: HistoryEntry[]; pos: number; savedLog: number | null } }; result: OpenResult };
  /** Edits since the file was opened, from index `since`, for autosave. */
  "history-log": { args: { since: number }; result: { from: number; entries: HistoryEntry[]; length: number; pos: number; savedLog: number | null; baseVersion: number } };
  /** The file the edit log starts from. */
  "base-bytes": { args: Record<string, never>; result: { bytes: ArrayBuffer; version: number } | null };
  /** Build a new PDF from one or more images. */
  "open-images": { args: { images: ArrayBuffer[] }; result: OpenResult };
  unlock: { args: { password: string }; result: OpenResult };
  /** Draw a page; with `clip` (page-relative points), only that area. */
  render: {
    args: {
      page: number;
      scale: number;
      clip?: { x: number; y: number; width: number; height: number };
      bitmap?: boolean;
      cache?: boolean;
      /** Leave these markups (and their labels) out: they're being dragged. */
      skip?: number[];
      /** Draw only these markups (and their labels), on clear pixels. */
      only?: number[];
    };
    result: RenderResult;
  };
  /** Grey renders of several areas of a page (page-relative points), without markups: for visual search. */
  "render-clips": { args: { page: number; scale: number; clips: { x: number; y: number; width: number; height: number }[] }; result: GreyClip[] };
  text: { args: { page: number }; result: TextLine[] };
  search: { args: { page: number; query: string; matchCase?: boolean; wholeWord?: boolean }; result: SearchHit[] };
  links: { args: { page: number }; result: LinkData[] };
  check: { args: Record<string, never>; result: CheckReport };
  measurements: { args: Record<string, never>; result: MeasureItem[] };
  "html-to-pdf": { args: { html: string }; result: ArrayBuffer };
  "compare-visual": { args: { data: ArrayBuffer; mode: "overlay" | "side-by-side" }; result: ArrayBuffer };
  /** Bytes of the document with a signature placeholder in the field (the document itself is unchanged). */
  "sign-prepare": { args: SignPrepareArgs; result: ArrayBuffer };
  signatures: { args: Record<string, never>; result: SignatureInfo[] };
  attachments: { args: Record<string, never>; result: { name: string; size: number; mime: string }[] };
  attachment: { args: { name: string }; result: ArrayBuffer };
  "layer-list": { args: Record<string, never>; result: LayerInfo[] };
  images: { args: { page: number }; result: ImageInfo[] };
  "image-png": { args: { page: number; index: number }; result: ArrayBuffer };
  edit: { args: EditOp; result: DocumentInfo & { createdId?: number; count?: number; report?: unknown } };
  undo: { args: Record<string, never>; result: DocumentInfo };
  redo: { args: Record<string, never>; result: DocumentInfo };
  save: { args: SaveOptions; result: { data: ArrayBuffer; info: DocumentInfo } };
  /** Copy page groups into new PDFs (split / extract). */
  extract: { args: { groups: number[][] }; result: ArrayBuffer[] };
  /** A copy of some pages made for printing: what's on screen baked into the page, as a PDF or as images. */
  "print-prepare": {
    args: { pages: number[]; markup: boolean; as: "pdf" | "images" };
    result: { pdf?: ArrayBuffer; images?: ArrayBuffer[]; sizes: { width: number; height: number }[] };
  };
  "export-images": { args: { pages: number[]; dpi: number; format: "png" | "jpeg"; quality: number; gray?: boolean }; result: ArrayBuffer[] };
  annots: { args: { page: number }; result: AnnotData[] };
  "all-annots": { args: Record<string, never>; result: AnnotData[] };
  "detect-sheets": { args: Record<string, never>; result: { number: string | null; title: string | null }[] };
  "text-quads": { args: { page: number; from: Pt; to: Pt }; result: number[][] };
  /** The rows a legend lists (without `id`: a new legend on the page). */
  "legend-rows": { args: { page: number; id?: number }; result: LegendRow[] };
  "export-annots": { args: Record<string, never>; result: XfdfAnnot[] };
  widgets: { args: { page: number }; result: WidgetData[] };
  "text-block-at": { args: { page: number; x: number; y: number }; result: TextBlock | null };
  /** Line work on a page, for snapping while drawing and measuring. */
  /**
   * Line work for snapping: the page's own drawing (left out when the caller already has
   * it, as `have` = the `version` it came with) and its markups.
   */
  "page-geometry": { args: { page: number; have?: number }; result: { version: number; content?: PageLines; marks: PageLines } };
  "page-scan-lines": { args: { page: number }; result: { segments: number[]; points: number[] } };
  "font-file": { args: { page: number; name: string }; result: ArrayBuffer | null };
  "text-at": { args: { page: number; x: number; y: number }; result: TextRun | null };
  structure: { args: { pages: number[]; images: boolean }; result: PageStructure[] };
  "plain-text": { args: { pages: number[]; format: "text" | "html" }; result: string[] };
  /** Lay out HTML, text, Office or e-book data into a new PDF and open it. */
  /** Draw PowerPoint slides (read in the page) as a new PDF. */
  "open-slides": { args: { deck: SlideDeck; images: ArrayBuffer[] }; result: OpenResult };
  "open-reflow": { args: { data: ArrayBuffer; mime: string; width?: number; height?: number; decorations?: PageDecorations }; result: OpenResult };
  "page-has-text": { args: { pages: number[] }; result: boolean[] };
  "form-data": { args: Record<string, never>; result: { name: string; kind: FieldKind; value: string; page: number }[] };
  close: { args: Record<string, never>; result: null };
}

export type CallName = keyof EngineCalls;

export interface Request<K extends CallName = CallName> {
  id: number;
  call: K;
  args: EngineCalls[K]["args"];
}

export type Response =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string };

/** Sent once by the worker when MuPDF has finished loading. */
export interface ReadyMessage {
  ready: true;
}
