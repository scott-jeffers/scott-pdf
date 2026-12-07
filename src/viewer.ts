// The document view: continuous pages, thumbnails, outline and zoom.
// Pages are drawn lazily: only pages on or near the screen are rendered,
// and pages far off screen release their pixels to keep memory low.

import { Engine, RenderCancelled } from "./engine/client";
import type { DocumentInfo, OutlineEntry } from "./engine/protocol";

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

interface PageView {
  index: number;
  el: HTMLDivElement;
  canvas: HTMLCanvasElement;
  renderedScale: number;
  wantedScale: number;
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
  mode: ZoomMode = "fit-width";

  constructor(
    private engine: Engine,
    private els: ViewerElements,
    private events: ViewerEvents,
  ) {
    els.scroller.addEventListener("scroll", () => this.updateCurrentPage(), { passive: true });
    new ResizeObserver(() => {
      if (this.info && this.mode !== "custom") this.applyZoom(this.mode === "fit-width" ? this.fitWidthZoom() : this.fitPageZoom(), this.mode);
    }).observe(els.scroller);
    els.scroller.addEventListener(
      "wheel",
      (e) => {
        if (!this.info || !(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.0025);
        this.setZoom(this.zoom * factor);
      },
      { passive: false },
    );
  }

  get pageCount(): number {
    return this.info?.pageCount ?? 0;
  }

  get currentPage(): number {
    return this.current;
  }

  load(info: DocumentInfo): void {
    this.clear();
    this.info = info;
    this.buildPages();
    this.buildThumbs();
    this.buildOutline(info.outline);
    this.applyZoom(this.fitWidthZoom(), "fit-width");
    this.els.scroller.scrollTop = 0;
    this.current = 0;
    this.events.onPageChange(0, info.pageCount);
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
    this.info = null;
  }

  // ---- Zoom ---------------------------------------------------------------

  setZoom(zoom: number): void {
    this.applyZoom(zoom, "custom");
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

  private fitWidthZoom(): number {
    if (!this.info) return 1;
    const widest = Math.max(...this.info.pages.map((p) => p.width));
    return this.availableWidth() / (widest * PT_TO_PX);
  }

  private fitPageZoom(): number {
    if (!this.info) return 1;
    const p = this.info.pages[this.current] ?? this.info.pages[0];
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
      el.append(canvas);
      frag.append(el);
      const view: PageView = { index: i, el, canvas, renderedScale: 0, wantedScale: 0 };
      this.pages.push(view);
      this.pageObserver.observe(el);
    }
    this.els.pages.append(frag);
  }

  private sizePage(view: PageView): void {
    const size = this.info!.pages[view.index];
    view.el.style.width = `${Math.round(size.width * PT_TO_PX * this.zoom)}px`;
    view.el.style.height = `${Math.round(size.height * PT_TO_PX * this.zoom)}px`;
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
        const scale = this.targetScale(view.index);
        if (Math.abs(view.renderedScale - scale) < 0.001 || Math.abs(view.wantedScale - scale) < 0.001) continue;
        view.wantedScale = scale;
        this.engine
          .requestRender(`p${view.index}`, view.index, scale, Math.abs(view.index - this.current))
          .then((r) => {
            if (view.wantedScale !== scale || !this.visible.has(view.index)) return;
            draw(view.canvas, r.width, r.height, r.pixels);
            view.renderedScale = scale;
            view.el.classList.add("rendered");
          })
          .catch((err) => {
            if (err instanceof RenderCancelled) return;
            if (view.wantedScale === scale) view.wantedScale = 0;
            console.error(err);
          });
      } else if (view.renderedScale || view.wantedScale) {
        // Off screen: stop any pending work and free the bitmap.
        this.engine.cancelRender(`p${view.index}`);
        view.canvas.width = 0;
        view.canvas.height = 0;
        view.renderedScale = 0;
        view.wantedScale = 0;
        view.el.classList.remove("rendered");
      }
    }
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
      label.textContent = String(i + 1);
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

function draw(canvas: HTMLCanvasElement, width: number, height: number, pixels: ArrayBuffer): void {
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
}

function ignoreCancel(err: unknown): void {
  if (!(err instanceof RenderCancelled)) console.error(err);
}
