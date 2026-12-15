// The document view: continuous pages, thumbnails, outline and zoom.
// Pages are drawn lazily: only pages on or near the screen are rendered,
// and pages far off screen release their pixels to keep memory low.

import { Engine, RenderCancelled } from "./engine/client";
import type { DocumentInfo, OutlineEntry, RenderResult, SearchHit, TextLine } from "./engine/protocol";

/** CSS pixels per PDF point at 100% zoom (96 dpi screen / 72 pt per inch). */
const PT_TO_PX = 96 / 72;
/** Largest bitmap we will ask for, in pixels, so huge drawings don't exhaust memory. */
const MAX_BITMAP_PIXELS = 24_000_000;
const PAGE_GAP = 16;
const PAGE_PADDING = 24;
const THUMB_WIDTH = 132;

export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 8;
const ZOOM_STEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6, 8];

export type ZoomMode = "fit-width" | "fit-page" | "custom";

const ZOOM_KEY = "scottpdf.zoomMode";

/**
 * How documents open: the whole page, unless the person chose Fit width
 * (remembered). Phones open at fit width, where a whole page is too small to read.
 */
export function defaultZoomMode(): "fit-width" | "fit-page" {
  try {
    const saved = localStorage.getItem(ZOOM_KEY);
    if (saved === "fit-width" || saved === "fit-page") return saved;
  } catch {
    /* storage unavailable */
  }
  return matchMedia("(max-width: 720px)").matches ? "fit-width" : "fit-page";
}

export function rememberZoomMode(mode: "fit-width" | "fit-page"): void {
  try {
    localStorage.setItem(ZOOM_KEY, mode);
  } catch {
    /* storage unavailable */
  }
}

interface PageView {
  index: number;
  el: HTMLDivElement;
  /** Holds the canvas and layers unrotated; turned with CSS when the view is rotated. */
  rot: HTMLDivElement;
  canvas: HTMLCanvasElement;
  /** Holds the text and search layers, laid out in PDF points and scaled with CSS. */
  layer: HTMLDivElement;
  textLayer: HTMLDivElement;
  hitLayer: HTMLDivElement;
  annotLayer: HTMLDivElement;
  textState: "none" | "loading" | "done";
  renderedScale: number;
  wantedScale: number;
  /** Goes up when a page is drawn with or without lifted markups, so an older bitmap isn't shown over it. */
  gen?: number;
}

interface ThumbView {
  el: HTMLButtonElement;
  canvas: HTMLCanvasElement;
  rendered: boolean;
}

export interface ViewerElements {
  scroller: HTMLElement;
  pages: HTMLElement;
  thumbs: HTMLElement;
  outline: HTMLElement;
}

export interface ViewerEvents {
  onPageChange(page: number, count: number): void;
  onZoomChange(zoom: number, mode: ZoomMode): void;
  /** A page came near the screen; its annotation layer can be filled. */
  onPageShown?(page: number, layer: HTMLElement): void;
  /** A page went far off screen; its annotation layer can be emptied. */
  onPageHidden?(page: number, layer: HTMLElement): void;
  /** Draw the bookmarks panel yourself (e.g. to make it editable). */
  renderOutline?(entries: OutlineEntry[], container: HTMLElement): void;
}

export class Viewer {
  private info: DocumentInfo | null = null;
  private pages: PageView[] = [];
  private thumbs: ThumbView[] = [];
  private visible = new Set<number>();
  private pageObserver: IntersectionObserver | null = null;
  private thumbObserver: IntersectionObserver | null = null;
  private renderTimer = 0;
  private current = 0;
  zoom = 1;
  /** View rotation in degrees clockwise (0, 90, 180, 270). Doesn't change the file. */
  rotation = 0;
  mode: ZoomMode = "fit-width";

