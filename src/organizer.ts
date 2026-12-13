// Organize mode: every page as a card in a grid. Select pages (click,
// Shift-click, Ctrl/Cmd-click), drag to reorder, and rotate, duplicate,
// delete, extract or insert pages.

import { Engine, RenderCancelled } from "./engine/client";
import type { DocumentInfo, EditOp } from "./engine/protocol";

const CARD = 168; // longest side of a thumbnail, CSS px

export interface OrganizerActions {
  edit(op: EditOp): Promise<unknown>;
  extract(pages: number[]): void;
  insertFiles(at: number): void;
  close(): void;
}

interface Card {
  el: HTMLDivElement;
  canvas: HTMLCanvasElement;
  rendered: boolean;
}

/** Touch-first screens drag pages with press-and-hold instead of the browser's drag and drop. */
const COARSE = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

export class Organizer {
  private info: DocumentInfo | null = null;
  private cards: Card[] = [];
  private selected = new Set<number>();
  private anchor = -1;
  private observer: IntersectionObserver | null = null;
  private dropIndex = -1;
  private buttons: Record<string, HTMLButtonElement> = {};

  constructor(
    private engine: Engine,
    private root: HTMLElement,
    private grid: HTMLElement,
    private status: HTMLElement,
    private actions: OrganizerActions,
  ) {
    for (const b of root.querySelectorAll<HTMLButtonElement>("[data-org]")) {
      this.buttons[b.dataset.org!] = b;
      b.addEventListener("click", () => this.run(b.dataset.org!));
    }
    grid.addEventListener("click", (e) => {
      if (e.target === grid) this.select([]);
    });
    grid.addEventListener("dragover", (e) => this.onDragOver(e));
    grid.addEventListener("dragleave", (e) => {
      if (!grid.contains(e.relatedTarget as Node)) this.setDrop(-1);
    });
    grid.addEventListener("drop", (e) => this.onDrop(e));
    // While a page is lifted, a finger drags it instead of scrolling the grid.
    grid.addEventListener("touchmove", (e) => this.touch?.lifted && e.preventDefault(), { passive: false });
    root.addEventListener("keydown", (e) => this.onKey(e));
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  get selection(): number[] {
    return [...this.selected].sort((a, b) => a - b);
  }

  open(info: DocumentInfo, focusPage: number): void {
    this.root.hidden = false;
    this.load(info);
    this.select([focusPage]);
    this.cards[focusPage]?.el.scrollIntoView({ block: "center" });
    this.grid.focus({ preventScroll: true });
  }

  close(): void {
    this.root.hidden = true;
    this.clear();
  }

  /** Rebuild after the document changed, keeping a sensible selection. */
  load(info: DocumentInfo, selection?: number[]): void {
    this.clear();
    this.info = info;
    this.observer = new IntersectionObserver((entries) => this.onVisible(entries), { root: this.grid, rootMargin: "400px 0px" });
    const frag = document.createDocumentFragment();
    info.pages.forEach((size, i) => {
      const el = document.createElement("div");
      el.className = "org-card";
      // Mouse: the browser's drag and drop. Touch: press and hold, then drag (below).
      el.draggable = !COARSE;
      el.addEventListener("pointerdown", (e) => this.onTouchDown(e, i, el));
      el.dataset.index = String(i);
      el.tabIndex = -1;
      el.setAttribute("role", "option");
      el.setAttribute("aria-label", `Page ${i + 1}`);
      const frame = document.createElement("div");
      frame.className = "org-frame";
      const k = CARD / Math.max(size.width, size.height);
      frame.style.width = `${Math.round(size.width * k)}px`;
      frame.style.height = `${Math.round(size.height * k)}px`;
      const canvas = document.createElement("canvas");
      frame.append(canvas);
      const label = document.createElement("span");
      label.className = "org-label";
      label.textContent = String(i + 1);
      el.append(frame, label);
      el.addEventListener("click", (e) => this.onClick(e, i));
      el.addEventListener("dblclick", () => {
        this.select([i]);
        this.actions.close();
      });
      el.addEventListener("dragstart", (e) => this.onDragStart(e, i));
      el.addEventListener("dragend", () => {
        this.grid.classList.remove("dragging");
        this.setDrop(-1);
      });
      frag.append(el);
      this.cards.push({ el, canvas, rendered: false });
      this.observer!.observe(el);
    });
    this.grid.append(frag);
    this.select((selection ?? []).filter((i) => i < info.pageCount));
  }

  private clear(): void {
    this.observer?.disconnect();
    for (let i = 0; i < this.cards.length; i++) this.engine.cancelRender(`o${i}`);
    this.cards = [];
    this.grid.replaceChildren();
    this.selected.clear();
  }

  private onVisible(entries: IntersectionObserverEntry[]): void {
    const info = this.info;
    if (!info) return;
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const i = Number((entry.target as HTMLElement).dataset.index);
      const card = this.cards[i];
      if (!card || card.rendered) continue;
      card.rendered = true;
      const size = info.pages[i];
      const scale = (CARD * (window.devicePixelRatio || 1)) / Math.max(size.width, size.height);
      this.engine
        .requestRender(`o${i}`, i, scale, 20_000 + i)
        .then((r) => {
          if (this.info !== info) return;
          card.canvas.width = r.width;
          card.canvas.height = r.height;
          card.canvas.getContext("2d")?.putImageData(new ImageData(new Uint8ClampedArray(r.pixels), r.width, r.height), 0, 0);
        })
        .catch((err) => {
          card.rendered = false;
          if (!(err instanceof RenderCancelled)) console.error(err);
        });
    }
  }

