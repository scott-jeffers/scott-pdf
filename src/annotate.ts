// Markup: drawing, selecting, moving and editing annotations on the pages.
// Everything is saved as standard PDF annotations, so other PDF apps show it.

import type { Engine } from "./engine/client";
import type { AnnotData, AnnotSpec, ButtonAction, DocumentInfo, EditOp, FieldKind, Pt, RGB, Space, Viewport } from "./engine/protocol";
import { imageSize } from "./sign";
import { openForm, showField } from "./dialog";
import { Snapper, snapMarker, type SnapKind } from "./snap";
import { show, type Viewer } from "./viewer";
import type { LabelFormat, MeasureKind } from "./engine/measurefmt";
import { textWidth, type LabelLayout } from "./engine/measurelabel";
import { calloutUpDown, calloutWidth, leadTo, placeCallout, type Box } from "./callout";
import { legendGhost } from "./legendedit";
import type { LegendRow } from "./engine/legendlayout";
import { arrowHeadPoints, dimensionShape, readableLine, squareField, stampFit } from "./shapes";

export type ToolId =
  | "select" | "highlight" | "underline" | "strikeout" | "squiggly" | "note" | "text"
  | "line" | "arrow" | "rect" | "ellipse" | "polygon" | "polyline" | "cloud" | "ink" | "highlighter" | "stamp"
  | "redact" | "sign" | "initials" | "field-text" | "field-check" | "field-radio" | "field-combo" | "field-sig" | "field-button"
  | "m-scale" | "m-distance" | "m-perimeter" | "m-area" | "m-count" | "m-angle" | "m-radius" | "m-diameter" | "m-arc" | "m-volume" | "m-cutout" | "m-viewport" | "m-fill" | "m-space" | "legend" | "chest" | "vsearch" | "seal" | "edit-text" | "add-text"
  | "callout" | "link" | "edit-image" | "field-date" | "field-list" | "snapshot";

export interface Style {
  color: RGB;
  fill: RGB | null;
  opacity: number;
  width: number;
  fontSize: number;
  stamp: string;
  /** Text tools: standard font family and style, e.g. "serif-b" (Times Bold). */
  family?: FontChoice;
  /** Add text: write in a font matched from the document's own text. */
  match?: FontMatch | null;
  /** Lines and borders: solid, dashed, dotted or dash-dot. */
  dash?: DashStyle;
  /** Lines, arrows and polylines: the start and end shapes (PDF line ending names). */
  ends?: [string, string];
}

export type DashStyle = "solid" | "dashed" | "dotted" | "dashdot";

/** A dash pattern in points for a line of a given width (null: solid). */
export function dashPattern(style: DashStyle | undefined, width: number): number[] | null {
  const w = Math.max(width, 1);
  if (style === "dashed") return [4 * w, 3 * w];
  if (style === "dotted") return [w, 2 * w];
  if (style === "dashdot") return [5 * w, 2 * w, w, 2 * w];
  return null;
}

/** Which dash style a pattern looks like (for showing a selected markup's style). */
export function dashStyleOf(dash: number[] | undefined, width: number): DashStyle {
  if (!dash?.length) return "solid";
  if (dash.length >= 4) return "dashdot";
  return dash[0] <= Math.max(width, 1) * 1.5 ? "dotted" : "dashed";
}

export type FontChoice = "sans" | "sans-b" | "sans-i" | "sans-bi" | "serif" | "serif-b" | "serif-i" | "serif-bi" | "mono" | "mono-b" | "mono-i" | "mono-bi";

export interface FontMatch {
  fontName: string;
  display: string;
  family: "serif" | "sans" | "mono";
  bold: boolean;
  italic: boolean;
}

/** Split a font choice into family, bold and italic. */
export function fontParts(c: FontChoice | undefined): { family: "serif" | "sans" | "mono"; bold: boolean; italic: boolean } {
  const [family, v = ""] = (c ?? "sans").split("-") as ["serif" | "sans" | "mono", string?];
  return { family, bold: v.includes("b"), italic: v.includes("i") };
}

/** The text-box (FreeText) font for a choice: every PDF app has these three. */
export function boxFont(c: FontChoice | undefined): string {
  const f = fontParts(c).family;
  return f === "serif" ? "TiRo" : f === "mono" ? "Cour" : "Helv";
}

export interface AnnotatorHost {
  edit(op: EditOp): Promise<(DocumentInfo & { createdId?: number }) | null>;
  /** Ask for a signature or initials image (PNG), or null if cancelled. */
  signature(kind: "signature" | "initials"): Promise<ArrayBuffer | null>;
  /** Finish a measurement drawn on a page. */
  /** `label`: the label's template and format (copies keep the original's); else the tool's defaults. */
  measure(page: number, kind: MeasureKind | "calibrate", points: Pt[], style: Style, label?: { template: string; format?: LabelFormat }): Promise<void>;
  /** A length typed while drawing, in points, or null if it doesn't read as one. */
  parseLength(page: number, text: string, at?: Pt): number | null;
  /** Viewports on a page, drawn as labelled frames while marking up. */
  viewports(page: number): Viewport[];
  /** Spaces on a page, drawn as named outlines while marking up. */
  spaces(page: number): Space[];
  /** A space was outlined: ask for its name. */
  addSpace(page: number, points: Pt[]): void;
  /** Place a legend with its top-left corner here. */
  addLegend(page: number, at: Pt): void;
  /** Dynamic Fill: measure the closed area around a point. */
  fill(page: number, at: Pt, style: Style, join?: boolean): Promise<void>;
  /** Place the Tool Chest tool being used. */
  placeChest(page: number, at: Pt): void;
  /** Sign & seal: a box for a seal and a digital signature was drawn. */
  signAndSeal(page: number, rect: { x: number; y: number; width: number; height: number }): void;
  /** Visual search: the symbol to look for was boxed. */
  visualSearch(page: number, rect: { x: number; y: number; width: number; height: number }): void;
  /** A viewport was drawn: ask for its name and scale. */
  addViewport(page: number, rect: { x: number; y: number; width: number; height: number }): void;
  /** A short message to the user. */
  notify(text: string): void;
  /** Edit the existing line of text at a point, or add new page text there. */
  editText(page: number, x: number, y: number, mode: "edit" | "add", style: Style): void;
  /** Copy part of a page as a picture. */
  snapshot(page: number, rect: { x: number; y: number; width: number; height: number }): void;
  /** Create a link over a rectangle. */
  addLink(page: number, rect: { x: number; y: number; width: number; height: number }): void;
  /** Select an image on the page for moving, resizing, replacing or deleting. */
  pickImage(page: number, x: number, y: number): void;
  /** A measurement's label as the finished one will show it (for previews while drawing). */
  measureLabel(page: number, kind: MeasureKind, points: Pt[]): LabelLayout;
  /** Change what a measurement's label shows and how. */
  editMeasureLabel(a: AnnotData): Promise<void>;
  /** Edit a legend: title, rows, columns, units, text size. */
  editLegend(a: AnnotData): Promise<void>;
  author(): string;
  onChange(): void;
  onToolChange(tool: ToolId, style: Style): void;
  /** The primary selected markup, and how many are selected in all. */
  onSelect(a: AnnotData | null, count?: number): void;
}

/** Tools that snap to the page's line work. */
const TWO_POINT = new Set<ToolId>(["callout", "line", "arrow", "m-scale", "m-distance", "m-radius", "m-diameter"]);
/** Text sizes a legend can be scaled between, in points. */
const LEGEND_MIN = 4;
const LEGEND_MAX = 48;
const SNAP_TOOLS = new Set<ToolId>(["line", "arrow", "rect", "ellipse", "polygon", "polyline", "cloud", "callout", "m-scale", "m-distance", "m-perimeter", "m-area", "m-count", "m-angle", "m-radius", "m-diameter", "m-arc", "m-volume", "m-cutout", "m-viewport", "m-space"]);

/** Tools drawn by clicking points one at a time. */
/** Drawing more of a finished open shape: the markup it updates, how many points it had, its look, and the tool to go back to. */
type Resume = { id: number; from: number; reversed: boolean; style: Style; back: ToolId };

const POLY_TOOLS = new Set<ToolId>(["m-space", "polygon", "polyline", "cloud", "m-perimeter", "m-area", "m-volume", "m-cutout", "m-angle", "m-arc"]);
/** Point-by-point tools that don't close into a shape. */
const OPEN_POLY = new Set<ToolId>(["polyline", "m-perimeter", "m-angle", "m-arc"]);

/** Markups that sit on text: drags pass through to select the text; a click selects them. */
const MARKUP_TYPES = new Set(["Highlight", "Underline", "StrikeOut", "Squiggly"]);

const MARKUP: Record<string, string> = { highlight: "Highlight", underline: "Underline", strikeout: "StrikeOut", squiggly: "Squiggly" };
const RECT_TYPES = new Set(["Square", "Circle", "FreeText", "Stamp"]);
/** Tools that switch back to Select after placing one item. */
const FIELD_KINDS: Partial<Record<ToolId, FieldKind>> = {
  "field-text": "text",
  "field-check": "checkbox",
  "field-radio": "radio",
  "field-combo": "combo",
  "field-sig": "signature",
  "field-date": "date",
  "field-list": "list",
  "field-button": "button",
};

const DEFAULTS: Record<ToolId, Style> = (() => {
  const base: Style = { color: [0.86, 0.15, 0.15], fill: null, opacity: 1, width: 2, fontSize: 14, stamp: "Approved" };
  const s = (o: Partial<Style>): Style => ({ ...base, ...o });
  return {
    select: s({}),
    highlight: s({ color: [1, 0.85, 0.1] }),
    highlighter: s({ color: [1, 0.85, 0.1], width: 12, opacity: 1 }),
    underline: s({ color: [0.1, 0.45, 0.9] }),
    strikeout: s({ color: [0.86, 0.15, 0.15] }),
    squiggly: s({ color: [0.1, 0.6, 0.3] }),
    note: s({ color: [1, 0.8, 0.1] }),
    text: s({ color: [0.1, 0.1, 0.1], width: 0 }),
    line: s({ ends: ["None", "None"] }),
    arrow: s({ ends: ["None", "OpenArrow"] }),
    rect: s({}),
    ellipse: s({}),
    polygon: s({}),
    polyline: s({ ends: ["None", "None"] }),
    cloud: s({}),
    ink: s({ color: [0.1, 0.3, 0.85] }),
    stamp: s({ color: [0.1, 0.5, 0.2] }),
    redact: s({ color: [0, 0, 0] }),
    sign: s({}),
    initials: s({}),
    "field-text": s({}),
    "field-check": s({}),
    "field-radio": s({}),
    "field-combo": s({}),
    "field-sig": s({}),
    "field-button": s({}),
    "m-scale": s({ color: [0.85, 0.1, 0.6] }),
    "m-distance": s({ color: [0.85, 0.1, 0.1], width: 1 }),
    "m-perimeter": s({ color: [0.1, 0.45, 0.9], width: 1.5 }),
    "m-area": s({ color: [0.1, 0.55, 0.3], width: 1.5 }),
    "m-count": s({ color: [0.9, 0.3, 0.1] }),
    "m-angle": s({ color: [0.55, 0.2, 0.75], width: 1 }),
    "m-radius": s({ color: [0.0, 0.5, 0.6], width: 1 }),
    "m-diameter": s({ color: [0.0, 0.5, 0.6], width: 1 }),
    "m-arc": s({ color: [0.85, 0.1, 0.1], width: 1 }),
    "m-volume": s({ color: [0.55, 0.35, 0.1], width: 1.5 }),
    "m-cutout": s({ color: [0.4, 0.4, 0.4], width: 1 }),
    "m-viewport": s({ color: [0.1, 0.45, 0.9], width: 1 }),
    "m-fill": s({ color: [0.1, 0.55, 0.3], width: 1.5 }),
    chest: s({}),
    "m-space": s({ color: [0.45, 0.3, 0.75], width: 1 }),
    legend: s({}),
    vsearch: s({ color: [0.1, 0.45, 0.9] }),
    seal: s({ color: [0.75, 0.1, 0.25] }),
    "edit-text": s({}),
    "add-text": s({ color: [0, 0, 0], fontSize: 11 }),
    callout: s({ color: [0.86, 0.15, 0.15], fontSize: 12 }),
    link: s({ color: [0.18, 0.44, 0.86] }),
    snapshot: s({ color: [0.18, 0.44, 0.86], width: 1 }),
    "edit-image": s({}),
    "field-date": s({}),
    "field-list": s({}),
  };
})();

const SVG = "http://www.w3.org/2000/svg";

/**
 * The point on a box's outline nearest `p`, snapping to a corner or the middle of a side
 * when within `snap` of one.
 */
function onBoxEdge(r: { x: number; y: number; width: number; height: number }, p: Pt, snap: number): { pt: Pt; kind: SnapKind } {
  const x0 = r.x, y0 = r.y, x1 = r.x + r.width, y1 = r.y + r.height;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const spots: [Pt, SnapKind][] = [
    [[x0, y0], "point"], [[x1, y0], "point"], [[x0, y1], "point"], [[x1, y1], "point"],
    [[cx, y0], "mid"], [[cx, y1], "mid"], [[x0, cy], "mid"], [[x1, cy], "mid"],
  ];
  let best: { pt: Pt; kind: SnapKind } | null = null;
  let bestD = snap;
  for (const [q, kind] of spots) {
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (d <= bestD) {
      bestD = d;
      best = { pt: q, kind };
    }
  }
  if (best) return best;
  // Otherwise the nearest point on the nearest side.
  const x = Math.min(Math.max(p[0], x0), x1);
  const y = Math.min(Math.max(p[1], y0), y1);
  const sides: Pt[] = [[x, y0], [x, y1], [x0, y], [x1, y]];
  let pt = sides[0];
  for (const q of sides) if (Math.hypot(q[0] - p[0], q[1] - p[1]) < Math.hypot(pt[0] - p[0], pt[1] - p[1])) pt = q;
  return { pt, kind: "none" };
}

export class Annotator {
  tool: ToolId = "select";
  private styles: Record<ToolId, Style> = loadStyles();
  private annots = new Map<number, AnnotData[]>();
  private layers = new Map<number, HTMLElement>();
  private selected: { page: number; id: number } | null = null;
  /** Other selected markups besides `selected` (multi-select), as "page:id". */
  private extra = new Set<string>();
  private gesture: Gesture | null = null;
  /** Text typed into a new callout, left showing until the callout itself is drawn. */
  private heldText: HTMLTextAreaElement | null = null;
  private poly: {
    page: number;
    pts: Pt[];
    svg: SVGSVGElement;
    /** Continuing a finished shape: the markup it updates, the look it keeps, and the tool to go back to. */
    resume?: Resume;
  } | null = null;
  /** Where the pointer last was while drawing point by point (snapped). */
  private polyCursor: Pt | null = null;
  /** The box for typing the next side's length. */
  private typed: HTMLInputElement | null = null;
  private lastPolyDown: { t: number; x: number; y: number } | null = null;

  readonly snapper: Snapper;
  private hover: { page: number; svg: SVGSVGElement } | null = null;
  /** Rows a new legend would list, per page, for its placement preview. */
  private ghostRows = new Map<number, LegendRow[] | "loading">();