  constructor(
    private engine: Engine,
    private els: ViewerElements,
    private events: ViewerEvents,
  ) {
    els.scroller.addEventListener(
      "scroll",
      () => {
        this.updateCurrentPage();
        this.scheduleDetail();
      },
      { passive: true },
    );
    new ResizeObserver(() => {
      if (this.info && this.mode !== "custom") this.applyZoom(this.mode === "fit-width" ? this.fitWidthZoom() : this.fitPageZoom(), this.mode);
    }).observe(els.scroller);
    // Pinch to zoom on touch screens. While the fingers move, the pages are only
    // scaled and moved with a CSS transform (smooth, no re-layout); when they lift,
    // the real zoom is applied and the spot that was under the fingers stays there.
    const touches = new Map<number, { x: number; y: number }>();
    let pinch: { dist: number; zoom: number; m0: { x: number; y: number }; page: number; fx: number; fy: number; scale: number; m: { x: number; y: number } } | null = null;
    let pinchFrame = 0;
    const middle = () => {
      const [a, b] = [...touches.values()];
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    };
    const spread = () => {
      const [a, b] = [...touches.values()];
      return Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    };
    const startPinch = () => {
      if (!this.info || !this.pages.length) return;
      const m0 = middle();
      // The page under the fingers, and where on it they are (0..1).
      let page = this.current;
      for (const v of this.pages) {
        const r = v.el.getBoundingClientRect();
        if (m0.y >= r.top && m0.y <= r.bottom) {
          page = v.index;
          break;
        }
      }
      const r = this.pages[page].el.getBoundingClientRect();
      pinch = { dist: spread(), zoom: this.zoom, m0, page, fx: (m0.x - r.left) / r.width, fy: (m0.y - r.top) / r.height, scale: 1, m: m0 };
      const pr = els.pages.getBoundingClientRect();
      els.pages.style.transformOrigin = `${m0.x - pr.left}px ${m0.y - pr.top}px`;
      els.pages.style.willChange = "transform";
    };
    const endPinch = () => {
      const p = pinch;
      pinch = null;
      cancelAnimationFrame(pinchFrame);
      if (!p) return;
      const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, p.zoom * p.scale));
      // Apply the zoom with the transform still on, then line the spot back up and drop the transform in one go.
      this.applyZoom(zoom, "custom");
      els.pages.style.transform = "";
      els.pages.style.willChange = "";
      const view = this.pages[p.page];
      if (!view) return;
      const r = view.el.getBoundingClientRect();
      els.scroller.scrollLeft += r.left + p.fx * r.width - p.m.x;
      els.scroller.scrollTop += r.top + p.fy * r.height - p.m.y;
      this.updateCurrentPage();
    };
    let lastTap = { t: 0, x: 0, y: 0 };
    let tapStart = { t: 0, x: 0, y: 0, multi: false };
    els.scroller.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "touch") return;
      // A first finger starts afresh (in case a lift was never reported).
      if (e.isPrimary) touches.clear();
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 1) tapStart = { t: e.timeStamp, x: e.clientX, y: e.clientY, multi: false };
      if (touches.size === 2) {
        tapStart.multi = true;
        startPinch();
      }
    });
    // Double-tap the page: zoom in there; double-tap again: back to fit width.
    els.scroller.addEventListener("pointerup", (e) => {
      if (e.pointerType !== "touch" || tapStart.multi || e.timeStamp - tapStart.t > 250 || Math.hypot(e.clientX - tapStart.x, e.clientY - tapStart.y) > 12) return;
      const t = e.target as HTMLElement;
      if (els.pages.classList.contains("drawing") || t.closest(".annot-box, .form-layer > *, .pdf-link, input, textarea, button, select, .text-editor-box")) return;
      if (e.timeStamp - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
        lastTap = { t: 0, x: 0, y: 0 };
        const fit = this.fitWidthZoom();
        if (this.zoom > fit * 1.3) this.zoomAt(fit, e.clientX, e.clientY, "fit-width");
        else this.zoomAt(fit * 2.5, e.clientX, e.clientY);
        return;
      }
      lastTap = { t: e.timeStamp, x: e.clientX, y: e.clientY };
    });
    els.scroller.addEventListener("pointermove", (e) => {
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const p = pinch;
      if (!p || touches.size !== 2) return;
      const lo = ZOOM_MIN / p.zoom;
      const hi = ZOOM_MAX / p.zoom;
      p.scale = Math.min(hi, Math.max(lo, spread() / p.dist));
      p.m = middle();
      cancelAnimationFrame(pinchFrame);
      pinchFrame = requestAnimationFrame(() => {
        if (pinch !== p) return;
        els.pages.style.transform = `translate(${p.m.x - p.m0.x}px, ${p.m.y - p.m0.y}px) scale(${p.scale})`;
      });
    });
    // Two fingers belong to the pinch: the browser mustn't scroll at the same time.
    els.scroller.addEventListener("touchmove", (e) => e.touches.length > 1 && e.preventDefault(), { passive: false });
    const lift = (e: PointerEvent) => {
      if (!touches.delete(e.pointerId)) return;
      if (touches.size < 2 && pinch) endPinch();
    };
    els.scroller.addEventListener("pointerup", lift);
    els.scroller.addEventListener("pointercancel", lift);
    window.addEventListener("pointerup", lift, true);
    this.middlePan();
    // Safari's own pinch gestures: the app does the zooming, not the browser.
    for (const ev of ["gesturestart", "gesturechange"]) els.scroller.addEventListener(ev, (e) => e.preventDefault());
    els.scroller.addEventListener(
      "wheel",
      (e) => {
        if (!this.info || !(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.0025);
        // Trackpad pinch and Ctrl+wheel zoom around the pointer.
        this.zoomAt(this.zoom * factor, e.clientX, e.clientY);
      },
      { passive: false },
    );
  }

  /**
   * Hold the wheel (middle button) and drag to move around, the way CAD and Bluebeam do: the
   * sheet stays under the cursor, 1:1, from the first press. The browser's own middle-click
   * autoscroll (an icon, then scrolling at a speed set by how far the mouse is from it) is
   * turned off here, as is middle-click opening links or pasting on Linux.
   */
  private middlePan(): void {
    const scroller = this.els.scroller;
    let pan: { x: number; y: number; left: number; top: number } | null = null;
    const inside = (e: Event) => e.target instanceof Node && scroller.contains(e.target);
    const end = () => {
      if (!pan) return;
      pan = null;
      scroller.classList.remove("panning");
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("blur", end);
    };
    const move = (e: PointerEvent) => {
      if (!pan) return;
      // The button came up somewhere we didn't hear about (another window, a dialog).
      if (!(e.buttons & 4)) return end();
      scroller.scrollLeft = pan.left - (e.clientX - pan.x);
      scroller.scrollTop = pan.top - (e.clientY - pan.y);
    };
    const up = (e: PointerEvent) => {
      if (e.button === 1) end();
    };
    const start = (e: MouseEvent) => {
      if (pan || !this.info) return;
      pan = { x: e.clientX, y: e.clientY, left: scroller.scrollLeft, top: scroller.scrollTop };
      scroller.classList.add("panning");
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", up, true);
      window.addEventListener("blur", end);
    };
    // Start on pointerdown, in the capture phase, so nothing on the page can get in first. A
    // handler that cancels pointerdown also stops the browser sending mousedown, which is why
    // the browser's autoscroll sometimes didn't start on the first press.
    scroller.addEventListener("pointerdown", (e) => e.button === 1 && e.pointerType === "mouse" && start(e), true);
    // The browser starts autoscroll (and Linux pastes) from mousedown, so cancel it there.
    scroller.addEventListener(
      "mousedown",
      (e) => {
        if (e.button !== 1 || !inside(e)) return;
        e.preventDefault();
        start(e);
      },
      true,
    );
    // A middle press while another button is held comes as a pointermove whose button is the
    // middle one (and as a mousedown only if the first press wasn't cancelled).
    scroller.addEventListener("pointermove", (e) => e.button === 1 && e.buttons & 4 && e.pointerType === "mouse" && start(e), true);
    // A middle click mustn't open a link in a new tab.
    scroller.addEventListener("auxclick", (e) => e.button === 1 && e.preventDefault(), true);
    // With another button also held, the middle release comes as mouseup but no pointerup.
    window.addEventListener("mouseup", (e) => e.button === 1 && end(), true);
  }

  get pageCount(): number {
    return this.info?.pageCount ?? 0;
  }

  get currentPage(): number {
    return this.current;
  }

  /**
   * Show a document. With `keepView`, stay on the same page at the same zoom
   * (used after an edit changes the document).
   */
  load(info: DocumentInfo, keepView?: { page: number }): void {
    const { zoom, mode } = this;
    if (!keepView) this.rotation = 0;
    const scrollLeft = this.els.scroller.scrollLeft;
    this.clear();
    this.info = info;
    this.buildPages();
    this.buildThumbs();
    this.buildOutline(info.outline);
    if (keepView) {
      if (mode === "custom") this.applyZoom(zoom, "custom");
      else this.setMode(mode);
      const page = Math.min(keepView.page, info.pageCount - 1);
      this.current = -1;
      this.goTo(page);
      this.els.scroller.scrollLeft = scrollLeft;
    } else {
      const start = defaultZoomMode();
      this.applyZoom(start === "fit-page" ? this.fitPageZoom() : this.fitWidthZoom(), start);
      this.els.scroller.scrollTop = 0;
      this.current = -1;
      this.setCurrent(0);
    }
  }

  clear(): void {
    this.engine.cancelAllRenders();
    this.pageObserver?.disconnect();
    this.thumbObserver?.disconnect();
    this.pages = [];
    this.thumbs = [];
    this.visible.clear();
    this.els.pages.replaceChildren();
    this.els.thumbs.replaceChildren();
    this.els.outline.replaceChildren();
    this.hits.clear();
    this.activeHit = null;
    this.info = null;
  }

  /** CSS pixels per PDF point at the current zoom. */
  get scale(): number {
    return PT_TO_PX * this.zoom;
  }

  get document(): DocumentInfo | null {
    return this.info;
  }

  /** Which page is under a screen point, and where on it (page-relative points). */
  pageFromPoint(clientX: number, clientY: number, clamp = false): { page: number; x: number; y: number } | null {
    const el = (document.elementFromPoint(clientX, clientY) as HTMLElement | null)?.closest<HTMLElement>(".page");
    if (!el && !clamp) return null;
    return el ? this.pointOnPage(Number(el.dataset.index), clientX, clientY) : null;
  }

  pointOnPage(page: number, clientX: number, clientY: number): { page: number; x: number; y: number } {
    const r = this.pages[page].el.getBoundingClientRect();
    const { width: W, height: H } = this.info!.pages[page];
    const k = r.width / this.shownSize(page).width;
    const dx = (clientX - r.left) / k;
    const dy = (clientY - r.top) / k;
    switch (this.rotation) {
      case 90:
        return { page, x: dy, y: H - dx };
      case 180:
        return { page, x: W - dx, y: H - dy };
      case 270:
        return { page, x: W - dy, y: dx };
      default:
        return { page, x: dx, y: dy };
    }
  }

  pageLayer(page: number): HTMLElement | null {
    return this.pages[page]?.layer ?? null;
  }

  /** Markups left out of a page's bitmap while they're dragged (see lift()). */
  private lifted = new Map<number, { ids: number[] }>();

  /**
   * Draw a page without some markups, which are being dragged and shown on their own.
   * Resolves once the bitmaps are ready, with a function that puts them on screen (so the
   * caller can show the markups' own picture in the same frame); it does nothing once
   * drop() has been called for the page.
   */
  async lift(index: number, ids: number[]): Promise<() => void> {
    const view = this.pages[index];
    const entry = { ids };
    this.lifted.set(index, entry);
    if (!view || !this.visible.has(index) || !view.renderedScale) return () => {};
    const scale = view.renderedScale;
    const detail = view.el.querySelector<HTMLCanvasElement>("canvas.detail");
    const clip = detail?.dataset.clip ? (JSON.parse(detail.dataset.clip) as { x: number; y: number; width: number; height: number }) : undefined;
    const ideal = this.idealScale();
    const [page, sharp] = await Promise.all([
      this.engine.requestRender(`lp${index}`, index, scale, -2, undefined, { bitmap: true, cache: true, skip: ids }),
      detail && clip ? this.engine.requestRender(`ld${index}`, index, ideal, -2, clip, { bitmap: true, cache: true, skip: ids }).catch(() => null) : null,
    ]);
    return () => {
      if (this.lifted.get(index) !== entry || view.renderedScale !== scale) return;
      view.gen = (view.gen ?? 0) + 1;
      show(view.canvas, page);
      const d = view.el.querySelector<HTMLCanvasElement>("canvas.detail");
      if (sharp && d && d === detail) show(d, sharp);
      else d?.remove();
    };
  }

  /**
   * The dragged markups are put back (or have been moved, `redraw` false, and the edit
   * redraws the page). Wait for redrawn() before taking their picture away.
   */
  drop(index: number, redraw = true): void {
    const entry = this.lifted.get(index);
    if (!entry) return;
    this.lifted.delete(index);
    const view = this.pages[index];
    if (view) view.gen = (view.gen ?? 0) + 1;
    if (redraw) this.refresh([index], false);
  }

  /**
   * Redraw pages after their content changed (e.g. an annotation was added),
   * keeping the old pixels on screen until the new ones are ready.
   */
  refresh(pages?: number[], text = true): void {
    const list = pages ?? this.pages.map((p) => p.index);
    for (const i of list) {
      const view = this.pages[i];
      if (!view) continue;
      view.wantedScale = 0;
      view.renderedScale = 0;
      // Page text may have changed too (edited text, redaction, flattened layers).
      if (text && view.textState === "done") this.loadText(view);
      const thumb = this.thumbs[i];
      if (thumb?.rendered) {
        const size = this.info!.pages[i];
        const scale = (THUMB_WIDTH * (window.devicePixelRatio || 1)) / size.width;
        this.engine
          .requestRender(`t${i}`, i, scale, 10_000 + i)
          .then((r) => draw(thumb.canvas, r.width, r.height, r.pixels))
          .catch(ignoreCancel);
      }
    }
    this.scheduleRender();
    // Sharp detail drawn over the page at high zoom has to follow too.
    this.scheduleDetail();
  }

  /**
   * Resolves once a page refreshed with refresh() shows its new bitmap (or after `ms`), so
   * something drawn over it for the meantime can be taken away without a blink.
   */
  redrawn(index: number, ms = 1500): Promise<void> {
    const t0 = performance.now();
    return new Promise((resolve) => {
      const check = () => {
        const view = this.pages[index];
        // One more frame after the bitmap is drawn, so it's on screen.
        if (!view || view.renderedScale > 0 || !this.visible.has(index) || performance.now() - t0 > ms) requestAnimationFrame(() => resolve());
        else requestAnimationFrame(check);
      };
      check();
    });
  }

  /** Replace document info without rebuilding (same pages, same sizes). */
  update(info: DocumentInfo): void {
    this.info = info;
    this.thumbs.forEach((t, i) => {
      const l = t.el.querySelector(".thumb-label");
      if (l) l.textContent = this.thumbText(i);
    });
    this.els.outline.replaceChildren();
    this.buildOutline(info.outline);
  }

  /** A thumbnail's caption: its number, and its sheet label when it has one. */
  private thumbText(i: number): string {
    const l = this.info?.labels?.[i];
    return l && l !== String(i + 1) ? `${i + 1} · ${l}` : String(i + 1);
  }

  // ---- Zoom ---------------------------------------------------------------

  setZoom(zoom: number): void {
    this.applyZoom(zoom, "custom");
  }

  /** Zoom keeping the spot under a screen point where it is. */
  zoomAt(zoom: number, x: number, y: number, mode: ZoomMode = "custom"): void {
    if (!this.info || !this.pages.length) return;
    let view = this.pages[this.current];
    for (const v of this.pages) {
      const r = v.el.getBoundingClientRect();
      if (y >= r.top && y <= r.bottom) {
        view = v;
        break;
      }
    }
    const r0 = view.el.getBoundingClientRect();
    const fx = (x - r0.left) / r0.width;
    const fy = (y - r0.top) / r0.height;
    this.applyZoom(zoom, mode);
    const r = view.el.getBoundingClientRect();
    this.els.scroller.scrollLeft += r.left + fx * r.width - x;
    this.els.scroller.scrollTop += r.top + fy * r.height - y;
    this.updateCurrentPage();
  }

  setMode(mode: ZoomMode): void {
    if (mode === "fit-width") this.applyZoom(this.fitWidthZoom(), mode);
    else if (mode === "fit-page") this.applyZoom(this.fitPageZoom(), mode);
  }

  zoomIn(): void {
    const next = ZOOM_STEPS.find((z) => z > this.zoom + 0.001) ?? ZOOM_MAX;
    this.setZoom(next);
  }

  zoomOut(): void {
    const prev = [...ZOOM_STEPS].reverse().find((z) => z < this.zoom - 0.001) ?? ZOOM_MIN;
    this.setZoom(prev);
  }

  private availableWidth(): number {
    return Math.max(100, this.els.scroller.clientWidth - PAGE_PADDING * 2);
  }

  /** Two pages side by side. */
  spread = false;

  setSpread(on: boolean): void {
    this.spread = on;
    this.els.pages.classList.toggle("spread", on);
    if (this.info) this.setMode(this.mode === "custom" ? "fit-width" : this.mode);
  }

  private fitWidthZoom(): number {
    if (!this.info) return 1;
    const widest = Math.max(...this.info.pages.map((_, i) => this.shownSize(i).width));
    if (this.spread) return (this.availableWidth() - PAGE_GAP) / (2 * widest * PT_TO_PX);
    return this.availableWidth() / (widest * PT_TO_PX);
  }

  private fitPageZoom(): number {
    if (!this.info) return 1;
    const p = this.shownSize(this.info.pages[this.current] ? this.current : 0);
    const h = Math.max(100, this.els.scroller.clientHeight - PAGE_PADDING * 2);
    return Math.min(this.availableWidth() / (p.width * PT_TO_PX), h / (p.height * PT_TO_PX));
  }

  private applyZoom(zoom: number, mode: ZoomMode): void {
    if (!this.info) return;
    zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
    // Keep the same spot of the same page under the top of the view.
    const anchor = this.pages[this.current];
    const offsetInPage = anchor ? (this.els.scroller.scrollTop - anchor.el.offsetTop) / anchor.el.offsetHeight : 0;

    this.zoom = zoom;
    this.mode = mode;
    for (const view of this.pages) this.sizePage(view);

    if (anchor) {
      const target = anchor.el.offsetTop + offsetInPage * anchor.el.offsetHeight;
      this.els.scroller.scrollTop = mode === "fit-page" ? anchor.el.offsetTop - PAGE_PADDING : target;
    }
    this.events.onZoomChange(zoom, mode);
    this.scheduleRender();
    this.scheduleDetail();
  }

  // ---- Navigation ---------------------------------------------------------

  goTo(index: number): void {
    if (!this.info) return;
    index = Math.max(0, Math.min(this.info.pageCount - 1, index));
    const view = this.pages[index];
    this.els.scroller.scrollTop = view.el.offsetTop - PAGE_GAP;
    this.setCurrent(index);
  }

  next(): void {
    this.goTo(this.current + 1);
  }

  previous(): void {
    this.goTo(this.current - 1);
  }

  private updateCurrentPage(): void {
    if (!this.pages.length) return;
    const probe = this.els.scroller.scrollTop + this.els.scroller.clientHeight * 0.35;
    // Binary search for the last page whose top is above the probe line.
    let lo = 0;
    let hi = this.pages.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.pages[mid].el.offsetTop <= probe) lo = mid;
      else hi = mid - 1;
    }
    this.setCurrent(lo);
  }

  private setCurrent(index: number): void {
    if (index === this.current && this.thumbs[index]?.el.classList.contains("current")) return;
    this.thumbs[this.current]?.el.classList.remove("current");
    this.thumbs[this.current]?.el.removeAttribute("aria-current");
    this.current = index;
    const thumb = this.thumbs[index];
    if (thumb) {
      thumb.el.classList.add("current");
      thumb.el.setAttribute("aria-current", "page");
      thumb.el.scrollIntoView({ block: "nearest" });
    }
    this.events.onPageChange(index, this.pageCount);
  }

  // ---- Pages --------------------------------------------------------------

  private buildPages(): void {
    const info = this.info!;
    this.pageObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const index = Number((entry.target as HTMLElement).dataset.index);
          if (entry.isIntersecting) this.visible.add(index);
          else this.visible.delete(index);
        }
        this.scheduleRender();
      },
      { root: this.els.scroller, rootMargin: "100% 0px" },
    );
    const frag = document.createDocumentFragment();
    for (let i = 0; i < info.pageCount; i++) {
      const el = document.createElement("div");
      el.className = "page";
      el.dataset.index = String(i);
      el.setAttribute("role", "img");
      el.setAttribute("aria-label", `Page ${i + 1} of ${info.pageCount}`);
      const canvas = document.createElement("canvas");
      const size = info.pages[i];
      const layer = document.createElement("div");
      layer.className = "page-layer";
      layer.style.width = `${size.width}px`;
      layer.style.height = `${size.height}px`;
      const hitLayer = document.createElement("div");
      hitLayer.className = "hit-layer";
      const textLayer = document.createElement("div");
      textLayer.className = "text-layer";
      const annotLayer = document.createElement("div");
      annotLayer.className = "annot-layer";
      layer.append(hitLayer, textLayer, annotLayer);
      const rot = document.createElement("div");
      rot.className = "page-rot";
      rot.append(canvas, layer);
      el.append(rot);
      frag.append(el);
      const view: PageView = { index: i, el, rot, canvas, layer, textLayer, hitLayer, annotLayer, textState: "none", renderedScale: 0, wantedScale: 0 };
      const hits = this.hits.get(i);
      if (hits) this.paintHits(view, hits);
      this.pages.push(view);
      this.pageObserver.observe(el);
    }
    this.els.pages.append(frag);
  }

  private sizePage(view: PageView): void {
    const size = this.info!.pages[view.index];
    const k = PT_TO_PX * this.zoom;
    const w = Math.round(size.width * k);
    const h = Math.round(size.height * k);
    const turned = this.rotation % 180 !== 0;
    view.el.style.width = `${turned ? h : w}px`;
    view.el.style.height = `${turned ? w : h}px`;
    view.rot.style.width = `${w}px`;
    view.rot.style.height = `${h}px`;
    view.rot.style.transform =
      this.rotation === 90 ? `translate(${h}px, 0) rotate(90deg)` : this.rotation === 180 ? `translate(${w}px, ${h}px) rotate(180deg)` : this.rotation === 270 ? `translate(0, ${w}px) rotate(270deg)` : "";
    view.layer.style.transform = `scale(${k})`;
  }

  /** A page's size as shown, in points (width and height swap when turned 90°). */
  private shownSize(index: number): { width: number; height: number } {
    const p = this.info!.pages[index];
    return this.rotation % 180 ? { width: p.height, height: p.width } : p;
  }

  /** Turn the view by 90° steps without changing the document. */
  rotateView(delta: number): void {
    if (!this.info) return;
    const page = this.current;
    this.rotation = (((this.rotation + delta) % 360) + 360) % 360;
    this.els.pages.dataset.rotation = String(this.rotation);
    for (const c of this.els.pages.querySelectorAll("canvas.detail")) c.remove();
    if (this.mode === "custom") {
      for (const v of this.pages) this.sizePage(v);
    } else this.setMode(this.mode);
    this.goTo(page);
    this.scheduleDetail();
  }

  /** The scale a page would ideally be drawn at, before the memory cap. */
  private idealScale(): number {
    return PT_TO_PX * this.zoom * (window.devicePixelRatio || 1);
  }

  private detailTimer = 0;

  /** At high zoom on big pages, draw just the visible area at full sharpness. */
  private scheduleDetail(): void {
    clearTimeout(this.detailTimer);
    for (const c of this.els.pages.querySelectorAll<HTMLCanvasElement>("canvas.detail")) {
      if (Number(c.dataset.zoom) !== this.zoom) c.remove();
    }
    this.detailTimer = window.setTimeout(() => this.renderDetail(), 180);
  }

  private renderDetail(): void {
    if (!this.info) return;
    const ideal = this.idealScale();
    const view = this.els.scroller.getBoundingClientRect();
    for (const i of this.visible) {
      const pv = this.pages[i];
      if (!pv || this.targetScale(i) >= ideal * 0.97) continue;
      const r = pv.el.getBoundingClientRect();
      const x0 = Math.max(r.left, view.left);
      const y0 = Math.max(r.top, view.top);
      const x1 = Math.min(r.right, view.right);
      const y1 = Math.min(r.bottom, view.bottom);
      if (x1 <= x0 || y1 <= y0) continue;
      const k = r.width / this.shownSize(i).width; // CSS px per point
      // The visible area in page space (the view may be rotated).
      const a = this.pointOnPage(i, x0, y0);
      const b = this.pointOnPage(i, x1, y1);
      const clip = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
      const zoom = this.zoom;
      const gen = pv.gen;
      this.engine
        .requestRender(`d${i}`, i, ideal, -1, clip, { bitmap: true, cache: true, skip: this.lifted.get(i)?.ids })
        .then((res) => {
          if (pv.gen !== gen) return void this.scheduleDetail();
          if (this.zoom !== zoom || !this.visible.has(i)) return;
          pv.el.querySelector("canvas.detail")?.remove();
          const c = document.createElement("canvas");
          c.className = "detail";
          c.dataset.zoom = String(zoom);
          c.dataset.clip = JSON.stringify(clip);
          Object.assign(c.style, { left: `${clip.x * k}px`, top: `${clip.y * k}px`, width: `${clip.width * k}px`, height: `${clip.height * k}px` });
          show(c, res);
          pv.canvas.after(c);
        })
        .catch(ignoreCancel);
    }
  }

  private targetScale(index: number): number {
    const size = this.info!.pages[index];
    let scale = PT_TO_PX * this.zoom * (window.devicePixelRatio || 1);
    const pixels = size.width * size.height * scale * scale;
    if (pixels > MAX_BITMAP_PIXELS) scale *= Math.sqrt(MAX_BITMAP_PIXELS / pixels);
    return scale;
  }

  private scheduleRender(): void {
    cancelAnimationFrame(this.renderTimer);
    this.renderTimer = requestAnimationFrame(() => this.renderVisible());
  }

  private renderVisible(): void {
    if (!this.info) return;
    for (const view of this.pages) {
      if (this.visible.has(view.index)) {
        if (view.textState === "none") {
          this.loadText(view);
          this.events.onPageShown?.(view.index, view.annotLayer);
        }
        const scale = this.targetScale(view.index);
        if (Math.abs(view.renderedScale - scale) < 0.001 || Math.abs(view.wantedScale - scale) < 0.001) continue;
        view.wantedScale = scale;
        const gen = view.gen;
        const skip = this.lifted.get(view.index)?.ids;
        this.engine
          .requestRender(`p${view.index}`, view.index, scale, Math.abs(view.index - this.current), undefined, { bitmap: true, cache: true, skip })
          .then((r) => {
            if (view.gen !== gen && view.wantedScale === scale) {
              // Drawn before markups were lifted or put back: draw it again.
              view.wantedScale = 0;
              this.scheduleRender();
              return;
            }
            if (view.wantedScale !== scale || !this.visible.has(view.index)) return;
            // Keep the old bitmap visible while a refreshed one is drawn.
            show(view.canvas, r);
            view.renderedScale = scale;
            view.el.classList.add("rendered");
          })
          .catch((err) => {
            if (err instanceof RenderCancelled) return;
            if (view.wantedScale === scale) view.wantedScale = 0;
            console.error(err);
          });
      } else if (view.renderedScale || view.wantedScale || view.textState === "done") {
        // Off screen: stop any pending work and free the bitmap and text.
        view.textLayer.replaceChildren();
        if (view.textState !== "none") this.events.onPageHidden?.(view.index, view.annotLayer);
        view.textState = "none";
        this.engine.cancelRender(`p${view.index}`);
        clearCanvas(view.canvas);
        view.el.querySelector("canvas.detail")?.remove();
        view.renderedScale = 0;
        view.wantedScale = 0;
        view.el.classList.remove("rendered");
      }
    }
  }

  // ---- Text layer ---------------------------------------------------------
  // Invisible text placed exactly over the rendered page, so the browser's own
  // selection, copy and accessibility tools work on PDF text.

  private loadText(view: PageView): void {
    view.textState = "loading";
    const info = this.info;
    this.engine
      .call("text", { page: view.index })
      .then((lines) => {
        if (this.info !== info || view.textState !== "loading") return;
        buildTextLayer(view.textLayer, lines);
        view.textState = "done";
      })
      .catch((err) => {
        view.textState = "none";
        console.error(err);
      });
  }

  // ---- Search highlights --------------------------------------------------

  private hits = new Map<number, SearchHit[]>();
  private activeHit: { page: number; index: number } | null = null;

  /** Show the search matches for one page. */
  setPageHits(page: number, hits: SearchHit[]): void {
    if (hits.length) this.hits.set(page, hits);
    else this.hits.delete(page);
    const view = this.pages[page];
    if (view) this.paintHits(view, hits);
  }

  clearHits(): void {
    for (const page of this.hits.keys()) this.pages[page]?.hitLayer.replaceChildren();
    this.hits.clear();
    this.activeHit = null;
  }

  /** Mark one match as the current one and scroll it into view. */
  setActiveHit(page: number, index: number): void {
    if (this.activeHit) this.markActive(this.activeHit, false);
    this.activeHit = { page, index };
    this.markActive(this.activeHit, true);
    const rect = this.hits.get(page)?.[index]?.[0];
    const view = this.pages[page];
    if (!rect || !view) return;
    const k = PT_TO_PX * this.zoom;
    const scroller = this.els.scroller;
    const top = view.el.offsetTop + rect.y * k;
    const left = view.el.offsetLeft + rect.x * k;
    if (top < scroller.scrollTop + 40 || top + rect.height * k > scroller.scrollTop + scroller.clientHeight - 40) {
      scroller.scrollTop = top - scroller.clientHeight / 3;
    }
    if (left < scroller.scrollLeft || left + rect.width * k > scroller.scrollLeft + scroller.clientWidth) {
      scroller.scrollLeft = left - scroller.clientWidth / 3;
    }
  }

  private markActive(hit: { page: number; index: number }, on: boolean): void {
    const marks = this.pages[hit.page]?.hitLayer.querySelectorAll(`[data-hit="${hit.index}"]`) ?? [];
    for (const m of marks) m.classList.toggle("active", on);
  }

  private paintHits(view: PageView, hits: SearchHit[]): void {
    const frag = document.createDocumentFragment();
    hits.forEach((hit, i) => {
      for (const r of hit) {
        const mark = document.createElement("div");
        mark.className = "hit";
        mark.dataset.hit = String(i);
        mark.style.left = `${r.x}px`;
        mark.style.top = `${r.y}px`;
        mark.style.width = `${r.width}px`;
        mark.style.height = `${r.height}px`;
        if (this.activeHit?.page === view.index && this.activeHit.index === i) mark.classList.add("active");
        frag.append(mark);
      }
    });
    view.hitLayer.replaceChildren(frag);
  }

  // ---- Thumbnails ---------------------------------------------------------

  private buildThumbs(): void {
    const info = this.info!;
    this.thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const i = Number((entry.target as HTMLElement).dataset.index);
          const thumb = this.thumbs[i];
          if (thumb.rendered) continue;
          thumb.rendered = true;
          const size = info.pages[i];
          const scale = (THUMB_WIDTH * (window.devicePixelRatio || 1)) / size.width;
          this.engine
            .requestRender(`t${i}`, i, scale, 10_000 + i)
            .then((r) => draw(thumb.canvas, r.width, r.height, r.pixels))
            .catch((err) => {
              thumb.rendered = false;
              ignoreCancel(err);
            });
        }
      },
      { root: this.els.thumbs, rootMargin: "200px 0px" },
    );
    const frag = document.createDocumentFragment();
    for (let i = 0; i < info.pageCount; i++) {
      const size = info.pages[i];
      const el = document.createElement("button");
      el.type = "button";
      el.className = "thumb";
      el.dataset.index = String(i);
      el.setAttribute("aria-label", `Go to page ${i + 1}`);
      const frame = document.createElement("span");
      frame.className = "thumb-frame";
      frame.style.aspectRatio = `${size.width} / ${size.height}`;
      const canvas = document.createElement("canvas");
      frame.append(canvas);
      const label = document.createElement("span");
      label.className = "thumb-label";
      label.textContent = this.thumbText(i);
      el.append(frame, label);
      el.addEventListener("click", () => this.goTo(i));
      frag.append(el);
      this.thumbs.push({ el, canvas, rendered: false });
      this.thumbObserver.observe(el);
    }
    this.els.thumbs.append(frag);
    this.thumbs[0]?.el.classList.add("current");
  }

  // ---- Outline ------------------------------------------------------------

  private buildOutline(entries: OutlineEntry[]): void {
    if (this.events.renderOutline) {
      this.events.renderOutline(entries, this.els.outline);
      return;
    }
    if (!entries.length) {
      const empty = document.createElement("p");
      empty.className = "sidebar-empty";
      empty.textContent = "This document has no bookmarks.";
      this.els.outline.append(empty);
      return;
    }
    this.els.outline.append(this.outlineList(entries));
  }

  private outlineList(entries: OutlineEntry[]): HTMLUListElement {
    const ul = document.createElement("ul");
    for (const entry of entries) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "outline-item";
      const title = document.createElement("span");
      title.textContent = entry.title;
      btn.append(title);
      if (entry.page !== null) {
        const num = document.createElement("span");
        num.className = "outline-page";
        num.textContent = String(entry.page + 1);
        btn.append(num);
        btn.addEventListener("click", () => this.goTo(entry.page!));
      } else {
        btn.disabled = true;
      }
      li.append(btn);
      if (entry.children.length) li.append(this.outlineList(entry.children));
      ul.append(li);
    }
    return ul;
  }
}