  // ---- Selection ------------------------------------------------------------

  private onClick(e: MouseEvent, i: number): void {
    if (e.shiftKey && this.anchor >= 0) {
      const [a, b] = this.anchor < i ? [this.anchor, i] : [i, this.anchor];
      const range = [...Array(b - a + 1).keys()].map((k) => a + k);
      this.select(e.ctrlKey || e.metaKey ? [...this.selected, ...range] : range, false);
    } else if (e.ctrlKey || e.metaKey) {
      const next = new Set(this.selected);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      this.select([...next]);
      this.anchor = i;
    } else {
      this.select([i]);
    }
  }

  select(pages: number[], setAnchor = true): void {
    this.selected = new Set(pages);
    this.cards.forEach((c, i) => {
      const on = this.selected.has(i);
      c.el.classList.toggle("selected", on);
      c.el.setAttribute("aria-selected", String(on));
    });
    if (setAnchor) this.anchor = pages.length ? pages[pages.length - 1] : -1;
    const n = this.selected.size;
    const total = this.info?.pageCount ?? 0;
    this.status.textContent = n ? `${n} of ${total} page${total === 1 ? "" : "s"} selected` : `${total} page${total === 1 ? "" : "s"}`;
    for (const key of ["rotate-left", "rotate-right", "duplicate", "delete", "extract"]) {
      if (this.buttons[key]) this.buttons[key].disabled = n === 0;
    }
  }

  // ---- Actions --------------------------------------------------------------