  constructor(
    private engine: Engine,
    private viewer: Viewer,
    private pagesEl: HTMLElement,
    private host: AnnotatorHost,
  ) {
    this.snapper = new Snapper(engine);
    this.snapper.onScanReady = (page) => this.updateScanLines(page);
    pagesEl.addEventListener("pointermove", (e) => this.onHover(e));
    pagesEl.addEventListener("pointerleave", () => this.clearHover());
    // Fingers on the page: one draws; a second one means pan or pinch, so drawing stops.
    // Touch on a markup: a selected one drags straight away; any other drags after a
    // short hold. Otherwise the finger scrolls the page as usual.
    let grab: { t: number; selected: boolean } | null = null;
    pagesEl.addEventListener(
      "touchstart",
      (e) => {
        const box = (e.target as HTMLElement).closest(".annot-box");
        grab = e.touches.length === 1 && box ? { t: e.timeStamp, selected: box.classList.contains("selected") } : null;
      },
      { passive: true },
    );
    pagesEl.addEventListener(
      "touchmove",
      (e) => {
        if (grab && e.touches.length === 1 && (grab.selected || e.timeStamp - grab.t > 300)) e.preventDefault();
      },
      { passive: false },
    );
    // (The first finger down is the "primary" pointer; any other is a second finger.)
    pagesEl.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "touch" && !e.isPrimary) {
        this.cancelGesture?.();
        return;
      }
      this.onPointerDown(e);
    });
    pagesEl.addEventListener("click", (e) => this.onClick(e));
    pagesEl.addEventListener("dblclick", (e) => this.onDoubleClick(e));
    window.addEventListener("keydown", (e) => this.onKey(e), true);
    window.addEventListener("pointermove", (e) => (this.pointer = [e.clientX, e.clientY]), { passive: true });
  }

  /** A tool's current style (colour, line, fill…). */
  styleFor(tool: ToolId): Style {
    return { ...this.styles[tool] };
  }

  /** Use a tool with a saved style (a Tool Chest preset). */
  usePreset(tool: ToolId, style: Partial<Style>): void {
    this.select(null);
    Object.assign(this.styles[tool], style);
    saveStyles(this.styles);
    this.setTool(tool);
  }

  /** A new callout's box: one line of text at the callout style's size, the box it's typed into. */
  private calloutSize(): { width: number; height: number } {
    // The typing box has no padding above or below its lines, so it is as tall as the finished
    // callout, which fits its height to its lines (1.2 x the font size each).
    return { width: calloutWidth(0, this.styles.callout.fontSize, Infinity), height: this.styles.callout.fontSize * 1.2 + 2 };
  }

  get style(): Style {
    return this.styles[this.tool];
  }

  get selection(): AnnotData | null {
    if (!this.selected) return null;
    return this.annots.get(this.selected.page)?.find((a) => a.id === this.selected!.id) ?? null;
  }

  /** Snap a page point for the current tool. Alt turns snapping off for a moment; Shift locks angles. */
  private snapPt(page: number, p: Pt, e: { altKey: boolean; shiftKey: boolean }, from?: Pt, extra?: Pt[]): { pt: Pt; kind: SnapKind } {
    if (!SNAP_TOOLS.has(this.tool) || e.altKey) return { pt: p, kind: "none" };
    this.snapper.prepare(page);
    return this.snapper.snap(page, p, 9 / this.viewer.scale, { from, angle: e.shiftKey && !!from, extra });
  }

  private marker(pt: Pt, kind: SnapKind): string {
    return snapMarker(pt, kind, 4 / this.viewer.scale, this.snapper.lastFromScan);
  }

  /** Before drawing starts: show what the pointer would snap to. */
  private onHover(e: PointerEvent): void {
    // Text and Callout tools: an I-beam over a text box already there (a click edits it).
    if ((this.tool === "text" || this.tool === "callout") && !this.gesture && !this.typing) {
      const hit = this.viewer.pageFromPoint(e.clientX, e.clientY);
      this.pagesEl.classList.toggle("over-text", !!hit && !!this.textBoxAt(hit.page, hit.x, hit.y));
    } else this.pagesEl.classList.remove("over-text");
    if (this.tool === "legend" && !this.gesture && e.pointerType !== "touch") return this.legendHover(e);
    if (!SNAP_TOOLS.has(this.tool) || this.gesture || this.poly || e.pointerType === "touch") return this.clearHover();
    const hit = this.viewer.pageFromPoint(e.clientX, e.clientY);
    if (!hit) return this.clearHover();
    const s = this.snapPt(hit.page, [hit.x, hit.y], e);
    const svg = this.hoverLayer(hit.page);
    if (svg) svg.innerHTML = this.marker(s.pt, s.kind);
  }

  /** The hover layer on a page (made when the pointer moves onto it). */
  private hoverLayer(page: number): SVGSVGElement | null {
    if (!this.hover || this.hover.page !== page) {
      this.clearHover();
      const layer = this.viewer.pageLayer(page);
      if (!layer) return null;
      const size = this.viewer.document!.pages[page];
      const svg = document.createElementNS(SVG, "svg");
      svg.classList.add("draw-preview");
      svg.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
      svg.style.width = `${size.width}px`;
      svg.style.height = `${size.height}px`;
      layer.append(svg);
      this.hover = { page, svg };
    }
    return this.hover.svg;
  }

  /** Placing a legend: the legend as it will be, its top-left corner at the pointer. */
  private legendHover(e: PointerEvent): void {
    const hit = this.viewer.pageFromPoint(e.clientX, e.clientY);
    if (!hit) return this.clearHover();
    const svg = this.hoverLayer(hit.page);
    if (!svg) return;
    const rows = this.ghostRows.get(hit.page);
    if (rows === undefined) {
      this.ghostRows.set(hit.page, "loading");
      void this.engine.call("legend-rows", { page: hit.page }).then(
        (r) => this.ghostRows.set(hit.page, r),
        () => this.ghostRows.delete(hit.page),
      );
    }
    svg.innerHTML = rows === undefined || rows === "loading" ? "" : legendGhost(rows, hit.x, hit.y);
  }

  private clearHover(): void {
    this.hover?.svg.remove();
    this.hover = null;
  }

  /** The text markup (highlight, underline…) under a point, if any. */
  textMarkupAt(page: number, x: number, y: number): AnnotData | null {
    const list = this.annots.get(page) ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      const a = list[i];
      if (!MARKUP_TYPES.has(a.type) || a.replyTo !== null || !a.editable) continue;
      const hit = (a.quads ?? []).some((q) => {
        const xs = [q[0], q[2], q[4], q[6]];
        const ys = [q[1], q[3], q[5], q[7]];
        return x >= Math.min(...xs) && x <= Math.max(...xs) && y >= Math.min(...ys) && y <= Math.max(...ys);
      });
      if (hit) return a;
    }
    return null;
  }

  /** A plain click (no text dragged) on a highlight or underline selects it. */
  private onClick(e: MouseEvent): void {
    if (this.tool !== "select" || (e.target as HTMLElement).closest(".annot-box:not(.text-markup), .form-layer > *, .text-editor-box")) return;
    if (window.getSelection()?.toString()) return;
    const hit = this.viewer.pageFromPoint(e.clientX, e.clientY);
    if (!hit) return;
    const a = this.textMarkupAt(hit.page, hit.x, hit.y);
    if (!a) return;
    if (e.shiftKey || e.ctrlKey || e.metaKey) this.toggle({ page: a.page, id: a.id });
    else this.select({ page: a.page, id: a.id });
  }

  /** Every selected markup (the primary one last). */
  get selectedItems(): { page: number; id: number }[] {
    const out = [...this.extra].map((k) => {
      const [page, id] = k.split(":").map(Number);
      return { page, id };
    });
    if (this.selected) out.push(this.selected);
    return out;
  }

  get selections(): AnnotData[] {
    return this.selectedItems.map((t) => this.annots.get(t.page)?.find((a) => a.id === t.id)).filter((a): a is AnnotData => !!a);
  }

  isSelected(page: number, id: number): boolean {
    return (this.selected?.page === page && this.selected.id === id) || this.extra.has(`${page}:${id}`);
  }

  /** Add a markup to the selection, or take it out (Shift/Ctrl-click). */
  toggle(target: { page: number; id: number }): void {
    const key = `${target.page}:${target.id}`;
    const pages = new Set([target.page, ...this.selectedItems.map((t) => t.page)]);
    if (this.isSelected(target.page, target.id)) {
      if (this.extra.delete(key)) {
        /* removed an extra one */
      } else {
        const next = [...this.extra].pop();
        if (next) {
          this.extra.delete(next);
          const [page, id] = next.split(":").map(Number);
          this.selected = { page, id };
        } else this.selected = null;
      }
    } else {
      if (this.selected) this.extra.add(`${this.selected.page}:${this.selected.id}`);
      this.selected = target;
    }
    for (const p of pages) this.renderBoxes(p);
    this.host.onSelect(this.selection, this.selectedItems.length);
  }

  /** Select several markups at once (box selection, Select all). */
  selectMany(items: { page: number; id: number }[], add = false): void {
    const pages = new Set([...items.map((t) => t.page), ...this.selectedItems.map((t) => t.page)]);
    const all = add ? [...this.selectedItems, ...items.filter((t) => !this.isSelected(t.page, t.id))] : items;
    this.extra = new Set(all.slice(0, -1).map((t) => `${t.page}:${t.id}`));
    this.selected = all[all.length - 1] ?? null;
    for (const p of pages) this.renderBoxes(p);
    this.host.onSelect(this.selection, this.selectedItems.length);
  }

  /** Select every markup on a page. */
  /** A markup on a page that's been loaded. */
  find(page: number, id: number): AnnotData | undefined {
    return this.annots.get(page)?.find((a) => a.id === id);
  }

  selectAllOnPage(page: number): void {
    this.selectMany((this.annots.get(page) ?? []).filter((a) => a.replyTo === null && a.editable).map((a) => ({ page, id: a.id })));
  }

  /** Move the selected markups by an offset in points (arrow keys). */
  async nudge(dx: number, dy: number): Promise<void> {
    const items = this.selectedItems;
    if (!items.length) return;
    if (this.selections.some((a) => a.locked)) return this.host.notify("Locked markups don't move. Right-click to unlock.");
    await this.host.edit(items.length === 1 ? { op: "annot-update", ...items[0], spec: {}, move: { dx, dy } } : { op: "annot-update-many", items: items.map((t) => ({ ...t, spec: {}, move: { dx, dy } })) });
  }

  /**
   * Line up or space out the selected markups on the current page. A group
   * moves as one piece; locked markups stay where they are.
   */
  async arrange(how: "left" | "center" | "right" | "top" | "middle" | "bottom" | "across" | "down"): Promise<void> {
    const page = this.selected?.page;
    if (page === undefined) return;
    const units = new Map<string, { items: AnnotData[]; x0: number; y0: number; x1: number; y1: number }>();
    for (const a of this.selections) {
      if (a.page !== page || a.locked) continue;
      const k = a.group ?? `#${a.id}`;
      const u = units.get(k) ?? { items: [], x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      u.items.push(a);
      u.x0 = Math.min(u.x0, a.rect.x);
      u.y0 = Math.min(u.y0, a.rect.y);
      u.x1 = Math.max(u.x1, a.rect.x + a.rect.width);
      u.y1 = Math.max(u.y1, a.rect.y + a.rect.height);
      units.set(k, u);
    }
    const list = [...units.values()];
    if (list.length < 2) return this.host.notify("Select two or more markups (that aren't locked) to line up.");
    const X0 = Math.min(...list.map((u) => u.x0));
    const X1 = Math.max(...list.map((u) => u.x1));
    const Y0 = Math.min(...list.map((u) => u.y0));
    const Y1 = Math.max(...list.map((u) => u.y1));
    const moves = new Map<(typeof list)[number], { dx: number; dy: number }>();
    if (how === "across" || how === "down") {
      if (list.length < 3) return this.host.notify("Select three or more markups to space them evenly.");
      const h = how === "across";
      const sorted = [...list].sort((a, b) => (h ? a.x0 + a.x1 - b.x0 - b.x1 : a.y0 + a.y1 - b.y0 - b.y1));
      const size = (u: (typeof list)[number]) => (h ? u.x1 - u.x0 : u.y1 - u.y0);
      const first = sorted[0];
      const last = sorted[sorted.length - 1];
      const room = (h ? last.x1 - first.x0 : last.y1 - first.y0) - sorted.reduce((t, u) => t + size(u), 0);
      const gap = room / (sorted.length - 1);
      let at = h ? first.x0 : first.y0;
      for (const u of sorted) {
        const d = at - (h ? u.x0 : u.y0);
        moves.set(u, h ? { dx: d, dy: 0 } : { dx: 0, dy: d });
        at += size(u) + gap;
      }
    } else {
      for (const u of list) {
        const dx = how === "left" ? X0 - u.x0 : how === "right" ? X1 - u.x1 : how === "center" ? (X0 + X1) / 2 - (u.x0 + u.x1) / 2 : 0;
        const dy = how === "top" ? Y0 - u.y0 : how === "bottom" ? Y1 - u.y1 : how === "middle" ? (Y0 + Y1) / 2 - (u.y0 + u.y1) / 2 : 0;
        moves.set(u, { dx, dy });
      }
    }
    const items = [...moves].flatMap(([u, m]) => (Math.abs(m.dx) > 0.01 || Math.abs(m.dy) > 0.01 ? u.items.map((a) => ({ page, id: a.id, spec: {}, move: m })) : []));
    if (items.length) await this.host.edit({ op: "annot-update-many", items });
  }

  /** The signature image waiting to be placed by the Sign tools. */
  private pendingSignature: ArrayBuffer | null = null;

  async setTool(tool: ToolId): Promise<void> {
    this.cancelGesture?.();
    this.finishPoly(false);
    if (tool === "sign" || tool === "initials") {
      const png = await this.host.signature(tool === "sign" ? "signature" : "initials");
      if (!png) return;
      this.pendingSignature = png;
    }
    this.tool = tool;
    this.clearHover();
    // Scanned sheets are read for lines only once the pointer is on them.
    if (SNAP_TOOLS.has(tool)) for (const p of this.layers.keys()) this.snapper.prepare(p, false);
    this.updateScanLines();
    this.pagesEl.classList.toggle("drawing", tool !== "select");
    this.pagesEl.dataset.tool = tool;
    if (tool !== "select") this.select(null);
    this.host.onToolChange(tool, this.style);
  }

  /** Change the style of the current tool, and of the selected markup if any. */
  async setStyle(patch: Partial<Style>): Promise<void> {
    const sels = this.selections;
    if (sels.length && this.tool === "select") {
      const specFor = (sel: AnnotData) => {
        const spec: Partial<AnnotSpec> = {};
        if (patch.color) {
          if (sel.type === "FreeText") spec.textColor = patch.color;
          else spec.color = patch.color;
        }
        if (patch.fill !== undefined) spec.interior = patch.fill;
        if (patch.opacity !== undefined) spec.opacity = patch.opacity;
        if (patch.width !== undefined) {
          spec.borderWidth = patch.width;
          // Keep a dashed line's look at its new width.
          if (sel.dash?.length) spec.dash = dashPattern(dashStyleOf(sel.dash, sel.borderWidth), patch.width);
        }
        if (patch.dash !== undefined && sel.borderWidth > 0 && sel.type !== "FreeText" && !sel.cloudy) spec.dash = dashPattern(patch.dash, patch.width ?? sel.borderWidth) ?? [];
        if (patch.ends !== undefined && (sel.type === "Line" || sel.type === "PolyLine")) spec.lineEnds = patch.ends;
        if (patch.fontSize !== undefined && sel.type === "FreeText") spec.fontSize = patch.fontSize;
        if (patch.family !== undefined && sel.type === "FreeText") spec.font = boxFont(patch.family);
        return spec;
      };
      const items = sels.map((a) => ({ page: a.page, id: a.id, spec: specFor(a) })).filter((it) => Object.keys(it.spec).length);
      if (items.length === 1) await this.host.edit({ op: "annot-update", ...items[0] });
      else if (items.length) await this.host.edit({ op: "annot-update-many", items });
      return;
    }
    Object.assign(this.styles[this.tool], patch);
    saveStyles(this.styles);
  }

  // ---- Layers ---------------------------------------------------------------

  async pageShown(page: number, layer: HTMLElement): Promise<void> {
    this.layers.set(page, layer);
    await this.load(page);
  }

  pageHidden(page: number, layer: HTMLElement): void {
    this.layers.delete(page);
    this.annots.delete(page);
    layer.replaceChildren();
  }

  /** Re-read annotations for pages on screen (after an edit, undo, redo). */
  async reload(pages?: number[]): Promise<void> {
    const list = pages ?? [...this.layers.keys()];
    this.snapper.invalidate(pages);
    await Promise.all(list.filter((p) => this.layers.has(p)).map((p) => this.load(p)));
    for (const k of [...this.extra]) {
      const [page, id] = k.split(":").map(Number);
      const list = this.annots.get(page);
      if (list && !list.some((a) => a.id === id)) this.extra.delete(k);
    }
    if (this.selected && !this.selection) this.select(null);
    else this.host.onSelect(this.selection, this.selectedItems.length);
  }

  reset(): void {
    this.annots.clear();
    this.layers.clear();
    this.selected = null;
    this.finishPoly(false);
    this.host.onSelect(null);
  }

  private async load(page: number): Promise<void> {
    let list: AnnotData[];
    try {
      list = await this.engine.call("annots", { page });
    } catch {
      return;
    }
    const layer = this.layers.get(page);
    if (!layer) return;
    this.annots.set(page, list);
    this.ghostRows.delete(page);
    this.renderBoxes(page);
  }

  private renderBoxes(page: number): void {
    const layer = this.layers.get(page);
    if (!layer) return;
    const frag = document.createDocumentFragment();
    this.host.viewports(page).forEach((v, i) => {
      const el = document.createElement("div");
      el.className = "viewport-box";
      el.style.left = `${v.rect.x}px`;
      el.style.top = `${v.rect.y}px`;
      el.style.width = `${v.rect.width}px`;
      el.style.height = `${v.rect.height}px`;
      const tag = document.createElement("button");
      tag.type = "button";
      tag.className = "viewport-tag";
      tag.dataset.page = String(page);
      tag.dataset.index = String(i);
      tag.textContent = `${v.name} · ${v.scale.label}`;
      tag.title = "Viewport: measurements that start here use this scale. Click to change.";
      el.append(tag);
      frag.append(el);
    });
    const spaces = this.host.spaces(page);
    if (spaces.length) {
      const size = this.viewer.document!.pages[page];
      const svg = document.createElementNS(SVG, "svg");
      svg.classList.add("space-shapes");
      svg.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
      svg.style.width = `${size.width}px`;
      svg.style.height = `${size.height}px`;
      svg.innerHTML = spaces.map((sp) => `<polygon points="${sp.points.map((p) => p.join(",")).join(" ")}" fill="${css(sp.color)}" fill-opacity="0.07" stroke="${css(sp.color)}" stroke-width="1.2" stroke-dasharray="5 3"/>`).join("");
      frag.append(svg);
      spaces.forEach((sp, i) => {
        const tag = document.createElement("button");
        tag.type = "button";
        tag.className = "space-tag";
        tag.dataset.page = String(page);
        tag.dataset.index = String(i);
        // Top-left inside the outline, clear of measurement labels in the middle.
        tag.style.left = `${Math.min(...sp.points.map((p) => p[0])) + 4}px`;
        tag.style.top = `${Math.min(...sp.points.map((p) => p[1])) + 4}px`;
        tag.style.background = css(sp.color);
        tag.textContent = sp.name;
        tag.title = "Space: measurements inside it are totalled by space in the Takeoff tab. Click to rename.";
        frag.append(tag);
      });
    }
    for (const a of this.annots.get(page) ?? []) {
      if (a.replyTo !== null || !a.editable) continue;
      const box = document.createElement("div");
      box.className = (MARKUP_TYPES.has(a.type) ? "annot-box text-markup" : "annot-box") + (a.locked ? " locked" : "") + (a.group ? " grouped" : "");
      box.dataset.id = String(a.id);
      box.dataset.page = String(page);
      const pad = 2;
      box.style.left = `${a.rect.x - pad}px`;
      box.style.top = `${a.rect.y - pad}px`;
      box.style.width = `${a.rect.width + pad * 2}px`;
      box.style.height = `${a.rect.height + pad * 2}px`;
      box.title = [a.author, a.contents].filter(Boolean).join(": ") || markupName(a);
      if (this.isSelected(page, a.id)) {
        box.classList.add("selected");
        if (RECT_TYPES.has(a.type) && !this.extra.size && !a.locked) {
          // A callout's corners are on its text box, not around the arrow too.
          const t = a.textRect;
          for (const corner of ["nw", "ne", "sw", "se"]) {
            const h = document.createElement("span");
            h.className = `annot-handle ${corner}`;
            h.dataset.corner = corner;
            if (t) {
              h.style.right = h.style.bottom = "auto";
              h.style.left = `calc(${t.x - a.rect.x + pad + (corner.includes("e") ? t.width : 0)}px - 4px)`;
              h.style.top = `calc(${t.y - a.rect.y + pad + (corner.includes("s") ? t.height : 0)}px - 4px)`;
            }
            box.append(h);
          }
        }
        // Shapes made of points: a handle on each point to move it, and one in the
        // middle of each side to add a point there.
        const pts = this.editablePoints(a);
        if (pts && !this.extra.size && !a.locked) {
          const size = 11 / this.viewer.scale;
          const place = (h: HTMLElement, p: Pt, k: number) => {
            // The box starts `pad` before the markup's rect, so count from there.
            h.style.left = `${p[0] - a.rect.x + pad - (size * k) / 2}px`;
            h.style.top = `${p[1] - a.rect.y + pad - (size * k) / 2}px`;
            h.style.width = h.style.height = `${size * k}px`;
            h.style.borderWidth = `${1.5 / this.viewer.scale}px`;
          };
          const closed = a.type === "Polygon";
          const callout = a.type === "FreeText";
          // A callout's leader line keeps its shape: no points added, and the end on the box stays put.
          const sides = callout ? 0 : closed ? pts.length : pts.length - 1;
          for (let i = 0; i < sides; i++) {
            const q = pts[(i + 1) % pts.length];
            const m = document.createElement("span");
            m.className = "vertex-mid";
            m.dataset.mid = String(i);
            m.title = "Drag to add a point";
            place(m, [(pts[i][0] + q[0]) / 2, (pts[i][1] + q[1]) / 2], 0.75);
            box.append(m);
          }
          pts.forEach((p, i) => {
            const h = document.createElement("span");
            h.className = callout ? "vertex-handle callout-handle" : "vertex-handle";
            h.dataset.v = String(i);
            h.title = callout
              ? i === 0
                ? "Drag to move the arrow's tip"
                : i === pts.length - 1
                  ? "Drag to move where the arrow meets the box (snaps to corners and the middle of each side)"
                  : "Drag to move the arrow's bend"
              : "Drag to move this point · right-click (or hold) to delete it";
            place(h, p, 1);
            box.append(h);
          });
        }
      }
      frag.append(box);
    }
    const scan = this.scanLinesSvg(page);
    if (scan) frag.prepend(scan);
    layer.replaceChildren(frag);
  }

  /** The lines found in a page's scan, drawn faintly, when they're asked to be shown. */
  private scanLinesSvg(page: number): SVGSVGElement | null {
    if (!SNAP_TOOLS.has(this.tool) || !this.snapper.enabled || !this.snapper.settings.scans || !this.snapper.settings.showScans) return null;
    const segs = this.snapper.scanSegments(page);
    const size = this.viewer.document?.pages[page];
    if (!segs || !size) return null;
    const svg = document.createElementNS(SVG, "svg");
    svg.classList.add("draw-preview", "scan-lines");
    svg.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
    svg.style.width = `${size.width}px`;
    svg.style.height = `${size.height}px`;
    let d = "";
    for (let i = 0; i < segs.length; i += 4) d += `M${segs[i].toFixed(1)} ${segs[i + 1].toFixed(1)}L${segs[i + 2].toFixed(1)} ${segs[i + 3].toFixed(1)}`;
    svg.innerHTML = `<path d="${d}" fill="none" stroke="#0ea5e9" stroke-opacity="0.75" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
    return svg;
  }

  /** Show, refresh or hide the scanned lines on pages on screen (or one page). */
  updateScanLines(page?: number): void {
    for (const p of page === undefined ? [...this.layers.keys()] : [page]) {
      const layer = this.layers.get(p);
      if (!layer) continue;
      const old = layer.querySelector(":scope > svg.scan-lines");
      const svg = this.scanLinesSvg(p);
      if (svg && old) old.replaceWith(svg);
      else if (svg) layer.prepend(svg);
      else old?.remove();
    }
  }

  select(target: { page: number; id: number } | null): void {
    const pages = new Set(this.selectedItems.map((t) => t.page));
    this.extra.clear();
    this.selected = target;
    if (target) {
      pages.add(target.page);
      // A grouped markup brings the rest of its group.
      const g = this.find(target.page, target.id)?.group;
      if (g) for (const a of this.annots.get(target.page) ?? []) if (a.group === g && a.id !== target.id) this.extra.add(`${target.page}:${a.id}`);
    }
    for (const p of pages) this.renderBoxes(p);
    this.host.onSelect(this.selection, this.selectedItems.length);
  }

  /** Select a markup that may be on a page not yet on screen. */
  async reveal(page: number, id: number): Promise<void> {
    this.setTool("select");
    this.viewer.goTo(page);
    const a = (this.annots.get(page) ?? (await this.engine.call("annots", { page }))).find((x) => x.id === id);
    if (a) {
      const scroller = this.pagesEl.parentElement!;
      const pageEl = this.pagesEl.querySelector<HTMLElement>(`.page[data-index="${page}"]`)!;
      scroller.scrollTop = pageEl.offsetTop + a.rect.y * this.viewer.scale - scroller.clientHeight / 3;
    }
    this.selected = { page, id };
    this.renderBoxes(page);
    this.host.onSelect(this.selection, 1);
  }

  /** Highlight, underline, strike out or redact the text between two points (from the right-click menu). */
  async markText(page: number, from: Pt, to: Pt, kind: "highlight" | "underline" | "strikeout" | "squiggly" | "redact", comment = false): Promise<boolean> {
    const quads = await this.engine.call("text-quads", { page, from, to });
    if (!quads.length) return false;
    if (kind === "redact") {
      await this.create(page, { type: "Redact", quads });
    } else {
      const st = this.styles[kind];
      // With `comment`, the comment box opens straight away.
      await this.create(page, { type: MARKUP[kind], quads, color: st.color, opacity: st.opacity }, comment);
    }
    return true;
  }

  /** Add a sticky note at a point and open it for typing. */
  async addNote(page: number, x: number, y: number): Promise<void> {
    await this.create(page, { type: "Text", rect: { x: x - 10, y: y - 10, width: 20, height: 20 }, icon: "Comment" }, true);
  }

  /** Copy a markup, offset a little, and select the copy. */
  async duplicate(a: AnnotData): Promise<void> {
    const spec: AnnotSpec = { ...specOf(a, 12, 12), author: this.host.author() || undefined };
    const info = await this.host.edit({ op: "annot-add", page: a.page, spec });
    if (info?.createdId !== undefined) {
      await this.reload([a.page]);
      this.select({ page: a.page, id: info.createdId });
    }
  }

  /** Copy the selected markups (Ctrl+C), or cut them (Ctrl+X). False if nothing could be copied. */
  copySelection(cut = false): boolean {
    const clip = this.clipOf(this.selections);
    if (!clip) return false;
    markupClip = clip;
    const n = clip.specs.length + clip.measures.length;
    if (cut) void this.deleteSelected();
    else this.host.notify(`Copied ${n === 1 ? "1 markup" : `${n} markups`}. Ctrl+V pastes at the pointer, Ctrl+Shift+V in the same place.`);
    return true;
  }

  get canPaste(): boolean {
    return !!markupClip;
  }

  /**
   * Paste copied markups: at the pointer when it's over a page, otherwise just below
   * and right of where they were copied. In place (Ctrl+Shift+V): same spot, on this page.
   */
  async paste(inPlace = false, target?: { page: number; x: number; y: number }): Promise<void> {
    const c = markupClip;
    if (!c) return;
    const hit = target ?? (!inPlace && this.pointer ? this.viewer.pageFromPoint(this.pointer[0], this.pointer[1]) : null);
    let page: number;
    let at: Pt;
    if (hit) {
      page = hit.page;
      at = [hit.x, hit.y];
    } else {
      page = this.viewer.currentPage;
      at = c.center;
      if (!inPlace && page === c.page) {
        c.pastes++;
        at = [c.center[0] + 12 * c.pastes, c.center[1] + 12 * c.pastes];
      }
    }
    await this.place(c, page, at, inPlace ? "Paste in place" : "Paste");
  }

  /** Copy the selected markups beside themselves (Ctrl+D). */
  async duplicateSelection(): Promise<void> {
    const c = this.clipOf(this.selections);
    if (!c) return;
    await this.place(c, c.page, [c.center[0] + 12, c.center[1] + 12], "Duplicate");
  }

  private clipOf(list: AnnotData[]): MarkupClip | null {
    // Measurement labels come back with their measurement; image stamps can't be rebuilt from here.
    const usable = list.filter((a) => a.editable && a.replyTo === null && !(a.type === "Stamp" && !a.icon) && (!a.measure || a.line || a.vertices));
    if (usable.length < list.filter((a) => a.replyTo === null).length) this.host.notify(usable.length ? "Some markups (like picture stamps and signatures) can't be copied, so they were left out." : "That markup can't be copied.");
    if (!usable.length) return null;
    const x0 = Math.min(...usable.map((a) => a.rect.x));
    const y0 = Math.min(...usable.map((a) => a.rect.y));
    const x1 = Math.max(...usable.map((a) => a.rect.x + a.rect.width));
    const y1 = Math.max(...usable.map((a) => a.rect.y + a.rect.height));
    const center: Pt = [(x0 + x1) / 2, (y0 + y1) / 2];
    const rel = (p: Pt): Pt => [p[0] - center[0], p[1] - center[1]];
    const specs: AnnotSpec[] = [];
    const measures: MarkupClip["measures"] = [];
    for (const a of usable) {
      if (a.measure) {
        measures.push({ kind: a.measure.kind as MeasureKind, pts: (a.line ? [...a.line] : a.vertices!).map(rel), color: a.color, width: a.borderWidth || 1, label: a.measure.format ? { template: a.measure.template, format: a.measure.format } : undefined });
      } else {
        const sp = specOf(a, -center[0], -center[1]);
        sp.group = a.group ?? undefined;
        sp.locked = a.locked || undefined;
        specs.push(sp);
      }
    }
    return { specs, measures, center, page: usable[0].page, pastes: 0 };
  }

  /** Add a copy of a clip with its centre at a point, and select what was added. */
  private async place(c: MarkupClip, page: number, at: Pt, verb: string): Promise<void> {
    const before = new Set((await this.engine.call("annots", { page })).map((a) => a.id));
    // Groups stay groups, as new groups of their own.
    const groups = new Map<string, string>();
    const author = this.host.author() || undefined;
    const specs = c.specs.map((s) => {
      const out = shiftSpec(s, at[0], at[1]);
      if (s.group) {
        if (!groups.has(s.group)) groups.set(s.group, crypto.randomUUID().slice(0, 8));
        out.group = groups.get(s.group);
      }
      return { ...out, author };
    });
    const n = specs.length + c.measures.length;
    if (specs.length) await this.host.edit({ op: "annot-add-many", page, specs, label: `${verb} ${n === 1 ? "markup" : `${n} markups`}` });
    for (const m of c.measures) {
      await this.host.measure(page, m.kind, m.pts.map((p) => [p[0] + at[0], p[1] + at[1]] as Pt), { ...this.style, color: m.color ?? this.style.color, width: m.width }, m.label);
    }
    this.setTool("select");
    if (this.layers.has(page)) await this.reload([page]);
    const added = (this.annots.get(page) ?? (await this.engine.call("annots", { page }))).filter((a) => !before.has(a.id) && a.replyTo === null);
    this.extra.clear();
    this.selected = null;
    added.forEach((a, i) => {
      if (i === added.length - 1) this.selected = { page, id: a.id };
      else this.extra.add(`${page}:${a.id}`);
    });
    this.renderBoxes(page);
    this.host.onSelect(this.selection, this.selectedItems.length);
  }

  async deleteSelected(): Promise<void> {
    const all = this.selectedItems;
    const items = all.filter((t) => !this.find(t.page, t.id)?.locked);
    if (items.length < all.length) this.host.notify(items.length ? "Locked markups were kept. Unlock them to delete them." : "That markup is locked. Right-click it to unlock it.");
    if (!items.length) return;
    this.select(null);
    await this.host.edit({ op: "annot-delete", items });
  }

  /** The text label drawn for an area or perimeter measurement, if this markup has one. */
  labelOf(a: AnnotData): AnnotData | null {
    return (this.annots.get(a.page) ?? []).find((x) => x.type === "FreeText" && x.replyTo === a.id) ?? null;
  }

  /** The text being typed on the page, if any. */
  private typing: { finish: () => void } | null = null;

  /**
   * Type straight onto the page, as in Acrobat and Bluebeam: a box over `rect` (page
   * units) that grows down as lines are added. Resolves with the text when you click
   * away or press Esc or Ctrl+Enter (null when nothing was typed).
   */
  typeOnPage(page: number, rect: { x: number; y: number; width: number; height: number }, opts: { text?: string; fontSize: number; font?: string; color?: RGB | null; background?: RGB | null; onResize?: (height: number) => void; tight?: boolean; layout?: (ta: HTMLTextAreaElement) => void; hold?: boolean }): Promise<string | null> {
    this.typing?.finish();
    const layer = this.viewer.pageLayer(page);
    if (!layer) return Promise.resolve(null);
    const ta = document.createElement("textarea");
    ta.className = "inline-text";
    ta.value = opts.text ?? "";
    ta.spellcheck = true;
    ta.setAttribute("aria-label", "Text");
    const family = opts.font === "TiRo" ? "'Times New Roman', Times, serif" : opts.font === "Cour" ? "'Courier New', Courier, monospace" : "Helvetica, Arial, sans-serif";
    Object.assign(ta.style, {
      left: `${rect.x}px`,
      top: `${rect.y}px`,
      width: `${Math.max(rect.width, 24)}px`,
      minHeight: `${opts.tight ? rect.height : Math.max(rect.height, opts.fontSize * 1.4)}px`,
      font: `${opts.fontSize}px/1.2 ${family}`,
      color: opts.color ? css(opts.color) : "#000",
      background: opts.background ? css(opts.background) : opts.tight ? "transparent" : "#fff",
    });
    // A callout's text box looks like the callout: its border, no padding.
    if (opts.tight) Object.assign(ta.style, { padding: "0", borderStyle: "solid", borderColor: "currentColor" });
    const fit = () => {
      // The caller can resize the box to its text (a callout grows wider as you type) before its height is fitted.
      opts.layout?.(ta);
      ta.style.height = "0";
      if (opts.tight) {
        // Whole lines and the border, the height the finished markup will have.
        const line = opts.fontSize * 1.2;
        const height = Math.max(1, Math.round(ta.scrollHeight / line)) * line + 2;
        ta.style.height = `${height}px`;
        opts.onResize?.(height);
      } else ta.style.height = `${ta.scrollHeight}px`;
    };
    layer.append(ta);
    fit();
    ta.addEventListener("input", fit);
    // The page underneath stays put while typing.
    ta.addEventListener("pointerdown", (e) => e.stopPropagation());
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (this.typing?.finish === finish) this.typing = null;
        const text = ta.value.replace(/\s+$/, "");
        // Held: the typed text stays on the page, no longer editable, until the caller has the
        // finished markup drawn in its place (so nothing blinks out in between).
        if (opts.hold && text.trim()) {
          ta.readOnly = true;
          ta.classList.add("held");
          this.heldText = ta;
        } else ta.remove();
        resolve(text.trim() ? text : null);
      };
      this.typing = { finish };
      ta.addEventListener("blur", finish);
      ta.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
          e.preventDefault();
          finish();
        }
      });
      const focus = () => {
        if (done || document.activeElement === ta) return;
        ta.focus({ preventScroll: true });
        ta.setSelectionRange(ta.value.length, ta.value.length);
      };
      focus();
      // Again after the click that opened it has finished moving focus about.
      requestAnimationFrame(focus);
    });
  }

  /** The text box or callout whose text is at a point on a page, if it can be edited (not a measurement's label). */
  private textBoxAt(page: number, x: number, y: number): AnnotData | null {
    const list = this.annots.get(page) ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      const a = list[i];
      if (a.type !== "FreeText" || !a.editable || a.locked || a.replyTo !== null || a.legend) continue;
      const r = a.textRect ?? a.rect;
      if (x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height) return a;
    }
    return null;
  }

  /** Edit a text box's or callout's text in place. Emptying it deletes it. */
  private async editTextInPlace(a: AnnotData): Promise<void> {
    const r = a.textRect ?? a.rect;
    const box = this.pagesEl.querySelector<HTMLElement>(`.annot-box[data-id="${a.id}"][data-page="${a.page}"]`);
    if (box) box.style.visibility = "hidden";
    const text = await this.typeOnPage(a.page, r, { text: a.contents ?? "", fontSize: a.fontSize || 12, font: a.font, color: a.textColor ?? a.color, background: a.interior ?? [1, 1, 1] });
    if (box) box.style.visibility = "";
    if (text === (a.contents ?? "")) return;
    if (text === null) {
      if (a.locked) return;
      this.select(null);
      await this.host.edit({ op: "annot-delete", items: [{ page: a.page, id: a.id }] });
      return;
    }
    await this.host.edit({ op: "annot-update", page: a.page, id: a.id, spec: { contents: text } });
  }

  async editContents(a: AnnotData): Promise<void> {
    // A measurement's label on the page edits the measurement itself.
    if (a.type === "FreeText" && a.replyTo !== null) {
      const parent = (this.annots.get(a.page) ?? []).find((x) => x.id === a.replyTo);
      if (parent?.measure) return this.editContents(parent);
    }
    if (a.measure && a.measure.kind !== "count") return this.host.editMeasureLabel(a);
    if (a.legend) return this.host.editLegend(a);
    const label = this.labelOf(a);
    if (label) {
      // Measurements: the label on the page and the markup's text change together.
      const v = await openForm({
        title: "Edit label",
        fields: [{ kind: "textarea", key: "contents", label: "Label", value: label.contents, rows: 3 }],
        submitLabel: "Save",
      });
      if (!v) return;
      const text = String(v.contents);
      const size = label.fontSize || 10;
      const longest = Math.max(...text.split("\n").map((l) => l.length), 1);
      const width = Math.max(40, longest * size * 0.55 + 8);
      const lines = text.split("\n").length;
      const cx = label.rect.x + label.rect.width / 2;
      const rect = { x: cx - width / 2, y: label.rect.y, width, height: Math.max(label.rect.height, lines * size * 1.25 + 4) };
      await this.host.edit({
        op: "annot-update-many",
        items: [
          { page: a.page, id: label.id, spec: { contents: text, rect } },
          { page: a.page, id: a.id, spec: { contents: text } },
        ],
      });
      return;
    }
    if (a.type === "FreeText" && a.editable) return this.editTextInPlace(a);
    const v = await openForm({
      title: a.type === "FreeText" ? "Edit text" : "Comment",
      fields: [{ kind: "textarea", key: "contents", label: a.type === "FreeText" ? "Text" : "Comment", value: a.contents, rows: 5 }],
      submitLabel: "Save",
    });
    if (v) await this.host.edit({ op: "annot-update", page: a.page, id: a.id, spec: { contents: String(v.contents) } });
  }

  // ---- Pointer handling -----------------------------------------------------

  /** The points of a markup that can be edited one by one (polygons, polylines, lines, a callout's arrow). */
  editablePoints(a: AnnotData): Pt[] | null {
    if ((a.type === "Polygon" || a.type === "PolyLine") && a.vertices && a.vertices.length >= 2) return a.vertices;
    if (a.type === "Line" && a.line) return [a.line[0], a.line[1]];
    if (a.type === "FreeText" && a.callout && a.callout.length >= 2) return a.callout;
    return null;
  }

  /** Drag one point of a shape (snapping as when drawing); `insert` adds a point after `index`. */
  private dragPoint(e: PointerEvent, a: AnnotData, index: number, insert: boolean): void {
    e.preventDefault();
    e.stopPropagation();
    const page = a.page;
    const start = this.editablePoints(a)!;
    const pts: Pt[] = start.map((p) => [p[0], p[1]]);
    let at = index;
    if (insert) {
      const q = pts[(index + 1) % pts.length];
      pts.splice(index + 1, 0, [(pts[index][0] + q[0]) / 2, (pts[index][1] + q[1]) / 2]);
      at = index + 1;
    }
    const layer = this.viewer.pageLayer(page);
    if (!layer) return;
    const size = this.viewer.document!.pages[page];
    const svg = document.createElementNS(SVG, "svg");
    svg.classList.add("draw-preview");
    svg.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
    svg.style.width = `${size.width}px`;
    svg.style.height = `${size.height}px`;
    layer.append(svg);
    const closed = a.type === "Polygon";
    // A callout's end on its box slides along the box's sides.
    const onBox = a.type === "FreeText" && a.textRect && at === pts.length - 1 ? a.textRect : null;
    const color = a.color ? css(a.color) : "#1a73e8";
    const w = 1.5 / this.viewer.scale;
    const draw = (kind: SnapKind) => {
      const ring = closed ? [...pts, pts[0]] : pts;
      svg.innerHTML =
        `<polyline points="${ring.map((p) => p.join(",")).join(" ")}" fill="none" stroke="${color}" stroke-width="${w}" stroke-dasharray="${4 * w} ${3 * w}"/>` +
        `<circle cx="${pts[at][0]}" cy="${pts[at][1]}" r="${5 / this.viewer.scale}" fill="#fff" stroke="${color}" stroke-width="${w}"/>` +
        (kind !== "none" ? this.marker(pts[at], kind) : "");
    };
    draw("none");
    this.pagesEl.setPointerCapture(e.pointerId);
    let moved = insert;
    const sx = e.clientX;
    const sy = e.clientY;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
      moved = true;
      const hit = this.viewer.pageFromPoint(ev.clientX, ev.clientY);
      if (!hit || hit.page !== page) return;
      // Snap like the drawing tools (Alt turns it off; Shift keeps angles to 15°).
      const others = pts.filter((_, i) => i !== at);
      const prev = pts[at - 1] ?? (closed ? pts[pts.length - 1] : undefined);
      let s: { pt: Pt; kind: SnapKind } = { pt: [hit.x, hit.y], kind: "none" };
      if (onBox) s = onBoxEdge(onBox, [hit.x, hit.y], ev.altKey ? 0 : 9 / this.viewer.scale);
      else if (!ev.altKey) {
        this.snapper.prepare(page);
        s = this.snapper.snap(page, [hit.x, hit.y], 9 / this.viewer.scale, { from: prev, angle: ev.shiftKey && !!prev, extra: others });
      }
      pts[at] = s.pt;
      // Unless its end was put on the box by hand, a callout's line follows its tip round the box.
      if (a.type === "FreeText" && a.textRect && !a.calloutPinned && at === 0) pts.splice(0, pts.length, ...leadTo(a.textRect, pts[0], pts));
      draw(s.kind);
    };
    const up = async (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      this.pagesEl.removeEventListener("pointermove", move);
      this.pagesEl.removeEventListener("pointerup", up);
      this.pagesEl.removeEventListener("pointercancel", up);
      if (!moved || ev.type === "pointercancel") return void svg.remove();
      const spec: Partial<AnnotSpec> =
        a.type === "Line" ? { line: [pts[0], pts[1]] } : a.type === "FreeText" ? { callout: pts, ...(onBox ? { calloutPinned: true } : {}) } : { vertices: pts };
      await this.host.edit({ op: "annot-update", page, id: a.id, spec });
      this.clearWhenDrawn(svg, page);
      await this.reload([page]);
    };
    this.pagesEl.addEventListener("pointermove", move);
    this.pagesEl.addEventListener("pointerup", up);
    this.pagesEl.addEventListener("pointercancel", up);
  }

  /** Drag a callout's text box; the arrow's tip stays put and the rest of the line follows the box. */
  private dragCalloutBox(e: PointerEvent, a: AnnotData): void {
    e.preventDefault();
    e.stopPropagation();
    const page = a.page;
    const t = a.textRect!;
    const line = a.callout!;
    const layer = this.viewer.pageLayer(page);
    if (!layer) return;
    const size = this.viewer.document!.pages[page];
    const svg = document.createElementNS(SVG, "svg");
    svg.classList.add("draw-preview");
    svg.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
    svg.style.width = `${size.width}px`;
    svg.style.height = `${size.height}px`;
    layer.append(svg);
    const start = this.viewer.pointOnPage(page, e.clientX, e.clientY);
    const color = a.textColor ? css(a.textColor) : "#1a73e8";
    const w = 1.5 / this.viewer.scale;
    let rect: Box = t;
    let pts: Pt[] = line;
    const place = (dx: number, dy: number) => {
      rect = { ...t, x: t.x + dx, y: t.y + dy };
      // The bend and the end on the box come along; the tip stays.
      const moved: Pt[] = [line[0], ...line.slice(1).map((p): Pt => [p[0] + dx, p[1] + dy])];
      pts = a.calloutPinned ? moved : leadTo(rect, line[0], moved);
      svg.innerHTML =
        `<rect x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" fill="none" stroke="${color}" stroke-width="${w}" stroke-dasharray="${4 * w} ${3 * w}"/>` +
        `<polyline points="${pts.map((p) => p.join(",")).join(" ")}" fill="none" stroke="${color}" stroke-width="${w}" stroke-dasharray="${4 * w} ${3 * w}"/>`;
    };
    this.pagesEl.setPointerCapture(e.pointerId);
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return;
      moved = true;
      const p = this.viewer.pointOnPage(page, ev.clientX, ev.clientY);
      place(clamp(p.x, 0, size.width) - start.x, clamp(p.y, 0, size.height) - start.y);
    };
    const up = async (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      this.pagesEl.removeEventListener("pointermove", move);
      this.pagesEl.removeEventListener("pointerup", up);
      this.pagesEl.removeEventListener("pointercancel", up);
      if (!moved || ev.type === "pointercancel") return void svg.remove();
      await this.host.edit({ op: "annot-update", page, id: a.id, spec: { rect, callout: pts } });
      this.clearWhenDrawn(svg, page);
      await this.reload([page]);
    };
    this.pagesEl.addEventListener("pointermove", move);
    this.pagesEl.addEventListener("pointerup", up);
    this.pagesEl.addEventListener("pointercancel", up);
  }

  /** Remove one point from a polygon or polyline. */
  async deletePoint(page: number, id: number, index: number): Promise<void> {
    const a = this.find(page, id);
    const pts = a && this.editablePoints(a);
    if (!a || !pts || a.type === "Line" || a.type === "FreeText") return;
    const min = a.type === "Polygon" ? 3 : 2;
    if (pts.length <= min) return this.host.notify(`A ${a.type === "Polygon" ? "shape needs at least 3" : "line needs at least 2"} points.`);
    await this.host.edit({ op: "annot-update", page, id, spec: { vertices: pts.filter((_, i) => i !== index) } });
    await this.reload([page]);
  }

  /** Abandon the drawing in progress (a second finger touched down). */
  private cancelGesture: (() => void) | null = null;

  /** Where the pointer last was (client coordinates), for pasting at it. */
  private pointer: Pt | null = null;

  /** The last press on a markup, to spot a double-click. */
  private lastPress: { page: number; id: number; x: number; y: number; t: number } | null = null;

  private onPointerDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest(".inline-text")) return;
    // A click away from the text being typed just finishes it.
    if (this.typing) {
      e.preventDefault();
      this.typing.finish();
      return;
    }
    if (this.tool === "select") {
      // A quick second press can land while the first one's box is being redrawn: it belongs to that box.
      const prev = this.lastPress;
      const box =
        target.closest<HTMLElement>(".annot-box") ??
        (prev && e.timeStamp - prev.t < 500 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 6
          ? this.pagesEl.querySelector<HTMLElement>(`.annot-box[data-id="${prev.id}"][data-page="${prev.page}"]`)
          : null);
      if (!box) {
        // On page text: leave it to the browser's text selection. Elsewhere: drag a box to select markups.
        const onText = !!target.closest(".text-layer span");
        // Form fields, links and editors keep their own clicks; box select is a Markup-mode tool.
        const interactive = !!target.closest(".form-layer > *, .pdf-link, .text-editor-box, input, textarea, select, button, a");
        const hit = this.viewer.pageFromPoint(e.clientX, e.clientY);
        if (!e.shiftKey && !e.ctrlKey && !e.metaKey && this.selected && !interactive) this.select(null);
        if (onText || interactive || !hit || !document.body.classList.contains("marking")) return;
        e.preventDefault();
        window.getSelection()?.removeAllRanges();
        this.track(e, hit.page, "lasso");
        return;
      }
      e.preventDefault();
      const page = Number(box.dataset.page);
      const id = Number(box.dataset.id);
      // Double-click to edit. The browser's own dblclick can't be used: selecting
      // redraws the boxes between the two clicks, so it lands on the page instead.
      const last = this.lastPress;
      this.lastPress = { page, id, x: e.clientX, y: e.clientY, t: e.timeStamp };
      if (last && last.page === page && last.id === id && e.timeStamp - last.t < 500 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 6 && !e.shiftKey && !e.ctrlKey && !e.metaKey && target.dataset.v === undefined && target.dataset.mid === undefined && !target.dataset.corner) {
        // It's a double-click once the button comes up without a drag (a press and drag still moves it).
        this.lastPress = null;
        const x = e.clientX;
        const y = e.clientY;
        const up = (ev: PointerEvent) => {
          window.removeEventListener("pointerup", up, true);
          if (ev.pointerId !== e.pointerId || Math.hypot(ev.clientX - x, ev.clientY - y) > 4) return;
          const a = this.find(page, id);
          if (a) setTimeout(() => void this.editContents(a));
        };
        window.addEventListener("pointerup", up, true);
      }
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        this.toggle({ page, id });
        return;
      }
      // Dragging one of several selected markups moves them all.
      if (!this.isSelected(page, id)) this.select({ page, id });
      else if (this.selected?.id !== id || this.selected.page !== page) {
        this.extra.delete(`${page}:${id}`);
        if (this.selected) this.extra.add(`${this.selected.page}:${this.selected.id}`);
        this.selected = { page, id };
      }
      // Locked markups can be selected, not moved or resized.
      if (this.selections.some((a) => a.locked)) {
        this.host.onSelect(this.selection, this.selectedItems.length);
        return;
      }
      // A point handle: move that point (or add one, from a side's middle).
      if (!this.extra.size && (target.dataset.v !== undefined || target.dataset.mid !== undefined)) {
        const a = this.find(page, id);
        if (a) return this.dragPoint(e, a, Number(target.dataset.v ?? target.dataset.mid), target.dataset.mid !== undefined);
      }
      // A callout's text box moves on its own, Bluebeam style: the arrow keeps pointing where it did.
      if (!this.extra.size && !target.dataset.corner) {
        const a = this.find(page, id);
        const p = this.viewer.pointOnPage(page, e.clientX, e.clientY);
        const t = a?.textRect;
        if (a && t && a.callout && p.x >= t.x && p.x <= t.x + t.width && p.y >= t.y && p.y <= t.y + t.height) return this.dragCalloutBox(e, a);
      }
      const corner = this.extra.size ? undefined : target.dataset.corner;
      const selBox = this.pagesEl.querySelector<HTMLElement>(`.annot-box[data-id="${id}"][data-page="${page}"]`)!;
      this.track(e, page, corner ? "resize" : "move", selBox, corner);
      return;
    }
    const hit = this.viewer.pageFromPoint(e.clientX, e.clientY);
    if (!hit) return;
    e.preventDefault();
    if (this.tool === "edit-image") {
      this.host.pickImage(hit.page, hit.x, hit.y);
      return;
    }
    if (this.tool === "edit-text" || this.tool === "add-text") {
      this.host.editText(hit.page, hit.x, hit.y, this.tool === "edit-text" ? "edit" : "add", this.style);
      return;
    }
    if (this.tool === "legend") {
      this.host.addLegend(hit.page, [hit.x, hit.y]);
      return;
    }
    if (this.tool === "chest") {
      this.host.placeChest(hit.page, [hit.x, hit.y]);
      return;
    }
    if (this.tool === "m-fill") {
      // Shift-click adds the space to the area just filled.
      void this.host.fill(hit.page, [hit.x, hit.y], this.style, e.shiftKey);
      return;
    }
    if (this.tool === "m-count") {
      void this.host.measure(hit.page, "count", [this.snapPt(hit.page, [hit.x, hit.y], e).pt], this.style);
      return;
    }
    if (POLY_TOOLS.has(this.tool)) {
      // On a Mac, Ctrl-click is a right-click: it finishes the shape (see the context menu), so it adds no point.
      if (this.poly && e.ctrlKey && /Mac/.test(navigator.platform)) return;
      // A second press in the same spot finishes the shape (double-click).
      const last = this.lastPolyDown;
      this.lastPolyDown = { t: e.timeStamp, x: e.clientX, y: e.clientY };
      if (this.poly && last && e.timeStamp - last.t < 450 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 6) {
        this.lastPolyDown = null;
        this.finishPoly(true);
        return;
      }
      const prev = this.poly && this.poly.page === hit.page ? this.poly.pts : [];
      this.addPolyPoint(hit.page, this.snapPt(hit.page, [hit.x, hit.y], e, prev[prev.length - 1], prev.slice(0, 1)).pt);
      return;
    }
    // With the Text or Callout tool in hand, a click on a text box already there edits its text (as in Acrobat).
    if (this.tool === "text" || this.tool === "callout") {
      const a = this.textBoxAt(hit.page, hit.x, hit.y);
      if (a) {
        e.preventDefault();
        void this.editTextInPlace(a);
        return;
      }
    }
    if (this.tool === "note") {
      void this.create(hit.page, { type: "Text", rect: { x: hit.x - 10, y: hit.y - 10, width: 20, height: 20 }, icon: "Comment" }, true);
      return;
    }
    this.track(e, hit.page, "draw");
  }

  /**
   * Moving markups: draw each page without them, and the markups on their own over it, so
   * the shapes themselves (fill, outline, labels) follow the pointer, not just their box.
   * Both are drawn from the cached page picture as soon as the button goes down, and swapped
   * in together in one frame: no blink, and no second copy left behind.
   */
  private lift(g: Gesture): void {
    const byPage = new Map<number, number[]>();
    for (const t of this.selectedItems) byPage.set(t.page, [...(byPage.get(t.page) ?? []), t.id]);
    g.lifted = [];
    const dpr = window.devicePixelRatio || 1;
    for (const [page, ids] of byPage) {
      const layer = this.viewer.pageLayer(page);
      const list = this.annots.get(page) ?? [];
      const set = new Set(ids);
      // The markups and the labels attached to them (they move along).
      const parts = list.filter((a) => set.has(a.id) || (a.type === "FreeText" && a.replyTo !== null && set.has(a.replyTo)));
      if (!layer || !parts.length) continue;
      const size = this.viewer.document!.pages[page];
      // A little room for strokes and arrowheads drawn past the markup's rectangle.
      const pad = 4;
      const x0 = Math.max(0, Math.min(...parts.map((a) => a.rect.x)) - pad);
      const y0 = Math.max(0, Math.min(...parts.map((a) => a.rect.y)) - pad);
      const x1 = Math.min(size.width, Math.max(...parts.map((a) => a.rect.x + a.rect.width)) + pad);
      const y1 = Math.min(size.height, Math.max(...parts.map((a) => a.rect.y + a.rect.height)) + pad);
      if (x1 <= x0 || y1 <= y0) continue;
      const clip = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
      // As sharp as the screen, within a pixel budget.
      let scale = this.viewer.scale * dpr;
      const px = clip.width * clip.height * scale * scale;
      if (px > 12_000_000) scale *= Math.sqrt(12_000_000 / px);
      const entry: { page: number; el: HTMLCanvasElement | null } = { page, el: null };
      g.lifted.push(entry);
      void Promise.all([this.viewer.lift(page, ids), this.engine.call("render", { page, scale, clip, only: ids, bitmap: true })])
        .then(([swap, pic]) => {
          if (this.gesture !== g) return;
          const c = document.createElement("canvas");
          c.className = "lifted-markup";
          Object.assign(c.style, { left: `${clip.x}px`, top: `${clip.y}px`, width: `${clip.width}px`, height: `${clip.height}px` });
          show(c, pic);
          const [sx, sy] = g.start;
          const [ex, ey] = g.points[g.points.length - 1];
          c.style.transform = `translate(${ex - sx}px, ${ey - sy}px)`;
          // Under the selection boxes and handles.
          const boxes = layer.querySelector(".annot-layer");
          if (boxes) boxes.before(c);
          else layer.append(c);
          swap();
          entry.el = c;
        })
        .catch((err) => console.error(err));
    }
  }

  /**
   * End a move: the pages draw their markups again (`moved`: the edit that follows redraws
   * them in their new place). The markups' own picture stays until the page shows them.
   */
  private putDown(g: Gesture, moved: boolean): void {
    for (const l of g.lifted ?? []) this.viewer.drop(l.page, !moved);
    if (!moved) this.clearLifted(g);
  }

  /** Take the markups' own picture away once their pages have been redrawn. */
  private clearLifted(g: Gesture): void {
    for (const l of g.lifted ?? []) {
      const el = l.el;
      if (el) void this.viewer.redrawn(l.page, 10_000).then(() => el.remove());
    }
  }

  /** Follow a drag on one page: drawing a new markup, moving or resizing one. */
  private track(e: PointerEvent, page: number, mode: Gesture["mode"], box?: HTMLElement, corner?: string): void {
    const layer = this.viewer.pageLayer(page);
    if (!layer) return;
    const raw = this.viewer.pointOnPage(page, e.clientX, e.clientY);
    const snapping = mode === "draw" && SNAP_TOOLS.has(this.tool);
    const sp = snapping ? this.snapPt(page, [raw.x, raw.y], e).pt : ([raw.x, raw.y] as Pt);
    const start = { x: sp[0], y: sp[1] };
    this.clearHover();
    const svg = document.createElementNS(SVG, "svg");
    svg.classList.add("draw-preview");
    const size = this.viewer.document!.pages[page];
    svg.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
    svg.style.width = `${size.width}px`;
    svg.style.height = `${size.height}px`;
    layer.append(svg);
    const g: Gesture = { page, mode, start: [start.x, start.y], points: [[start.x, start.y]], pressures: [e.pointerType === "pen" ? e.pressure : -1], svg, box, corner, quads: [], pending: false, additive: e.shiftKey || e.ctrlKey || e.metaKey };
    this.gesture = g;
    this.pagesEl.setPointerCapture(e.pointerId);
    if (mode === "move") this.lift(g);
    // A callout's tip shows as soon as it's pressed, so it's clear it took.
    if (mode === "draw" && this.tool === "callout") svg.innerHTML = calloutTip(g.start, css(this.style.color));

    const move = (ev: PointerEvent) => {
      const events = typeof ev.getCoalescedEvents === "function" ? ev.getCoalescedEvents() : [ev];
      let kind: SnapKind = "none";
      // A callout's tip snaps to the drawing; where its box goes doesn't (the box would jump about).
      if (snapping && this.tool !== "callout") {
        const p = this.viewer.pointOnPage(page, ev.clientX, ev.clientY);
        const s = this.snapPt(page, [clamp(p.x, 0, size.width), clamp(p.y, 0, size.height)], ev, g.start);
        g.points.push(s.pt);
        g.pressures.push(-1);
        kind = s.kind;
      } else
        for (const ce of events.length ? events : [ev]) {
          const p = this.viewer.pointOnPage(page, ce.clientX, ce.clientY);
          g.points.push([clamp(p.x, 0, size.width), clamp(p.y, 0, size.height)]);
          g.pressures.push(ce.pointerType === "pen" ? ce.pressure : -1);
        }
      this.preview(g);
      if (kind !== "none") g.svg.insertAdjacentHTML("beforeend", this.marker(g.points[g.points.length - 1], kind));
    };
    const up = async (ev: PointerEvent | { type: "pointercancel"; pointerId: number }) => {
      this.cancelGesture = null;
      this.pagesEl.removeEventListener("pointermove", move);
      this.pagesEl.removeEventListener("pointerup", up);
      this.pagesEl.removeEventListener("pointercancel", up);
      try {
        this.pagesEl.releasePointerCapture(ev.pointerId);
      } catch {
        /* already released */
      }
      this.gesture = null;
      if (ev.type === "pointercancel") {
        svg.remove();
        if (box) box.style.transform = "";
        this.putDown(g, false);
        return;
      }
      // Click, move, click (as in Bluebeam) for tools that draw from one point to another.
      const last = g.points[g.points.length - 1];
      if (mode === "draw" && TWO_POINT.has(this.tool) && "pointerType" in ev && ev.pointerType !== "touch" && Math.hypot(last[0] - g.start[0], last[1] - g.start[1]) <= 2) {
        this.awaitSecondClick(g, snapping && this.tool !== "callout");
        return;
      }
      if (mode === "move") {
        const [ex, ey] = g.points[g.points.length - 1];
        const moved = Math.hypot(ex - g.start[0], ey - g.start[1]) > 2;
        // Put back before the edit, so the page it redraws has the markups where they now are.
        this.putDown(g, moved);
        try {
          await this.finish(g);
        } catch (err) {
          if (moved) for (const l of g.lifted ?? []) this.viewer.refresh([l.page], false);
          throw err;
        } finally {
          if (moved) this.clearLifted(g);
        }
      } else await this.finish(g);
      this.clearWhenDrawn(svg, page);
    };
    this.pagesEl.addEventListener("pointermove", move);
    this.pagesEl.addEventListener("pointerup", up);
    this.pagesEl.addEventListener("pointercancel", up);
    this.cancelGesture = () => void up({ type: "pointercancel", pointerId: e.pointerId });
  }

  /** A two-point tool was clicked without dragging: follow the pointer until the second click. */
  private awaitSecondClick(g: Gesture, snapping: boolean): void {
    const size = this.viewer.document!.pages[g.page];
    const at = (ev: PointerEvent): { pt: Pt; kind: SnapKind } => {
      const p = this.viewer.pointOnPage(g.page, ev.clientX, ev.clientY);
      const c: Pt = [clamp(p.x, 0, size.width), clamp(p.y, 0, size.height)];
      return snapping ? this.snapPt(g.page, c, ev, g.start) : { pt: c, kind: "none" };
    };
    const tool = this.tool;
    this.gesture = g;
    const move = (ev: PointerEvent) => {
      const s = at(ev);
      g.points.push(s.pt);
      this.preview(g);
      if (s.kind !== "none") g.svg.insertAdjacentHTML("beforeend", this.marker(s.pt, s.kind));
    };
    const stop = () => {
      this.pagesEl.removeEventListener("pointermove", move);
      this.pagesEl.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
      this.cancelGesture = null;
      this.gesture = null;
    };
    const down = (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      stop();
      if (this.tool !== tool) return void g.svg.remove();
      g.points.push(at(ev).pt);
      void this.finish(g).finally(() => this.clearWhenDrawn(g.svg, g.page));
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      stop();
      g.svg.remove();
    };
    this.pagesEl.addEventListener("pointermove", move);
    this.pagesEl.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    this.cancelGesture = () => {
      stop();
      g.svg.remove();
    };
  }

  private preview(g: Gesture): void {
    const [sx, sy] = g.start;
    const [ex, ey] = g.points[g.points.length - 1];
    const st = this.style;
    const color = css(st.color);
    const w = Math.max(st.width, 0.75);
    if (g.mode === "move" && g.box) {
      const t = `translate(${ex - sx}px, ${ey - sy}px)`;
      if (this.extra.size) for (const b of this.pagesEl.querySelectorAll<HTMLElement>(".annot-box.selected")) b.style.transform = t;
      else g.box.style.transform = t;
      for (const l of g.lifted ?? []) if (l.el) l.el.style.transform = t;
      return;
    }
    if (g.mode === "lasso") {
      g.svg.innerHTML = rectEl(sx, sy, ex, ey, `fill="#2f6fdb" fill-opacity="0.08" stroke="#2f6fdb" stroke-width="0.75" stroke-dasharray="3 2"`);
      return;
    }
    if (g.mode === "resize" && g.box) {
      const r = this.resizedRect(g);
      if (r) {
        // A callout's box shrinks to its text box while resizing: corners back to the box's corners.
        if (this.selection?.textRect) for (const h of g.box.querySelectorAll<HTMLElement>(".annot-handle, .vertex-handle")) h.style.cssText = h.classList.contains("annot-handle") ? "" : "display:none";
        g.box.style.left = `${r.x - 2}px`;
        g.box.style.top = `${r.y - 2}px`;
        g.box.style.width = `${r.width + 4}px`;
        g.box.style.height = `${r.height + 4}px`;
      }
      return;
    }
    const markup = MARKUP[this.tool] ?? (this.tool === "redact" ? "Redact" : undefined);
    if (markup) {
      if (g.pending) return;
      g.pending = true;
      void this.engine.call("text-quads", { page: g.page, from: g.start, to: [ex, ey] }).then((quads) => {
        g.pending = false;
        g.quads = quads;
        if (this.gesture !== g) return;
        // Each line drawn as the finished markup draws it.
        const area = [Math.min(sx, ex), Math.min(sy, ey), Math.max(sx, ex), Math.min(sy, ey), Math.min(sx, ex), Math.max(sy, ey), Math.max(sx, ex), Math.max(sy, ey)];
        // As finish() decides: no text under the box (or a tall redaction box) marks the box itself.
        const byArea = (!quads.length || (this.tool === "redact" && Math.abs(ey - sy) > 24)) && (this.tool === "highlight" || this.tool === "redact") && Math.abs(ex - sx) > 3 && Math.abs(ey - sy) > 3;
        const shown = byArea ? [area] : quads;
        g.svg.innerHTML = shown.map((q) => textMarkPreview(this.tool, q, color, st.opacity)).join("");
      });
      return;
    }
    switch (this.tool) {
      case "highlighter": {
        const pts = g.additive ? [g.start, [ex, ey] as Pt] : g.points;
        g.svg.innerHTML = `<polyline points="${pts.map((p) => p.join(",")).join(" ")}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="${st.opacity}" style="mix-blend-mode:multiply"/>`;
        break;
      }
      case "ink":
        g.svg.innerHTML = `<polyline points="${g.points.map((p) => p.join(",")).join(" ")}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="${st.opacity}"/>`;
        break;
      case "callout": {
        // Exactly where the callout will go: its box, and the leader to the side facing the tip.
        // Drawn as the finished callout looks (solid border, its fill if it has one). Until the
        // pointer is far enough from the tip to place a box, only the tip and a line show.
        if (Math.hypot(ex - sx, ey - sy) < CALLOUT_MIN) {
          g.svg.innerHTML = calloutTip(g.start, color) + `<line x1="${sx}" y1="${sy}" x2="${ex}" y2="${ey}" stroke="${color}" stroke-width="1" stroke-dasharray="2 2"/>`;
          break;
        }
        const { rect, line } = placeCallout(g.start, [ex, ey], this.calloutSize(), this.viewer.document!.pages[g.page]);
        g.svg.innerHTML = calloutGuide(line, color, 1) + `<rect x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" fill="${st.fill ? css(st.fill) : "none"}" stroke="${color}" stroke-width="1"/>`;
        break;
      }
      case "m-scale":
        g.svg.innerHTML = `<line x1="${sx}" y1="${sy}" x2="${ex}" y2="${ey}" stroke="${color}" stroke-width="${w}" stroke-dasharray="4 2"/>`;
        break;
      case "m-distance":
        // As the finished dimension: ticks at both ends and the length along the middle of the line.
        g.svg.innerHTML = dimensionPreview([sx, sy], [ex, ey], this.host.measureLabel(g.page, "distance", [g.start, [ex, ey]]).lines.join(" "), color, w);
        break;
      case "m-radius":
      case "m-diameter": {
        const r = Math.hypot(ex - sx, ey - sy);
        const kind = this.tool === "m-radius" ? "radius" : "diameter";
        const label = this.host.measureLabel(g.page, kind, [g.start, [ex, ey]]);
        const across = kind === "diameter" && r > 0 ? `<line x1="${2 * sx - ex}" y1="${2 * sy - ey}" x2="${ex}" y2="${ey}" stroke="${color}" stroke-width="${w}"/>` : `<line x1="${sx}" y1="${sy}" x2="${ex}" y2="${ey}" stroke="${color}" stroke-width="${w}"/>`;
        // The circle and its label as they'll be; the line to the pointer is only a guide.
        g.svg.innerHTML =
          `<circle cx="${sx}" cy="${sy}" r="${r}" fill="none" stroke="${color}" stroke-width="${w}"/>` +
          across.replace("/>", ` stroke-dasharray="3 3" stroke-opacity="0.6"/>`) +
          `<circle cx="${sx}" cy="${sy}" r="1.5" fill="${color}"/>` +
          measureLabelEl(label, color);
        break;
      }
      case "line":
      case "arrow":
        g.svg.innerHTML = `<line x1="${sx}" y1="${sy}" x2="${ex}" y2="${ey}" stroke="${color}" stroke-width="${w}"/>` + (this.tool === "arrow" ? arrowHead(sx, sy, ex, ey, color, w) : "");
        break;
      case "ellipse":
        g.svg.innerHTML = `<ellipse cx="${(sx + ex) / 2}" cy="${(sy + ey) / 2}" rx="${Math.abs(ex - sx) / 2}" ry="${Math.abs(ey - sy) / 2}" fill="${st.fill ? css(st.fill) : "none"}" stroke="${color}" stroke-width="${w}"/>`;
        break;
      default: {
        if (this.tool === "stamp" && st.stamp !== "custom" && st.stamp !== "image") {
          // A ready-made stamp keeps its shape inside the box, centred, as it will be drawn.
          const f = stampFit({ x: Math.min(sx, ex), y: Math.min(sy, ey), width: Math.abs(ex - sx), height: Math.abs(ey - sy) });
          g.svg.innerHTML = stampPreview(f, st.stamp, color);
          break;
        }
        const fieldKind = FIELD_KINDS[this.tool];
        if (fieldKind === "checkbox" || fieldKind === "radio") {
          // Checkboxes and option buttons come out square.
          const r = squareField({ x: Math.min(sx, ex), y: Math.min(sy, ey), width: Math.abs(ex - sx), height: Math.abs(ey - sy) });
          g.svg.innerHTML =
            fieldKind === "radio"
              ? `<circle cx="${r.x + r.width / 2}" cy="${r.y + r.height / 2}" r="${r.width / 2}" fill="none" stroke="${color}" stroke-width="${w}" stroke-dasharray="4 3"/>`
              : rectEl(r.x, r.y, r.x + r.width, r.y + r.height, `fill="none" stroke="${color}" stroke-width="${w}" stroke-dasharray="4 3"`);
          break;
        }
        g.svg.innerHTML = rectEl(sx, sy, ex, ey, `fill="${st.fill && this.tool === "rect" ? css(st.fill) : "none"}" stroke="${color}" stroke-width="${w}" stroke-dasharray="${this.tool === "rect" ? "" : "4 3"}"`);
      }
    }
  }

  private resizedRect(g: Gesture): AnnotData["rect"] | null {
    const a = this.selection;
    if (!a) return null;
    const [sx, sy] = g.start;
    const [ex, ey] = g.points[g.points.length - 1];
    const dx = ex - sx;
    const dy = ey - sy;
    let { x, y, width, height } = a.textRect ?? a.rect;
    if (g.corner?.includes("w")) {
      x += dx;
      width -= dx;
    } else width += dx;
    if (g.corner?.includes("n")) {
      y += dy;
      height -= dy;
    } else height += dy;
    if (a.legend) {
      // A legend scales as a whole (its text size follows), from the opposite corner.
      const w0 = a.rect.width;
      const h0 = a.rect.height;
      const k = Math.max(LEGEND_MIN / a.legend.size, Math.min(LEGEND_MAX / a.legend.size, Math.max(width / w0, height / h0)));
      const right = a.rect.x + w0;
      const bottom = a.rect.y + h0;
      width = w0 * k;
      height = h0 * k;
      x = g.corner?.includes("w") ? right - width : a.rect.x;
      y = g.corner?.includes("n") ? bottom - height : a.rect.y;
      return { x, y, width, height };
    }
    if (width < 4) width = 4;
    if (height < 4) height = 4;
    return { x, y, width, height };
  }

  private async finish(g: Gesture): Promise<void> {
    const [sx, sy] = g.start;
    const [ex, ey] = g.points[g.points.length - 1];
    const moved = Math.hypot(ex - sx, ey - sy) > 2;
    const sel = this.selection;
    if (g.mode === "lasso") {
      if (!moved) return;
      const x0 = Math.min(sx, ex), x1 = Math.max(sx, ex), y0 = Math.min(sy, ey), y1 = Math.max(sy, ey);
      const hits = (this.annots.get(g.page) ?? [])
        .filter((a) => a.replyTo === null && a.editable)
        .filter((a) => a.rect.x < x1 && a.rect.x + a.rect.width > x0 && a.rect.y < y1 && a.rect.y + a.rect.height > y0)
        .map((a) => ({ page: g.page, id: a.id }));
      this.selectMany(hits, g.additive);
      return;
    }
    if (g.mode === "move") {
      const items = this.selectedItems;
      if (moved && items.length > 1) await this.host.edit({ op: "annot-update-many", items: items.map((t) => ({ ...t, spec: {}, move: { dx: ex - sx, dy: ey - sy } })) });
      else if (moved && sel) await this.host.edit({ op: "annot-update", page: g.page, id: sel.id, spec: {}, move: { dx: ex - sx, dy: ey - sy } });
      else for (const b of this.pagesEl.querySelectorAll<HTMLElement>(".annot-box.selected")) b.style.transform = "";
      return;
    }
    if (g.mode === "resize") {
      const r = this.resizedRect(g);
      if (moved && sel?.legend && r) {
        const options = { ...sel.legend, size: Math.round(((sel.legend.size * r.width) / sel.rect.width) * 100) / 100 };
        await this.host.edit({ op: "legend-update", page: g.page, id: sel.id, title: sel.contents || "Legend", options, at: [r.x, r.y] });
      } else if (moved && sel && r) await this.host.edit({ op: "annot-update", page: g.page, id: sel.id, spec: { rect: r } });
      return;
    }
    const st = this.style;
    const box = { x: Math.min(sx, ex), y: Math.min(sy, ey), width: Math.abs(ex - sx), height: Math.abs(ey - sy) };
    const markup = MARKUP[this.tool] ?? (this.tool === "redact" ? "Redact" : undefined);
    if (markup) {
      let quads = await this.engine.call("text-quads", { page: g.page, from: g.start, to: [ex, ey] });
      if ((!quads.length || (this.tool === "redact" && box.height > 24)) && (this.tool === "highlight" || this.tool === "redact") && box.width > 3 && box.height > 3) {
        const { x, y, width: w, height: h } = box;
        quads = [[x, y, x + w, y, x, y + h, x + w, y + h]]; // area highlight, e.g. on a scan
      }
      if (!quads.length) return;
      if (markup === "Redact") await this.create(g.page, { type: "Redact", quads });
      else await this.create(g.page, { type: markup, quads, color: st.color, opacity: st.opacity });
      return;
    }
    const fieldKind = FIELD_KINDS[this.tool];
    if (fieldKind) {
      const small = fieldKind === "checkbox" || fieldKind === "radio";
      const def = small ? { width: 14, height: 14 } : fieldKind === "signature" ? { width: 180, height: 40 } : fieldKind === "button" ? { width: 90, height: 24 } : { width: 160, height: 22 };
      let r = moved && box.width > 6 ? box : { x: sx, y: sy - def.height / 2, ...def };
      // Checkboxes and option buttons are square, however the box was dragged.
      if (small && moved) r = squareField(box);
      let options: string[] | undefined;
      if (fieldKind === "combo" || fieldKind === "list") {
        const list = fieldKind === "list";
        const v = await openForm({
          title: list ? "List choices" : "Dropdown choices",
          fields: [{ kind: "textarea", key: "o", label: "Choices (one per line)", value: "Option 1\nOption 2\nOption 3", rows: 5 }],
          submitLabel: list ? "Add list" : "Add dropdown",
        });
        if (!v) return;
        options = String(v.o).split("\n").map((x) => x.trim()).filter(Boolean);
        if (fieldKind === "list" && r.height < 40) r.height = Math.min(120, options.length * 14 + 4);
      }
      let caption: string | undefined;
      let action: ButtonAction | undefined;
      if (fieldKind === "button") {
        const v = await openForm({
          title: "Add a button",
          fields: [
            { kind: "text", key: "caption", label: "Label", value: "Print" },
            {
              kind: "select",
              key: "action",
              label: "When clicked",
              value: "print",
              options: [
                ["print", "Print the document"],
                ["reset", "Clear the form"],
                ["url", "Open a web page"],
                ["page", "Go to a page"],
              ],
            },
            { kind: "text", key: "url", label: "Web address", value: "https://" },
            { kind: "number", key: "page", label: "Page", value: 1, min: 1 },
          ],
          submitLabel: "Add button",
          onChange(values, form) {
            showField(form, "url", values.action === "url");
            showField(form, "page", values.action === "page");
          },
          validate: (values) => (values.action === "url" && !/^(https?:|mailto:)/i.test(String(values.url)) ? "Enter a web address starting with https://" : null),
        });
        if (!v) return;
        caption = String(v.caption);
        action =
          v.action === "url" ? { kind: "url", url: String(v.url) } : v.action === "page" ? { kind: "page", page: Math.max(0, Number(v.page) - 1) } : { kind: v.action as "print" | "reset" };
      }
      await this.host.edit({ op: "field-add", page: g.page, field: { kind: fieldKind, rect: r, options, caption, action } });
      return;
    }
    if ((this.tool === "sign" || this.tool === "initials") && this.pendingSignature) {
      const png = this.pendingSignature;
      const { width, height } = await imageSize(png);
      const target = moved && box.width > 10 ? box : { x: sx, y: sy, width: this.tool === "sign" ? 150 : 60, height: 9999 };
      const k = Math.min(target.width / width, target.height / height);
      const r = { x: target.x, y: target.y, width: width * k, height: height * k };
      if (!(moved && box.width > 10)) r.y = sy - r.height / 2; // centre on the click
      await this.create(g.page, { type: "Stamp", rect: r, image: png, kindLabel: this.tool === "sign" ? "signature" : "initials" });
      return;
    }
    switch (this.tool) {
      case "callout": {
        // Too close to the tip for a box (the preview showed none): nothing is made.
        if (Math.hypot(ex - sx, ey - sy) < CALLOUT_MIN) break;
        // The box goes where the preview showed it; type into it with the leader drawn to it meanwhile.
        const pageSize = this.viewer.document!.pages[g.page];
        const start = this.calloutSize();
        const tip = g.start;
        let { rect, line } = placeCallout(tip, [ex, ey], start, pageSize);
        // A box beside the tip keeps its top as lines are added (as the finished callout does);
        // one above or below the tip keeps the side the leader meets.
        const upDown = calloutUpDown(tip, [ex, ey]);
        const top = rect.y;
        // Room to widen into without moving the side the leader meets (past it, the text wraps).
        const room = upDown ? pageSize.width : ex < sx ? rect.x + rect.width : pageSize.width - rect.x;
        const layer = this.viewer.pageLayer(g.page);
        const guide = document.createElementNS(SVG, "svg");
        guide.classList.add("draw-preview", "callout-guide");
        guide.setAttribute("viewBox", `0 0 ${pageSize.width} ${pageSize.height}`);
        guide.style.width = `${pageSize.width}px`;
        guide.style.height = `${pageSize.height}px`;
        const draw = () => (guide.innerHTML = calloutGuide(line, css(st.color), 1));
        draw();
        g.svg.innerHTML = "";
        layer?.append(guide);
        const measure = document.createElement("canvas").getContext("2d");
        let width = start.width;
        const place = (w: number, h: number) => {
          ({ rect, line } = placeCallout(tip, upDown ? [ex, ey] : [ex, top + h / 2], { width: w, height: h }, pageSize, upDown));
          draw();
        };
        const typed = await this.typeOnPage(g.page, rect, {
          fontSize: st.fontSize,
          font: boxFont(st.family),
          color: st.color,
          background: st.fill,
          tight: true,
          hold: true,
          // The box widens as you type, up to a limit, away from the side the leader meets.
          layout: (ta) => {
            if (!measure) return;
            measure.font = getComputedStyle(ta).font;
            const longest = Math.max(0, ...ta.value.split("\n").map((l) => measure.measureText(l).width));
            width = calloutWidth(longest, st.fontSize, room);
            place(width, rect.height);
            ta.style.left = `${rect.x}px`;
            ta.style.top = `${rect.y}px`;
            ta.style.width = `${rect.width}px`;
          },
          onResize: (height) => {
            place(width, height);
            const ta = this.typing ? this.pagesEl.querySelector<HTMLElement>(".inline-text:not(.held)") : null;
            if (ta) ta.style.top = `${rect.y}px`;
          },
        });
        const held = this.heldText;
        this.heldText = null;
        if (!typed) {
          guide.remove();
          break;
        }
        await this.create(g.page, { type: "FreeText", rect, contents: typed, fontSize: st.fontSize, font: boxFont(st.family), textColor: st.color, callout: line });
        // Swap the typed text for the finished callout only once the page shows it.
        await this.viewer.redrawn(g.page);
        guide.remove();
        held?.remove();
        break;
      }
      case "snapshot":
        if (moved && box.width > 4 && box.height > 4) this.host.snapshot(g.page, box);
        break;
      case "seal":
        this.setTool("select");
        if (moved && box.width > 20 && box.height > 12) this.host.signAndSeal(g.page, box);
        else this.host.notify("Drag a box where the seal and signature go.");
        break;
      case "vsearch":
        this.setTool("select");
        if (moved && box.width > 3 && box.height > 3) this.host.visualSearch(g.page, box);
        break;
      case "link":
        if (moved && box.width > 4 && box.height > 4) this.host.addLink(g.page, box);
        break;
      case "m-viewport":
        if (moved && box.width > 8 && box.height > 8) this.host.addViewport(g.page, box);
        break;
      case "m-radius":
      case "m-diameter":
        if (moved) await this.host.measure(g.page, this.tool === "m-radius" ? "radius" : "diameter", [g.start, [ex, ey]], st);
        break;
      case "m-distance":
      case "m-scale":
        if (moved) await this.host.measure(g.page, this.tool === "m-scale" ? "calibrate" : "distance", [g.start, [ex, ey]], st);
        if (this.tool === "m-scale") this.setTool("select");
        break;
      case "ink": {
        if (g.points.length < 2) break;
        const pressured = g.pressures.filter((p) => p >= 0);
        const varies = pressured.length > 3 && Math.max(...pressured) - Math.min(...pressured) > 0.15;
        if (varies) {
          // PDF ink strokes have one width, so a pressure stroke is saved as a filled outline.
          const outline = strokeOutline(g.points, g.pressures.map((p) => (p < 0 ? 0.5 : p)), st.width);
          await this.create(g.page, { type: "Polygon", vertices: outline, color: st.color, interior: st.color, borderWidth: 0, opacity: st.opacity });
        } else await this.create(g.page, { type: "Ink", ink: [simplify(g.points, 0.4)], color: st.color, borderWidth: st.width, opacity: st.opacity });
        break;
      }
      case "highlighter": {
        // A marker stroke: wide, flat ends, multiplied over the page so text stays readable.
        const pts = g.additive ? [g.start, [ex, ey] as Pt] : simplify(g.points, 0.6);
        if (pts.length < 2 || Math.hypot(pts[pts.length - 1][0] - pts[0][0], pts[pts.length - 1][1] - pts[0][1]) < 2) break;
        await this.create(g.page, { type: "Ink", ink: [pts], color: st.color, borderWidth: st.width, opacity: st.opacity, multiply: true });
        break;
      }
      case "line":
      case "arrow":
        if (moved)
          await this.create(g.page, {
            type: "Line",
            line: [g.start, [ex, ey]],
            lineEnds: (st.ends ?? ["None", this.tool === "arrow" ? "OpenArrow" : "None"]) as [string, string],
            color: st.color,
            borderWidth: st.width,
            opacity: st.opacity,
            dash: dashPattern(st.dash, st.width) ?? undefined,
          });
        break;
      case "rect":
      case "ellipse": {
        const r = moved ? box : { x: sx - 50, y: sy - 30, width: 100, height: 60 };
        await this.create(g.page, { type: this.tool === "rect" ? "Square" : "Circle", rect: r, color: st.color, interior: st.fill, borderWidth: st.width, opacity: st.opacity, dash: dashPattern(st.dash, st.width) ?? undefined });
        break;
      }
      case "text": {
        const r = moved && box.width > 20 ? box : { x: sx, y: sy - st.fontSize * 0.7, width: 200, height: Math.round(st.fontSize * 1.6) };
        const text = await this.typeOnPage(g.page, r, { fontSize: st.fontSize, font: boxFont(st.family), color: st.color, background: st.fill });
        if (!text) return;
        const lines = text.split("\n");
        r.height = Math.max(r.height, Math.round(lines.length * st.fontSize * 1.3 + 8));
        await this.create(g.page, { type: "FreeText", rect: r, contents: text, fontSize: st.fontSize, font: boxFont(st.family), textColor: st.color, opacity: st.opacity });
        break;
      }
      case "stamp": {
        const r = moved && box.width > 20 ? box : { x: sx - 80, y: sy - 25, width: 160, height: 50 };
        if (st.stamp === "custom") {
          const today = new Date().toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
          const who = this.host.author();
          const v = await openForm({
            title: "Custom stamp",
            fields: [
              { kind: "text", key: "title", label: "Stamp", value: "REVIEWED", required: true },
              { kind: "text", key: "sub", label: "Second line", value: [who && `by ${who}`, today].filter(Boolean).join(" · ") },
            ],
            submitLabel: "Place stamp",
          });
          if (!v) return;
          const lines = [String(v.title).toUpperCase(), String(v.sub)].filter((l) => l.trim());
          const width = Math.max(120, ...lines.map((l, i) => l.length * (i ? 6 : 11) + 20));
          await this.create(g.page, {
            type: "FreeText",
            rect: moved && box.width > 20 ? box : { x: sx - width / 2, y: sy - 22, width, height: lines.length > 1 ? 44 : 28 },
            contents: lines.join("\n"),
            fontSize: 14,
            textColor: st.color,
            borderWidth: 2,
            opacity: st.opacity,
          });
        } else if (st.stamp === "image") {
          const image = await pickImage();
          if (!image) return;
          await this.create(g.page, { type: "Stamp", rect: r, image, opacity: st.opacity });
        } else {
          await this.create(g.page, { type: "Stamp", rect: r, icon: st.stamp, color: st.color, opacity: st.opacity });
        }
        break;
      }
    }
  }

  private async create(page: number, spec: AnnotSpec, editAfter = false): Promise<void> {
    const author = this.host.author();
    const info = await this.host.edit({ op: "annot-add", page, spec: { ...spec, author: author || undefined } });
    const id = info?.createdId;
    // Every tool stays in hand after placing one markup (Esc or Select puts it down), so the new one isn't selected.
    if (id !== undefined && editAfter) {
      await this.reload([page]);
      this.select({ page, id });
      const a = this.selection;
      if (a) await this.editContents(a);
      // A note placed with the Note tool: ready for the next click.
      if (this.tool !== "select") this.select(null);
    }
  }

  // ---- Polygons -------------------------------------------------------------

  private addPolyPoint(page: number, pt: Pt): void {
    if (this.poly && this.poly.page !== page) this.finishPoly(false);
    if (!this.poly) {
      const layer = this.viewer.pageLayer(page);
      if (!layer) return;
      const svg = document.createElementNS(SVG, "svg");
      svg.classList.add("draw-preview");
      const size = this.viewer.document!.pages[page];
      svg.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
      svg.style.width = `${size.width}px`;
      svg.style.height = `${size.height}px`;
      layer.append(svg);
      this.poly = { page, pts: [], svg };
      const onMove = (e: PointerEvent) => {
        if (!this.poly) return this.pagesEl.removeEventListener("pointermove", onMove);
        const p = this.viewer.pointOnPage(page, e.clientX, e.clientY);
        const pts = this.poly.pts;
        const s = this.snapPt(page, [p.x, p.y], e, pts[pts.length - 1], pts.slice(0, 1));
        this.polyCursor = s.pt;
        this.drawPoly(s.pt);
        this.poly.svg.insertAdjacentHTML("beforeend", this.marker(s.pt, s.kind));
      };
      this.pagesEl.addEventListener("pointermove", onMove);
    }
    const last = this.poly.pts[this.poly.pts.length - 1];
    if (last && Math.hypot(last[0] - pt[0], last[1] - pt[1]) < 1) return;
    this.poly.pts.push(pt);
    this.drawPoly(pt);
    // Angles and arcs take exactly three points.
    if ((this.tool === "m-angle" || this.tool === "m-arc") && this.poly.pts.length === 3) this.finishPoly(true);
  }

  private drawPoly(cursor: Pt): void {
    if (!this.poly) return;
    const st = this.poly.resume?.style ?? this.style;
    const pts = [...this.poly.pts, cursor];
    const closed = !OPEN_POLY.has(this.tool);
    const page = this.poly.page;
    const color = css(st.color);
    const shape = this.tool === "m-arc" && pts.length === 3 ? arcPoints(pts[0], pts[1], pts[2]) : pts;
    const area = (this.tool === "m-area" || this.tool === "m-volume") && pts.length > 2;
    // The label as the finished measurement will have it (see layoutLabel).
    let label: LabelLayout | null = null;
    if (area) label = this.host.measureLabel(page, this.tool === "m-volume" ? "volume" : "area", pts);
    else if (this.tool === "m-perimeter" && pts.length > 1) label = this.host.measureLabel(page, "perimeter", pts);
    else if (this.tool === "m-angle" && pts.length === 3) label = this.host.measureLabel(page, "angle", pts);
    else if (this.tool === "m-arc" && pts.length === 3) label = this.host.measureLabel(page, "arc", shape);
    // Guidance next to the pointer while a three-point measurement is half done.
    const hint = (this.tool === "m-angle" || this.tool === "m-arc") && pts.length === 2 ? (this.tool === "m-arc" ? "Click a point on the arc" : "Click the corner") : "";
    const space = this.tool === "m-space";
    const fill = area ? `fill="${css(st.color.map((c) => 0.75 + c * 0.25) as RGB)}" fill-opacity="0.55"` : space ? `fill="${color}" fill-opacity="0.07"` : `fill="none"`;
    const dash = this.tool === "cloud" || this.tool === "m-cutout" ? "3 2" : space ? "5 3" : "";
    this.poly.svg.innerHTML =
      `<polyline points="${shape.map((p) => p.join(",")).join(" ")}${closed && pts.length > 2 ? " " + pts[0].join(",") : ""}" ${closed && pts.length > 2 ? fill : `fill="none"`} stroke="${color}" stroke-width="${space ? 1.2 : Math.max(st.width, 0.75)}" stroke-dasharray="${dash}"/>` +
      this.poly.pts.map((p) => `<circle cx="${p[0]}" cy="${p[1]}" r="2.5" fill="${color}"/>`).join("") +
      (label ? measureLabelEl(label, color) : "") +
      (hint ? `<text x="${cursor[0] + 8}" y="${cursor[1] - 8}" class="measure-readout" fill="${color}">${esc(hint)}</text>` : "");
  }

  private finishPoly(commit: boolean): void {
    const poly = this.poly;
    if (!poly) return;
    this.poly = null;
    const st = this.style;
    this.closeTyped();
    if (poly.resume) return void this.finishResume(poly, poly.resume, commit);
    const closed = !OPEN_POLY.has(this.tool);
    const need = this.tool === "m-angle" || this.tool === "m-arc" ? 3 : closed ? 3 : 2;
    if (!commit || poly.pts.length < need) return void poly.svg.remove();
    // The outline stays up until the page shows the finished markup.
    const hold = (p: Promise<unknown>) => void p.finally(() => this.clearWhenDrawn(poly.svg, poly.page));
    switch (this.tool) {
      case "m-perimeter":
      case "m-area":
      case "m-volume":
      case "m-angle":
        return hold(this.host.measure(poly.page, this.tool.slice(2) as MeasureKind, poly.pts, st));
      case "m-arc":
        return hold(this.host.measure(poly.page, "arc", arcPoints(poly.pts[0], poly.pts[1], poly.pts[2]), st));
      case "m-cutout":
        return hold(this.cutout(poly.page, poly.pts));
      case "m-space":
        poly.svg.remove();
        this.host.addSpace(poly.page, poly.pts);
        return;
    }
    hold(this.create(poly.page, {
      type: closed ? "Polygon" : "PolyLine",
      vertices: poly.pts,
      color: st.color,
      interior: closed ? st.fill : undefined,
      borderWidth: st.width,
      opacity: st.opacity,
      cloudy: this.tool === "cloud",
      // A cloud's scallops are its own pattern.
      dash: this.tool === "cloud" ? undefined : dashPattern(st.dash, st.width) ?? undefined,
      lineEnds: closed ? undefined : ((st.ends ?? ["None", "None"]) as [string, string]),
    }));
  }

  /** Save the points added to a shape that was being continued, then go back to the tool used before. */
  private async finishResume(poly: { page: number; pts: Pt[]; svg: SVGSVGElement }, r: Resume, commit: boolean): Promise<void> {
    void this.setTool(r.back);
    if (!commit || poly.pts.length <= r.from) return void poly.svg.remove();
    // Points added at the start were drawn backwards: store them start to end again (line ends stay put).
    const vertices = r.reversed ? [...poly.pts].reverse() : poly.pts;
    await this.host.edit({ op: "annot-update", page: poly.page, id: r.id, spec: { vertices } });
    this.clearWhenDrawn(poly.svg, poly.page);
    await this.reload([poly.page]);
    this.select({ page: poly.page, id: r.id });
  }

  /** The tool that draws more of an open shape (a polyline or a perimeter), or null when it can't be continued. */
  continueTool(a: AnnotData): ToolId | null {
    if (a.type !== "PolyLine" || !a.vertices || a.vertices.length < 2 || !a.editable || a.locked) return null;
    if (!a.measure) return "polyline";
    return a.measure.kind === "perimeter" ? "m-perimeter" : null;
  }

  /**
   * Go back to drawing a finished open shape: new clicks add points to the end
   * (or to the start when `fromStart`), and Enter, a double-click or a right-click
   * saves them into the same markup. Esc leaves it as it was.
   */
  async continueDrawing(page: number, id: number, fromStart = false): Promise<void> {
    const a = this.find(page, id);
    const tool = a && this.continueTool(a);
    if (!a || !tool) return;
    const back = this.tool;
    await this.setTool(tool);
    this.select(null);
    const pts = fromStart ? [...a.vertices!].reverse() : [...a.vertices!];
    const style: Style = { ...this.style, color: a.color ?? this.style.color, width: a.borderWidth || this.style.width, opacity: a.opacity ?? this.style.opacity };
    for (const p of pts) this.addPolyPoint(page, p);
    if (!this.poly) return;
    this.poly.resume = { id, from: pts.length, reversed: fromStart, style, back };
    this.drawPoly(pts[pts.length - 1]);
    this.host.notify(`Click to add points · Enter, double-click or right-click to finish · Esc to cancel`);
  }

  /** Finish the shape being drawn point by point, as Enter does (for a right-click). True when there was one. */
  finishDrawing(): boolean {
    if (!this.poly) return false;
    this.finishPoly(true);
    return true;
  }

  /**
   * Take a drawing's preview away once its page shows the finished markup. Taking it away
   * as soon as the edit was made left nothing on screen while the page was drawn again,
   * which on a slow computer looked like the markup took a second or more to appear.
   */
  private clearWhenDrawn(svg: Element, page: number): void {
    void this.viewer.redrawn(page, 10_000).then(() => svg.remove());
  }

  /** Cut a hole out of the area measurement the outline sits in. */
  private async cutout(page: number, pts: Pt[]): Promise<void> {
    const c: Pt = [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
    const target = (this.annots.get(page) ?? [])
      .filter((a) => a.measure && (a.measure.kind === "area" || a.measure.kind === "volume") && a.vertices && a.editable && inside(c, a.vertices))
      .pop();
    if (!target) {
      this.host.notify("Draw the cutout inside an area or volume measurement.");
      return;
    }
    if (await this.host.edit({ op: "measure-cutout", page, id: target.id, points: pts })) await this.reload([page]);
  }

  // ---- Typed lengths ----------------------------------------------------------

  /** Type an exact length for the next side: it's laid along the line to the pointer. */
  private openTyped(first: string): void {
    const poly = this.poly;
    if (!poly) return;
    const layer = this.viewer.pageLayer(poly.page);
    if (!layer) return;
    this.closeTyped();
    const last = poly.pts[poly.pts.length - 1];
    const at = this.polyCursor ?? [last[0] + 40, last[1]];
    const input = document.createElement("input");
    input.className = "typed-length";
    input.value = first;
    input.setAttribute("aria-label", "Length of the next side");
    input.placeholder = "length";
    input.style.left = `${at[0] + 10}px`;
    input.style.top = `${at[1] + 10}px`;
    layer.append(input);
    this.typed = input;
    input.focus();
    input.setSelectionRange(first.length, first.length);
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        this.closeTyped();
      } else if (e.key === "Enter") {
        e.preventDefault();
        const p = this.poly;
        const len = p ? this.host.parseLength(p.page, input.value, p.pts[p.pts.length - 1]) : null;
        if (!p || len === null) {
          input.classList.add("bad");
          return;
        }
        const from = p.pts[p.pts.length - 1];
        const to = this.polyCursor ?? [from[0] + 1, from[1]];
        let dx = to[0] - from[0];
        let dy = to[1] - from[1];
        const d = Math.hypot(dx, dy);
        if (d < 0.01) [dx, dy] = [1, 0];
        else [dx, dy] = [dx / d, dy / d];
        this.closeTyped();
        const pt: Pt = [from[0] + dx * len, from[1] + dy * len];
        this.polyCursor = pt;
        this.addPolyPoint(p.page, pt);
      }
    });
    input.addEventListener("input", () => input.classList.remove("bad"));
    input.addEventListener("blur", () => setTimeout(() => this.typed === input && this.closeTyped(), 150));
  }

  private closeTyped(): void {
    const t = this.typed;
    this.typed = null;
    t?.remove();
  }

  private onDoubleClick(e: MouseEvent): void {
    if (this.poly) {
      e.preventDefault();
      this.finishPoly(true);
      return;
    }
    // Double-clicking a markup is handled on its second press (see onPointerDown).
  }

  private onKey(e: KeyboardEvent): void {
    if (document.querySelector("dialog[open], .context-menu")) return;
    const t = e.target as HTMLElement;
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t?.isContentEditable) return;
    if (this.poly && this.poly.pts.length > 0 && /^[0-9.]$/.test(e.key) && this.tool !== "m-angle" && this.tool !== "m-cutout") {
      e.preventDefault();
      e.stopPropagation();
      this.openTyped(e.key);
    } else if (this.poly && e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      this.finishPoly(true);
    } else if (e.key === "Escape" && (this.poly || this.tool !== "select" || this.selected)) {
      e.preventDefault();
      e.stopPropagation();
      if (this.poly) this.finishPoly(false);
      else if (this.selected) this.select(null);
      else this.setTool("select");
    } else if ((e.key === "Delete" || e.key === "Backspace") && this.selected && !document.body.classList.contains("organizing")) {
      e.preventDefault();
      e.stopPropagation();
      void this.deleteSelected();
    } else if (e.key.startsWith("Arrow") && this.selected && this.tool === "select" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 10 : 1;
      void this.nudge(e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0, e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0);
    } else if ((e.ctrlKey || e.metaKey) && !e.altKey && ["c", "x", "d"].includes(e.key.toLowerCase()) && !e.shiftKey && this.selected && !window.getSelection()?.toString()) {
      const k = e.key.toLowerCase();
      e.preventDefault();
      e.stopPropagation();
      if (k === "d") void this.duplicateSelection();
      else this.copySelection(k === "x");
    } else if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "v" && markupClip && document.body.classList.contains("has-doc") && !document.body.classList.contains("organizing")) {
      e.preventDefault();
      e.stopPropagation();
      void this.paste(e.shiftKey);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && document.body.classList.contains("marking") && this.tool === "select") {
      e.preventDefault();
      e.stopPropagation();
      this.selectAllOnPage(this.viewer.currentPage);
    }
  }
}