/**
 * Show a page bitmap. A bitmap made in the worker is handed to the canvas as it is: no copy,
 * and the browser doesn't have to send a big 2D canvas to the screen again on every frame
 * (which, on computers without graphics acceleration, made drawing over a page lag).
 */
export function show(canvas: HTMLCanvasElement, r: RenderResult): void {
  const ctx = r.bitmap && !twoD.has(canvas) ? canvas.getContext("bitmaprenderer") : null;
  if (r.bitmap && ctx) {
    bitmapped.add(canvas);
    canvas.width = r.width;
    canvas.height = r.height;
    ctx.transferFromImageBitmap(r.bitmap);
    return;
  }
  if (r.bitmap) {
    canvas.width = r.width;
    canvas.height = r.height;
    canvas.getContext("2d")?.drawImage(r.bitmap, 0, 0);
    twoD.add(canvas);
    r.bitmap.close();
    return;
  }
  if (bitmapped.has(canvas)) {
    // This canvas takes bitmaps only (the worker couldn't make one this time).
    void createImageBitmap(new ImageData(new Uint8ClampedArray(r.pixels), r.width, r.height)).then((bitmap) => show(canvas, { ...r, bitmap }));
    return;
  }
  twoD.add(canvas);
  draw(canvas, r.width, r.height, r.pixels);
}