  /** Do an Organize action on the selected pages (also used by the right-click menu). */
  async run(action: string): Promise<void> {
    const info = this.info;
    if (!info) return;
    const sel = this.selection;
    const all = [...Array(info.pageCount).keys()];
    switch (action) {
      case "select-all":
        this.select(this.selected.size === info.pageCount ? [] : all);
        break;
      case "rotate-left":
      case "rotate-right":
        await this.actions.edit({ op: "rotate", pages: sel, degrees: action === "rotate-left" ? -90 : 90 });
        this.select(sel);
        break;
      case "duplicate": {
        // Put each copy right after its original.
        const order: number[] = [];
        for (const i of all) {
          order.push(i);
          if (this.selected.has(i)) order.push(i);
        }
        await this.actions.edit({ op: "rearrange", order, label: sel.length > 1 ? "Duplicate pages" : "Duplicate page" });
        this.select(sel.map((p, k) => p + k + 1));
        break;
      }
      case "delete": {
        if (sel.length === info.pageCount) {
          this.status.textContent = "A PDF needs at least one page.";
          return;
        }
        const order = all.filter((i) => !this.selected.has(i));
        await this.actions.edit({ op: "rearrange", order, label: sel.length > 1 ? `Delete ${sel.length} pages` : "Delete page" });
        this.select([]);
        break;
      }
      case "extract":
        this.actions.extract(sel);
        break;
      case "insert-blank": {
        const at = sel.length ? sel[sel.length - 1] + 1 : info.pageCount;
        const ref = info.pages[Math.max(0, at - 1)] ?? { width: 612, height: 792 };
        await this.actions.edit({ op: "insert-blank", at, width: ref.width, height: ref.height, count: 1 });
        this.select([at]);
        break;
      }
      case "insert-file":
        this.actions.insertFiles(sel.length ? sel[sel.length - 1] + 1 : info.pageCount);
        break;
      case "move-start":
      case "move-end": {
        const rest = all.filter((i) => !this.selected.has(i));
        const order = action === "move-start" ? [...sel, ...rest] : [...rest, ...sel];
        await this.actions.edit({ op: "rearrange", order, label: sel.length > 1 ? "Move pages" : "Move page" });
        this.select(action === "move-start" ? sel.map((_, k) => k) : sel.map((_, k) => rest.length + k));
        break;
      }
      case "reverse": {
        const target = sel.length > 1 ? sel : all;
        const reversed = [...target].reverse();
        const order = all.map((i) => (target.includes(i) ? reversed[target.indexOf(i)] : i));
        await this.actions.edit({ op: "rearrange", order, label: "Reverse pages" });
        this.select(sel);
        break;
      }
      case "done":
        this.actions.close();
        break;
    }
  }

  private onKey(e: KeyboardEvent): void {
    if (e.target instanceof HTMLInputElement) return;
    const mod = e.ctrlKey || e.metaKey;
    if ((e.key === "Delete" || e.key === "Backspace") && this.selected.size) {
      e.preventDefault();
      void this.run("delete");
    } else if (mod && e.key.toLowerCase() === "a") {
      e.preventDefault();
      this.select([...Array(this.info?.pageCount ?? 0).keys()]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (this.selected.size) this.select([]);
      else this.actions.close();
    } else if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && this.info) {
      e.preventDefault();
      const cur = this.anchor >= 0 ? this.anchor : 0;
      const next = Math.max(0, Math.min(this.info.pageCount - 1, cur + (e.key === "ArrowRight" ? 1 : -1)));
      this.onClick(new MouseEvent("click", { shiftKey: e.shiftKey }), next);
      if (!e.shiftKey) this.anchor = next;
      this.cards[next].el.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && this.selected.size) {
      e.preventDefault();
      this.actions.close();
    }
  }

  // ---- Drag to reorder ------------------------------------------------------

  /** Touch: hold a page for a moment, then drag it (and any selected with it). Let go without moving for its menu. */
  private touch: { id: number; i: number; el: HTMLElement; x: number; y: number; timer: number; lifted: boolean; moved: boolean } | null = null;