interface Gesture {
  page: number;
  mode: "draw" | "move" | "resize" | "lasso";
  start: Pt;
  points: Pt[];
  /** Pen pressure per point (0–1), when a pen reports it. */
  pressures: number[];
  svg: SVGSVGElement;
  box?: HTMLElement;
  corner?: string;
  quads: number[][];
  pending: boolean;
  /** Box selection adds to what's already selected (Shift/Ctrl held). */
  additive?: boolean;
  /** Moving: the markups' own picture on each page, dragged in place of the selection box alone. */
  lifted?: { page: number; el: HTMLCanvasElement | null }[];
}

// ---- Helpers ------------------------------------------------------------------

export function typeName(type: string): string {
  const names: Record<string, string> = {
    Text: "Note", FreeText: "Text box", Line: "Line", Square: "Rectangle", Circle: "Ellipse", Polygon: "Polygon",
    PolyLine: "Polyline", Highlight: "Highlight", Underline: "Underline", StrikeOut: "Strikeout", Squiggly: "Squiggly",
    Ink: "Drawing", Stamp: "Stamp", Caret: "Insert text", FileAttachment: "Attachment", Redact: "Redaction",
  };
  return names[type] ?? type;
}

/** A markup's name as people know it: a callout, an arrow or a cloud rather than its PDF type. */
export function markupName(a: Pick<AnnotData, "type" | "callout" | "lineEnds" | "cloudy">): string {
  if (a.type === "FreeText" && a.callout?.length) return "Callout";
  if (a.type === "Line" && a.lineEnds?.some((e) => /Arrow/.test(e))) return "Arrow";
  if ((a.type === "Polygon" || a.type === "Square") && a.cloudy) return "Cloud";
  return typeName(a.type);
}