/** Canvases showing worker-made bitmaps, and ones drawn with a 2D context (a canvas can only ever have one kind). */
const bitmapped = new WeakSet<HTMLCanvasElement>();
const twoD = new WeakSet<HTMLCanvasElement>();

/** Free a page canvas's bitmap. */
function clearCanvas(canvas: HTMLCanvasElement): void {
  if (bitmapped.has(canvas)) canvas.getContext("bitmaprenderer")?.transferFromImageBitmap(null);
  canvas.width = 0;
  canvas.height = 0;
}

function draw(canvas: HTMLCanvasElement, width: number, height: number, pixels: ArrayBuffer): void {
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
}

let measureCtx: CanvasRenderingContext2D | null = null;

function buildTextLayer(container: HTMLElement, lines: TextLine[]): void {
  measureCtx ??= document.createElement("canvas").getContext("2d");
  const frag = document.createDocumentFragment();
  for (const line of lines) {
    const span = document.createElement("span");
    span.textContent = line.text;
    const family = line.family === "serif" ? "serif" : line.family === "monospace" ? "monospace" : "sans-serif";
    const font = `${line.italic ? "italic " : ""}${line.bold ? "bold " : ""}${line.size}px ${family}`;
    span.style.font = font;
    span.style.left = `${line.x}px`;
    span.style.top = `${line.y}px`;
    span.style.lineHeight = `${line.height}px`;
    span.style.height = `${line.height}px`;
    let transform = "";
    const angle = Math.atan2(line.dir[1], line.dir[0]);
    if (Math.abs(angle) > 0.01) transform += `rotate(${angle}rad) `;
    if (measureCtx) {
      measureCtx.font = font;
      const measured = measureCtx.measureText(line.text).width;
      const length = Math.abs(angle) > 0.01 ? Math.hypot(line.width, line.height) : line.width;
      if (measured > 0) transform += `scaleX(${length / measured})`;
    }
    if (transform) span.style.transform = transform;
    frag.append(span, document.createElement("br"));
  }
  container.replaceChildren(frag);
}

function ignoreCancel(err: unknown): void {
  if (!(err instanceof RenderCancelled)) console.error(err);
}
