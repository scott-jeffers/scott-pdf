// Find in document: searches page by page in the engine, so results appear
// as they are found and a new query cancels the old one immediately.

import type { Engine } from "./engine/client";
import type { Viewer } from "./viewer";

interface Match {
  page: number;
  index: number;
}

export interface SearchElements {
  bar: HTMLElement;
  input: HTMLInputElement;
  count: HTMLElement;
  prev: HTMLButtonElement;
  next: HTMLButtonElement;
  close: HTMLButtonElement;
  toggle: HTMLElement;
  matchCase: HTMLElement;
  wholeWord: HTMLElement;
  replaceToggle: HTMLElement;
  replaceRow: HTMLElement;
  replaceInput: HTMLInputElement;
  replaceAll: HTMLElement;
}

export type ReplaceHandler = (find: string, replace: string, matchCase: boolean, wholeWord: boolean) => Promise<void>;

export class Search {
  private matches: Match[] = [];
  private current = -1;
  private run = 0;
  private query = "";
  private searching = false;
  private debounce = 0;

  constructor(
    private engine: Engine,
    private viewer: Viewer,
    private els: SearchElements,
    private onReplace: ReplaceHandler,
  ) {
    const toggle = (el: HTMLElement, after: () => void) =>
      el.addEventListener("click", () => {
        el.setAttribute("aria-pressed", String(el.getAttribute("aria-pressed") !== "true"));
        after();
      });
    // Esc closes the bar from any of its controls.
    els.bar.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && e.target !== els.input && e.target !== els.replaceInput) {
        e.stopPropagation();
        this.close();
      }
    });
    toggle(els.matchCase, () => void this.start(els.input.value));
    toggle(els.wholeWord, () => void this.start(els.input.value));
    toggle(els.replaceToggle, () => {
      els.replaceRow.hidden = els.replaceToggle.getAttribute("aria-pressed") !== "true";
      if (!els.replaceRow.hidden) els.replaceInput.focus();
    });
    els.replaceAll.addEventListener("click", async () => {
      const find = els.input.value.trim();
      if (!find) return;
      await this.onReplace(find, els.replaceInput.value, this.matchCase, this.wholeWord);
      void this.start(els.input.value);
    });
    els.replaceInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") els.replaceAll.click();
      if (e.key === "Escape") this.close();
    });
    els.input.addEventListener("input", () => {
      clearTimeout(this.debounce);
      this.debounce = window.setTimeout(() => void this.start(els.input.value), 200);
    });
    els.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        clearTimeout(this.debounce);
        if (els.input.value.trim() !== this.query) void this.start(els.input.value);
        else if (e.shiftKey) this.previous();
        else this.next();
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.close();
      }
    });
    els.next.addEventListener("click", () => this.next());
    els.prev.addEventListener("click", () => this.previous());
    els.close.addEventListener("click", () => this.close());
    els.toggle.addEventListener("click", () => (els.bar.hidden ? this.open() : this.close()));
  }

  private get matchCase(): boolean {
    return this.els.matchCase.getAttribute("aria-pressed") === "true";
  }

  private get wholeWord(): boolean {
    return this.els.wholeWord.getAttribute("aria-pressed") === "true";
  }

  get isOpen(): boolean {
    return !this.els.bar.hidden;
  }

  open(): void {
    this.els.bar.hidden = false;
    this.els.toggle.setAttribute("aria-pressed", "true");
    const selected = window.getSelection()?.toString().trim();
    if (selected && selected.length < 100 && !selected.includes("\n")) {
      this.els.input.value = selected;
      void this.start(selected);
    }
    this.els.input.focus();
    this.els.input.select();
  }

  /** Open the bar with this text and the Replace row showing. */
  openReplace(text: string): void {
    this.openWith(text);
    this.els.replaceToggle.setAttribute("aria-pressed", "true");
    this.els.replaceRow.hidden = false;
    this.els.replaceInput.value = text;
    this.els.replaceInput.focus();
    this.els.replaceInput.select();
  }

  /** Open the bar and search for this text. */
  openWith(text: string): void {
    this.els.bar.hidden = false;
    this.els.toggle.setAttribute("aria-pressed", "true");
    this.els.input.value = text;
    void this.start(text);
    this.els.input.focus();
  }

  close(): void {
    this.els.bar.hidden = true;
    this.els.toggle.setAttribute("aria-pressed", "false");
    this.reset();
    document.getElementById("scroller")?.focus({ preventScroll: true });
  }

  /** Search again after the document changed (an edit, undo or redo). */
  refresh(): void {
    if (this.isOpen && this.els.input.value.trim()) void this.start(this.els.input.value);
    else this.reset();
  }

  /** Forget results, e.g. when a new document opens. */
  reset(): void {
    this.run++;
    this.query = "";
    this.matches = [];
    this.current = -1;
    this.searching = false;
    this.viewer.clearHits();
    this.updateCount();
  }

  next(): void {
    if (!this.matches.length) return;
    this.select((this.current + 1) % this.matches.length);
  }

  previous(): void {
    if (!this.matches.length) return;
    this.select((this.current - 1 + this.matches.length) % this.matches.length);
  }

  private select(i: number): void {
    this.current = i;
    const m = this.matches[i];
    this.viewer.setActiveHit(m.page, m.index);
    this.updateCount();
  }

  private async start(raw: string): Promise<void> {
    const query = raw.trim();
    this.reset();
    this.query = query;
    if (!query || !this.viewer.pageCount) return;
    const run = this.run;
    const startPage = this.viewer.currentPage;
    const count = this.viewer.pageCount;
    this.searching = true;
    this.updateCount();
    for (let page = 0; page < count; page++) {
      let hits;
      try {
        hits = await this.engine.call("search", { page, query, matchCase: this.matchCase, wholeWord: this.wholeWord });
      } catch (err) {
        console.error(err);
        continue;
      }
      if (run !== this.run) return; // a newer search replaced this one
      if (!hits.length) continue;
      const first = this.matches.length;
      hits.forEach((_, index) => this.matches.push({ page, index }));
      this.viewer.setPageHits(page, hits);
      // Jump to the first match at or after the page the reader is on.
      if (this.current < 0 && page >= startPage) this.select(first);
      else this.updateCount();
    }
    this.searching = false;
    if (this.current < 0 && this.matches.length) this.select(0);
    else this.updateCount();
  }

  private updateCount(): void {
    const el = this.els.count;
    const n = this.matches.length;
    el.classList.toggle("none", !!this.query && !this.searching && n === 0);
    if (!this.query) el.textContent = "";
    else if (n === 0) el.textContent = this.searching ? "Searching…" : "No matches";
    else if (this.current < 0) el.textContent = `${n} found…`;
    else el.textContent = `${this.current + 1} of ${n}${this.searching ? "+" : ""}`;
    this.els.prev.disabled = n === 0;
    this.els.next.disabled = n === 0;
  }
}