/** What it takes to draw a copy of a markup, moved by (dx, dy). */
/** Markups copied with Ctrl+C, relative to their centre. Shared by every open document. */
interface MarkupClip {
  specs: AnnotSpec[];
  measures: { kind: MeasureKind; pts: Pt[]; color: RGB | null; width: number; label?: { template: string; format?: LabelFormat } }[];
  center: Pt;
  page: number;
  /** How many times it has been pasted where it was copied from (each paste steps down and right). */
  pastes: number;
}
let markupClip: MarkupClip | null = null;

/** A markup spec moved by (dx, dy). */
function shiftSpec(s: AnnotSpec, dx: number, dy: number): AnnotSpec {
  const shift = (p: Pt): Pt => [p[0] + dx, p[1] + dy];
  return {
    ...s,
    rect: s.rect ? { ...s.rect, x: s.rect.x + dx, y: s.rect.y + dy } : undefined,
    quads: s.quads?.map((q) => q.map((v, i) => v + (i % 2 ? dy : dx))),
    vertices: s.vertices?.map(shift),
    ink: s.ink?.map((st) => st.map(shift)),
    line: s.line ? [shift(s.line[0]), shift(s.line[1])] : undefined,
    callout: s.callout?.map(shift),
  };
}

export function specOf(a: AnnotData, dx: number, dy: number): AnnotSpec {
  const shift = (p: Pt): Pt => [p[0] + dx, p[1] + dy];
  return {
    type: a.type,
    // Shapes defined by points take their bounds from those points.
    // A callout is made from its text box and its leader line.
    rect: a.quads || a.vertices || a.ink || a.line ? undefined : a.callout && a.textRect ? { ...a.textRect, x: a.textRect.x + dx, y: a.textRect.y + dy } : { ...a.rect, x: a.rect.x + dx, y: a.rect.y + dy },
    callout: a.callout?.map(shift),
    calloutPinned: a.calloutPinned || undefined,
    color: a.color,
    interior: a.interior,
    opacity: a.opacity,
    borderWidth: a.borderWidth,
    contents: a.contents,
    quads: a.quads?.map((q) => q.map((v, i) => v + (i % 2 ? dy : dx))),
    vertices: a.vertices?.map(shift),
    ink: a.ink?.map((s) => s.map(shift)),
    line: a.line ? [shift(a.line[0]), shift(a.line[1])] : undefined,
    lineEnds: a.lineEnds,
    dash: a.dash,
    cloudy: a.cloudy,
    icon: a.icon,
    fontSize: a.fontSize,
    font: a.font,
    textColor: a.textColor ?? undefined,
    hatch: a.hatch,
  };
}

