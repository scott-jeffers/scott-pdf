// Split screen: a second view beside the first, of another page of this
// document or of a different PDF (a spec, an older revision, another sheet set).
// The second view is for looking; markup happens in the main view.

import { Engine } from "./engine/client";
import type { DocumentInfo } from "./engine/protocol";
import { Viewer } from "./viewer";

export interface SplitHost {
  engine: Engine;
  info(): DocumentInfo | null;
  name(): string;
  toast(msg: string): void;
}

export class SplitView {
  private root: HTMLElement;
  private viewer: Viewer;
  private other: { engine: Engine; info: DocumentInfo; name: string } | null = null;
  private engineProxy: { current: Engine };
  private pageInput: HTMLInputElement;
  private countEl: HTMLElement;
  private docSel: HTMLSelectElement;
  private shown: DocumentInfo | null = null;

  constructor(private host: SplitHost) {
    this.root = document.createElement("section");
    this.root.className = "split-view";
    this.root.id = "split";
    this.root.hidden = true;
    this.root.setAttribute("aria-label", "Second view");
    this.root.innerHTML = `
      <div class="split-bar">
        <select id="split-doc" aria-label="Document in the second view"></select>
        <span class="split-nav">
          <button class="icon-btn" id="split-prev" type="button" aria-label="Previous page"><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg></button>
          <input id="split-page" type="text" inputmode="numeric" autocomplete="off" value="1" aria-label="Page" />
          <span id="split-count">/ 1</span>
          <button class="icon-btn" id="split-next" type="button" aria-label="Next page"><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></button>
        </span>
        <button class="icon-btn" id="split-out" type="button" aria-label="Zoom out"><svg viewBox="0 0 24 24"><path d="M5 12h14"/></svg></button>
        <button class="icon-btn" id="split-in" type="button" aria-label="Zoom in"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>
        <button class="icon-btn" id="split-close" type="button" title="Close split screen" aria-label="Close split screen"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>
      <section class="scroller split-scroller" tabindex="0" aria-label="Second view pages"><div class="pages"></div></section>
      <div hidden class="split-thumbs"></div><div hidden class="split-outline"></div>`;
    document.getElementById("scroller")!.after(this.root);
    this.pageInput = this.root.querySelector("#split-page")!;
    this.countEl = this.root.querySelector("#split-count")!;
    this.docSel = this.root.querySelector("#split-doc")!;
    this.engineProxy = { current: host.engine };
    // The viewer renders through whichever engine holds the document shown.
    const proxy = new Proxy({} as Engine, { get: (_t, k) => {
      const e = this.engineProxy.current as unknown as Record<string | symbol, unknown>;
      const v = e[k];
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(e) : v;
    } });
    this.viewer = new Viewer(
      proxy,
      { scroller: this.root.querySelector(".split-scroller")!, pages: this.root.querySelector(".pages")!, thumbs: this.root.querySelector(".split-thumbs")!, outline: this.root.querySelector(".split-outline")! },
      {
        onPageChange: (page, count) => {
          if (document.activeElement !== this.pageInput) this.pageInput.value = String(page + 1);
          this.countEl.textContent = `/ ${count}`;
        },
        onZoomChange: () => {},
      },
    );
    this.root.querySelector("#split-prev")!.addEventListener("click", () => this.viewer.goTo(this.viewer.currentPage - 1));
    this.root.querySelector("#split-next")!.addEventListener("click", () => this.viewer.goTo(this.viewer.currentPage + 1));
    this.root.querySelector("#split-in")!.addEventListener("click", () => this.viewer.zoomIn());
    this.root.querySelector("#split-out")!.addEventListener("click", () => this.viewer.zoomOut());
    this.root.querySelector("#split-close")!.addEventListener("click", () => this.close());
    this.pageInput.addEventListener("focus", () => this.pageInput.select());
    this.pageInput.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      const info = this.shownInfo();
      const t = this.pageInput.value.trim();
      let i = /^\d+$/.test(t) ? Number(t) - 1 : -1;
      if (i < 0 && info?.labels) i = info.labels.findIndex((l) => l.toLowerCase().replace(/[\s-]/g, "").startsWith(t.toLowerCase().replace(/[\s-]/g, "")));
      if (i >= 0) this.viewer.goTo(i);
      this.pageInput.value = String(this.viewer.currentPage + 1);
    });
    this.docSel.addEventListener("change", () => {
      if (this.docSel.value === "open") void this.pickFile();
      else this.show(this.docSel.value === "other" ? "other" : "this");
    });
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  private shownInfo(): DocumentInfo | null {
    return this.engineProxy.current === this.host.engine ? this.host.info() : this.other?.info ?? null;
  }

  private fillDocs(which: "this" | "other"): void {
    this.docSel.innerHTML =
      `<option value="this">This document</option>` +
      (this.other ? `<option value="other">${this.other.name.replace(/</g, "&lt;")}</option>` : "") +
      `<option value="open">Open another PDF…</option>`;
    this.docSel.value = which === "other" && this.other ? "other" : "this";
  }

  /** Open the split view on a page of this document. */
  open(page?: number): void {
    if (!this.host.info()) return;
    document.body.classList.add("split-open");
    this.root.hidden = false;
    this.show("this", page ?? Math.min((this.host.info()?.pageCount ?? 1) - 1, 0));
  }

  private show(which: "this" | "other", page = 0): void {
    const info = which === "other" && this.other ? this.other.info : this.host.info();
    if (!info) return;
    this.engineProxy.current = which === "other" && this.other ? this.other.engine : this.host.engine;
    this.shown = info;
    this.fillDocs(which);
    this.viewer.load(info, { page });
    requestAnimationFrame(() => this.viewer.goTo(page));
  }

  private async pickFile(): Promise<void> {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/pdf,.pdf";
    input.addEventListener("change", async () => {
      const f = input.files?.[0];
      if (!f) return this.fillDocs(this.engineProxy.current === this.host.engine ? "this" : "other");
      const engine = new Engine();
      const data = await f.arrayBuffer();
      const res = await engine.call("open", { data, kind: "pdf" }, [data]);
      if (res.status !== "ok") {
        engine.terminate();
        this.host.toast("That PDF is password-protected. Remove the password to view it here.");
        return this.fillDocs("this");
      }
      this.other?.engine.terminate();
      this.other = { engine, info: res.info, name: f.name };
      this.show("other");
    });
    input.addEventListener("cancel", () => this.fillDocs(this.engineProxy.current === this.host.engine ? "this" : "other"));
    input.click();
  }

  /** The main document changed: keep the second view of it current. */
  documentChanged(info: DocumentInfo | null): void {
    if (!this.isOpen || this.engineProxy.current !== this.host.engine) return;
    if (!info) return this.close();
    if (this.shown && this.shown.pageCount === info.pageCount && this.shown.pages.every((p, i) => p.width === info.pages[i].width && p.height === info.pages[i].height)) {
      // Same pages: redraw in place (new markups show up without a jump).
      this.viewer.update(info);
      this.viewer.refresh();
    } else this.viewer.load(info, { page: Math.min(this.viewer.currentPage, info.pageCount - 1) });
    this.shown = info;
  }

  close(): void {
    this.root.hidden = true;
    document.body.classList.remove("split-open");
    this.viewer.clear();
    this.engineProxy.current = this.host.engine;
  }

  /** A new document was opened in the main view. */
  reset(): void {
    this.close();
    this.other?.engine.terminate();
    this.other = null;
  }
}