  private onTouchDown(e: PointerEvent, i: number, el: HTMLElement): void {
    if (e.pointerType !== "touch") return;
    this.endTouch();
    const t = { id: e.pointerId, i, el, x: e.clientX, y: e.clientY, lifted: false, moved: false, timer: 0 };
    t.timer = window.setTimeout(() => {
      t.lifted = true;
      if (!this.selected.has(i)) this.select([i]);
      el.classList.add("lifted");
      this.grid.classList.add("dragging");
      navigator.vibrate?.(8);
    }, 280);
    this.touch = t;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== t.id) return;
      if (!t.lifted) {
        // Moving before the hold: it's a scroll.
        if (Math.hypot(ev.clientX - t.x, ev.clientY - t.y) > 10) this.endTouch();
        return;
      }
      t.moved ||= Math.hypot(ev.clientX - t.x, ev.clientY - t.y) > 8;
      el.style.transform = `translate(${ev.clientX - t.x}px, ${ev.clientY - t.y}px)`;
      const under = document.elementsFromPoint(ev.clientX, ev.clientY).find((n) => n !== el && (n as HTMLElement).closest?.(".org-card") && !el.contains(n));
      const card = (under as HTMLElement | undefined)?.closest<HTMLElement>(".org-card");
      if (card && card !== el) {
        const j = Number(card.dataset.index);
        const r = card.getBoundingClientRect();
        this.setDrop(ev.clientX < r.left + r.width / 2 ? j : j + 1);
      }
      // Near the top or bottom edge: scroll the grid along.
      const g = this.grid.getBoundingClientRect();
      if (ev.clientY < g.top + 50) this.grid.scrollTop -= 12;
      else if (ev.clientY > g.bottom - 50) this.grid.scrollTop += 12;
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== t.id) return;
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      const wasLifted = t.lifted;
      const moved = t.moved;
      const at = this.dropIndex;
      this.endTouch();
      if (!wasLifted || ev.type === "pointercancel") return;
      if (!moved) {
        // Held and let go: the page's menu.
        el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: ev.clientX, clientY: ev.clientY }));
        // The lift that opens the menu isn't a tap on the menu item that opened under the finger.
        const swallow = (c: Event) => {
          c.stopPropagation();
          c.preventDefault();
        };
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 500);
        return;
      }
      if (at >= 0) void this.moveSelectionTo(at);
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
  }

  private endTouch(): void {
    const t = this.touch;
    if (!t) return;
    clearTimeout(t.timer);
    t.el.classList.remove("lifted");
    t.el.style.transform = "";
    this.grid.classList.remove("dragging");
    this.setDrop(-1);
    this.touch = null;
  }

  private onDragStart(e: DragEvent, i: number): void {
    if (!this.selected.has(i)) this.select([i]);
    e.dataTransfer!.effectAllowed = "move";
    e.dataTransfer!.setData("application/x-scottpdf-pages", this.selection.join(","));
    this.grid.classList.add("dragging");
  }

  private onDragOver(e: DragEvent): void {
    if (!e.dataTransfer?.types.includes("application/x-scottpdf-pages")) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    const card = (e.target as HTMLElement).closest<HTMLElement>(".org-card");
    if (!card) return;
    const i = Number(card.dataset.index);
    const r = card.getBoundingClientRect();
    this.setDrop(e.clientX < r.left + r.width / 2 ? i : i + 1);
  }

  private setDrop(index: number): void {
    if (index === this.dropIndex) return;
    for (const c of this.grid.querySelectorAll(".drop-before, .drop-after")) c.classList.remove("drop-before", "drop-after");
    this.dropIndex = index;
    if (index < 0) return;
    if (index < this.cards.length) this.cards[index].el.classList.add("drop-before");
    else this.cards[this.cards.length - 1]?.el.classList.add("drop-after");
  }

  private async onDrop(e: DragEvent): Promise<void> {
    if (!e.dataTransfer?.types.includes("application/x-scottpdf-pages") || !this.info) return;
    e.preventDefault();
    e.stopPropagation();
    const at = this.dropIndex;
    this.setDrop(-1);
    this.grid.classList.remove("dragging");
    if (at < 0) return;
    await this.moveSelectionTo(at);
  }

  /** Move the selected pages so they start at position `at`. */
  private async moveSelectionTo(at: number): Promise<void> {
    if (!this.info) return;
    const moving = this.selection;
    const all = [...Array(this.info.pageCount).keys()];
    const before = all.slice(0, at).filter((i) => !this.selected.has(i));
    const after = all.slice(at).filter((i) => !this.selected.has(i));
    const order = [...before, ...moving, ...after];
    if (order.every((p, i) => p === i)) return;
    await this.actions.edit({ op: "rearrange", order, label: moving.length > 1 ? "Move pages" : "Move page" });
    this.select(moving.map((_, k) => before.length + k));
  }
}