function esc(t: string): string {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Is a point inside a polygon (even-odd)? */
function inside(p: Pt, poly: Pt[]): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/** The circular arc from a through b to c, as points along it. */
export function arcPoints(a: Pt, b: Pt, c: Pt, steps = 32): Pt[] {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-6) return [a, c];
  const sq = (p: Pt) => p[0] * p[0] + p[1] * p[1];
  const ux = (sq(a) * (b[1] - c[1]) + sq(b) * (c[1] - a[1]) + sq(c) * (a[1] - b[1])) / d;
  const uy = (sq(a) * (c[0] - b[0]) + sq(b) * (a[0] - c[0]) + sq(c) * (b[0] - a[0])) / d;
  const r = Math.hypot(a[0] - ux, a[1] - uy);
  const ang = (p: Pt) => Math.atan2(p[1] - uy, p[0] - ux);
  const a0 = ang(a);
  const norm = (t: number) => ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  let sweep = norm(ang(c) - a0);
  // Go the way that passes through b.
  if (norm(ang(b) - a0) > sweep) sweep -= 2 * Math.PI;
  const out: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = a0 + (sweep * i) / steps;
    out.push([ux + r * Math.cos(t), uy + r * Math.sin(t)]);
  }
  return out;
}

export function css(c: RGB): string {
  return `rgb(${c.map((v) => Math.round(v * 255)).join(",")})`;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function rectEl(x0: number, y0: number, x1: number, y1: number, attrs: string): string {
  return `<rect x="${Math.min(x0, x1)}" y="${Math.min(y0, y1)}" width="${Math.abs(x1 - x0)}" height="${Math.abs(y1 - y0)}" ${attrs}/>`;
}

/**
 * A text markup on one line (quad) as MuPDF draws it: a highlight with rounded ends bulging out
 * by about a sixth of its height, underline and strike-out lines 1/16 of the height thick, a
 * squiggle along the bottom, and a redaction's red outline.
 */
function textMarkPreview(tool: ToolId, q: number[], color: string, opacity: number): string {
  const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]];
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const h = y1 - y0;
  const lw = h / 16;
  switch (tool) {
    case "redact":
      return rectEl(x0, y0, x1, y1, `fill="none" stroke="${REDACT_MARK}" stroke-width="1"`);
    case "underline":
      return `<line x1="${x0}" y1="${y1 - h / 7}" x2="${x1}" y2="${y1 - h / 7}" stroke="${color}" stroke-width="${lw}" stroke-opacity="${opacity}"/>`;
    case "strikeout":
      return `<line x1="${x0}" y1="${y1 - (3 * h) / 7}" x2="${x1}" y2="${y1 - (3 * h) / 7}" stroke="${color}" stroke-width="${lw}" stroke-opacity="${opacity}"/>`;
    case "squiggly": {
      const step = h / 7;
      const pts: string[] = [];
      for (let x = x0, i = 0; x <= x1 + 0.01; x += step, i++) pts.push(`${x},${i % 2 ? y1 - step : y1}`);
      return `<polyline points="${pts.join(" ")}" fill="none" stroke="${color}" stroke-width="${lw}" stroke-opacity="${opacity}"/>`;
    }
    default: {
      const k = h * 0.2357;
      // The finished highlight is multiplied onto the page; the preview layer can't blend with
      // the page, so it's see-through instead to keep the text readable.
      return `<path d="M${x0},${y0} C${x0 - k},${y0 + k} ${x0 - k},${y1 - k} ${x0},${y1} L${x1},${y1} C${x1 + k},${y1 - k} ${x1 + k},${y0 + k} ${x1},${y0} Z" fill="${color}" fill-opacity="${Math.min(opacity, 0.45)}"/>`;
    }
  }
}

