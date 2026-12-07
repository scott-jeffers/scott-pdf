// Messages shared by the UI thread and the engine worker.
// Every request carries an id; the worker answers with the same id.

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

export interface DocumentInfo {
  pageCount: number;
  pages: PageSize[];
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

export interface RenderResult {
  page: number;
  width: number;
  height: number;
  /** RGBA pixels, transferred (not copied) from the worker. */
  pixels: ArrayBuffer;
}

export type FileKind = "pdf" | "image";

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
  | { op: "compress-images"; maxDpi: number; quality: number };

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

export interface EngineCalls {
  open: { args: { data: ArrayBuffer; kind: FileKind }; result: OpenResult };
  /** Build a new PDF from one or more images. */
  "open-images": { args: { images: ArrayBuffer[] }; result: OpenResult };
  unlock: { args: { password: string }; result: OpenResult };
  render: { args: { page: number; scale: number }; result: RenderResult };
  text: { args: { page: number }; result: TextLine[] };
  search: { args: { page: number; query: string }; result: SearchHit[] };
  edit: { args: EditOp; result: DocumentInfo };
  undo: { args: Record<string, never>; result: DocumentInfo };
  redo: { args: Record<string, never>; result: DocumentInfo };
  save: { args: SaveOptions; result: { data: ArrayBuffer; info: DocumentInfo } };
  /** Copy page groups into new PDFs (split / extract). */
  extract: { args: { groups: number[][] }; result: ArrayBuffer[] };
  "export-images": { args: { pages: number[]; dpi: number; format: "png" | "jpeg"; quality: number }; result: ArrayBuffer[] };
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
