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

export interface DocumentInfo {
  pageCount: number;
  pages: PageSize[];
  title: string | null;
  author: string | null;
  outline: OutlineEntry[];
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

export interface EngineCalls {
  open: { args: { data: ArrayBuffer }; result: OpenResult };
  unlock: { args: { password: string }; result: OpenResult };
  render: { args: { page: number; scale: number }; result: RenderResult };
  text: { args: { page: number }; result: TextLine[] };
  search: { args: { page: number; query: string }; result: SearchHit[] };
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