/** The red outline a redaction is marked with until it's applied (MuPDF draws it this colour). */
const REDACT_MARK = "#ff0000";

/** How far from its tip a callout's box has to be (in page units) before one is placed. */
const CALLOUT_MIN = 18;

/** A callout's tip while it's being placed: a small ring where the arrow will point. */
function calloutTip(p: Pt, color: string): string {
  return `<circle cx="${p[0]}" cy="${p[1]}" r="3" fill="none" stroke="${color}" stroke-width="1.2"/><circle cx="${p[0]}" cy="${p[1]}" r="0.9" fill="${color}"/>`;
}

/** A measurement's label as MuPDF draws the finished one: each line centred, on its baseline. */
function measureLabelEl(label: LabelLayout, color: string): string {
  const cx = label.center[0];
  return label.lines
    .map((line, i) => `<text x="${cx}" y="${label.baselines[i]}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="${label.size}" fill="${color}" stroke="none" xml:space="preserve">${esc(line)}</text>`)
    .join("");
}

/** A distance as the finished dimension line (see dimensionShape): ticks across both ends, the length in a gap along its middle. */
function dimensionPreview(start: Pt, end: Pt, text: string, color: string, w: number): string {
  if (Math.hypot(end[0] - start[0], end[1] - start[1]) < 0.5) return "";
  const [a, b] = readableLine(start, end);
  const d = dimensionShape(a, b, textWidth(text, 12), w);
  const seg = ([p, q]: [Pt, Pt]) => `<line x1="${p[0]}" y1="${p[1]}" x2="${q[0]}" y2="${q[1]}" stroke="${color}" stroke-width="${w}"/>`;
  const [ox, oy] = d.origin;
  return (
    d.segments.map(seg).join("") +
    d.ticks.map(seg).join("") +
    `<text x="${ox}" y="${oy}" font-family="Helvetica, Arial, sans-serif" font-size="12" fill="#000" stroke="none" xml:space="preserve" transform="rotate(${d.angle} ${ox} ${oy})">${esc(text)}</text>`
  );
}

/** A ready-made stamp's outline and words, for placing it. */
function stampPreview(r: Box, icon: string, color: string): string {
  const words = icon.replace(/([a-z])([A-Z])/g, "$1 $2").toUpperCase();
  const pad = r.height * 0.12;
  return (
    `<rect x="${r.x + pad / 2}" y="${r.y + pad / 2}" width="${Math.max(r.width - pad, 0)}" height="${Math.max(r.height - pad, 0)}" rx="${pad}" fill="none" stroke="${color}" stroke-width="${Math.max(r.height * 0.06, 0.75)}"/>` +
    `<text x="${r.x + r.width / 2}" y="${r.y + r.height / 2}" dy="0.36em" text-anchor="middle" font-family="'Times New Roman', Times, serif" font-weight="bold" font-size="${r.height * 0.6}" textLength="${r.width * 0.84}" lengthAdjust="spacingAndGlyphs" fill="${color}" stroke="none">${esc(words)}</text>`
  );
}


/** A callout's leader while it's being placed: the line and the open arrow at its tip. */
function calloutGuide(line: Pt[], color: string, width: number): string {
  const w = Math.max(width, 0.75);
  const [tip, next] = [line[0], line[1] ?? line[0]];
  return `<polyline points="${line.map((p) => p.join(",")).join(" ")}" fill="none" stroke="${color}" stroke-width="${w}"/>` + arrowHead(next[0], next[1], tip[0], tip[1], color, w);
}

function arrowHead(sx: number, sy: number, ex: number, ey: number, color: string, w: number): string {
  const [p1, tip, p2] = arrowHeadPoints([sx, sy], [ex, ey], w);
  return `<polyline points="${p1.join(",")} ${tip.join(",")} ${p2.join(",")}" fill="none" stroke="${color}" stroke-width="${w}"/>`;
}

/** Outline of a stroke whose width follows pen pressure (half width = base * (0.3 + pressure)). */
function strokeOutline(points: Pt[], pressures: number[], base: number): Pt[] {
  const pts: Pt[] = [];
  const pr: number[] = [];
  for (let i = 0; i < points.length; i++) {
    const last = pts[pts.length - 1];
    if (last && Math.hypot(points[i][0] - last[0], points[i][1] - last[1]) < 0.8) continue;
    pts.push(points[i]);
    pr.push(pressures[i]);
  }
  if (pts.length < 2) return [];
  const left: Pt[] = [];
  const right: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    const half = Math.max(0.3, base * (0.3 + pr[i]));
    const nx = (-dy / len) * half;
    const ny = (dx / len) * half;
    left.push([pts[i][0] + nx, pts[i][1] + ny]);
    right.push([pts[i][0] - nx, pts[i][1] - ny]);
  }
  return [...left, ...right.reverse()];
}

/** Drop points closer than `tol` to the line through their neighbours (Ramer–Douglas–Peucker). */
function simplify(points: Pt[], tol: number): Pt[] {
  if (points.length < 3) return points;
  const [a, b] = [points[0], points[points.length - 1]];
  let max = 0;
  let idx = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const d = Math.abs((b[1] - a[1]) * p[0] - (b[0] - a[0]) * p[1] + b[0] * a[1] - b[1] * a[0]) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1);
    if (d > max) {
      max = d;
      idx = i;
    }
  }
  if (max <= tol) return [a, b];
  return [...simplify(points.slice(0, idx + 1), tol).slice(0, -1), ...simplify(points.slice(idx), tol)];
}

function pickImage(): Promise<ArrayBuffer | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.addEventListener("change", async () => resolve(input.files?.[0] ? await input.files[0].arrayBuffer() : null));
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}

function loadStyles(): Record<ToolId, Style> {
  const styles = structuredClone(DEFAULTS);
  try {
    const saved = JSON.parse(localStorage.getItem("scottpdf.styles") ?? "{}") as Partial<Record<ToolId, Partial<Style>>>;
    for (const k of Object.keys(saved) as ToolId[]) if (styles[k]) Object.assign(styles[k], saved[k]);
  } catch {
    /* storage unavailable */
  }
  return styles;
}

function saveStyles(styles: Record<ToolId, Style>): void {
  try {
    localStorage.setItem("scottpdf.styles", JSON.stringify(styles));
  } catch {
    /* storage unavailable */
  }
}
