// Overlay: lay another revision of a drawing over this one, right in the viewer.
// This document turns blue, the other red; where they agree the lines are black.
// Two clicks on each drawing line them up if the other one is shifted or scaled.

import { Engine } from "./engine/client";
import type { DocumentInfo, Pt } from "./engine/protocol";
import type { Viewer } from "./viewer";

export interface OverlayHost {
  toast(msg: string): void;
  /** The open document's info (for matching sheets). */
  info(): DocumentInfo | null;
}

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

export class Overlay {
  private engine: Engine | null = null;
  private other: DocumentInfo | null = null;
  private name = "";
  private images = new Map<number, Promise<HTMLCanvasElement | null>>();
  private shown = new Map<number, HTMLCanvasElement>();
  private matrix: Matrix = IDENTITY;
  private opacity = 1;
  private bar: HTMLElement;
  private aligning: { pairs: [Pt, Pt][]; pending: Pt | null; page: number | null } | null = null;
  private timer = 0;
  /** Fixed other page for every page (null: match by sheet, else by position). */
  private fixedPage: number | null = null;

  constructor(
    private viewer: Viewer,
    private host: OverlayHost,
  ) {
    this.bar = document.createElement("div");
    this.bar.className = "overlay-bar";
    this.bar.hidden = true;
    document.body.append(this.bar);
    document.addEventListener("pointerdown", (e) => this.onAlignClick(e), true);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.aligning) {
        e.stopPropagation();
        this.stopAligning("Alignment cancelled.");
      }
    }, true);
  }

  get active(): boolean {
    return !!this.other;
  }

  async open(file: File): Promise<void> {
    this.close();
    const engine = new Engine();
    const data = await file.arrayBuffer();
    const res = await engine.call("open", { data, kind: "pdf" }, [data]);
    if (res.status !== "ok") {
      engine.terminate();
      this.host.toast("That PDF is password-protected. Remove the password, then overlay it.");
      return;
    }
    this.engine = engine;
    this.other = res.info;
    // Without sheet names, read them from the title blocks so sheets can be matched.
    if (!this.other.labels) {
      try {
        const found = await engine.call("detect-sheets", {});
        if (found.some((f) => f.number)) this.other = { ...this.other, labels: found.map((f, i) => f.number ?? String(i + 1)) };
      } catch {
        // Matching by position still works.
      }
    }
    this.name = file.name;
    this.matrix = IDENTITY;
    document.body.classList.add("overlaying");
    this.renderBar();
    this.refresh();
    this.timer = window.setInterval(() => this.refresh(), 400);
  }

  close(): void {
    clearInterval(this.timer);
    this.engine?.terminate();
    this.engine = null;
    this.other = null;
    this.aligning = null;
    this.images.clear();
    for (const c of this.shown.values()) c.remove();
    this.shown.clear();
    this.fixedPage = null;
    document.body.classList.remove("overlaying", "overlay-aligning");
    this.bar.hidden = true;
  }

  /** Which page of the other document goes over this page. */
  private sourceFor(page: number): number | null {
    const o = this.other;
    if (!o) return null;
    if (this.fixedPage !== null) return this.fixedPage;
    const mine = this.host.info()?.labels?.[page];
    const sheet = (l: string | undefined) => (l ?? "").split(" - ")[0].trim().toUpperCase();
    if (mine && o.labels) {
      const i = o.labels.findIndex((l) => sheet(l) === sheet(mine) && sheet(l) !== "");
      if (i >= 0) return i;
    }
    return page < o.pageCount ? page : null;
  }

  /** Keep overlay images on the pages that are on screen. */
  private refresh(): void {
    if (!this.other) return;
    const info = this.host.info();
    if (!info) return;
    for (let p = 0; p < info.pageCount; p++) {
      const layer = this.viewer.pageLayer(p);
      const src = this.sourceFor(p);
      const existing = this.shown.get(p);
      if (!layer || src === null) {
        if (existing) {
          existing.remove();
          this.shown.delete(p);
        }
        continue;
      }
      if (existing && existing.isConnected && existing.dataset.src === String(src)) {
        this.place(existing);
        continue;
      }
      existing?.remove();
      this.shown.delete(p);
      void this.image(src).then((img) => {
        if (!img || !this.other || this.shown.has(p)) return;
        const c = img.cloneNode() as HTMLCanvasElement;
        c.getContext("2d")!.drawImage(img, 0, 0);
        c.className = "overlay-layer";
        c.dataset.src = String(src);
        const size = this.other.pages[src];
        c.style.width = `${size.width}px`;
        c.style.height = `${size.height}px`;
        this.place(c);
        const host = this.viewer.pageLayer(p);
        if (!host) return;
        host.prepend(c);
        this.shown.set(p, c);
      });
    }
  }

  private place(c: HTMLCanvasElement): void {
    c.style.transform = `matrix(${this.matrix.join(",")})`;
    c.style.opacity = String(this.opacity);
  }

  /** The other page drawn in red on white, ready to multiply over this one. */
  private image(src: number): Promise<HTMLCanvasElement | null> {
    let hit = this.images.get(src);
    if (!hit) {
      hit = (async () => {
        if (!this.engine || !this.other) return null;
        const size = this.other.pages[src];
        const scale = Math.max(1, Math.min(2.5, 4200 / Math.max(size.width, size.height)));
        const r = await this.engine.call("render", { page: src, scale });
        const px = new Uint8ClampedArray(r.pixels);
        for (let i = 0; i < px.length; i += 4) {
          const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
          px[i] = 255;
          px[i + 1] = lum;
          px[i + 2] = lum;
          px[i + 3] = 255;
        }
        const c = document.createElement("canvas");
        c.width = r.width;
        c.height = r.height;
        c.getContext("2d")!.putImageData(new ImageData(px, r.width, r.height), 0, 0);
        return c;
      })();
      this.images.set(src, hit);
    }
    return hit;
  }

  // ---- The bar -------------------------------------------------------------------

  private renderBar(): void {
    const o = this.other!;
    const pages = Array.from({ length: o.pageCount }, (_, i) => `<option value="${i}">${o.labels?.[i] && o.labels[i] !== String(i + 1) ? `${i + 1} · ${esc(o.labels[i])}` : `Page ${i + 1}`}</option>`).join("");
    this.bar.innerHTML = `
      <span class="ov-key"><i class="ov-red"></i><span title="${esc(this.name)}">Other: ${esc(this.name)}</span></span>
      <span class="ov-key"><i class="ov-blue"></i>This document</span>
      <label class="ov-field">Page <select id="ov-page"><option value="auto">${o.labels ? "Match sheets" : "Same page"}</option>${pages}</select></label>
      <label class="ov-field">Fade <input id="ov-opacity" type="range" min="0.15" max="1" step="0.05" value="${this.opacity}"></label>
      <button class="btn small" id="ov-align" type="button" title="Line the drawings up by clicking two points on each">Align…</button>
      ${this.matrix === IDENTITY ? "" : '<button class="btn small" id="ov-reset" type="button">Reset</button>'}
      <span class="ov-status" id="ov-status"></span>
      <button class="icon-btn" id="ov-close" type="button" title="Close overlay" aria-label="Close overlay"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`;
    this.bar.hidden = false;
    const sel = this.bar.querySelector<HTMLSelectElement>("#ov-page")!;
    sel.value = this.fixedPage === null ? "auto" : String(this.fixedPage);
    sel.addEventListener("change", () => {
      this.fixedPage = sel.value === "auto" ? null : Number(sel.value);
      this.refresh();
    });
    this.bar.querySelector<HTMLInputElement>("#ov-opacity")!.addEventListener("input", (e) => {
      this.opacity = Number((e.target as HTMLInputElement).value);
      for (const c of this.shown.values()) this.place(c);
    });
    this.bar.querySelector("#ov-align")!.addEventListener("click", () => this.startAligning());
    this.bar.querySelector("#ov-reset")?.addEventListener("click", () => {
      this.matrix = IDENTITY;
      for (const c of this.shown.values()) this.place(c);
      this.renderBar();
    });
    this.bar.querySelector("#ov-close")!.addEventListener("click", () => this.close());
  }

  private status(text: string): void {
    const s = this.bar.querySelector("#ov-status");
    if (s) s.textContent = text;
  }

  // ---- Aligning --------------------------------------------------------------------

  private startAligning(): void {
    this.aligning = { pairs: [], pending: null, page: null };
    document.body.classList.add("overlay-aligning");
    this.status("1 of 4: click a point on the red drawing (a corner or grid line)");
  }

  private stopAligning(msg?: string): void {
    this.aligning = null;
    document.body.classList.remove("overlay-aligning");
    this.status("");
    if (msg) this.host.toast(msg);
  }

  private onAlignClick(e: PointerEvent): void {
    const a = this.aligning;
    if (!a || e.button !== 0) return;
    const hit = this.viewer.pageFromPoint(e.clientX, e.clientY);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    if (a.page !== null && hit.page !== a.page) return this.status("Click on the same page.");
    a.page = hit.page;
    const pt: Pt = [hit.x, hit.y];
    if (!a.pending) {
      // A point on the red drawing: where it is on the other page, before the current alignment.
      a.pending = invert(this.matrix, pt);
      this.status(`${a.pairs.length * 2 + 2} of 4: click the same point on the blue drawing`);
      return;
    }
    a.pairs.push([a.pending, pt]);
    a.pending = null;
    if (a.pairs.length < 2) return this.status("3 of 4: click a second point on the red drawing, far from the first");
    const [[p1, q1], [p2, q2]] = a.pairs;
    const m = similarity(p1, q1, p2, q2);
    if (!m) return this.stopAligning("Those points were too close together to align by. Try two points further apart.");
    this.matrix = m;
    for (const c of this.shown.values()) this.place(c);
    this.stopAligning();
    this.renderBar();
    const s = Math.hypot(m[0], m[1]);
    const deg = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
    this.host.toast(`Aligned: moved ${Math.round(Math.hypot(m[4], m[5]))} pt${Math.abs(s - 1) > 0.001 ? `, scaled ${(s * 100).toFixed(1)}%` : ""}${Math.abs(deg) > 0.05 ? `, turned ${deg.toFixed(1)}°` : ""}.`);
  }
}

/** The move, turn and scale that takes p1→q1 and p2→q2. */
export function similarity(p1: Pt, q1: Pt, p2: Pt, q2: Pt): Matrix | null {
  const dpx = p2[0] - p1[0];
  const dpy = p2[1] - p1[1];
  const d = dpx * dpx + dpy * dpy;
  if (d < 4) return null;
  const dqx = q2[0] - q1[0];
  const dqy = q2[1] - q1[1];
  // a = (q2 - q1) / (p2 - p1) as complex numbers
  const ar = (dqx * dpx + dqy * dpy) / d;
  const ai = (dqy * dpx - dqx * dpy) / d;
  const ex = q1[0] - (ar * p1[0] - ai * p1[1]);
  const ey = q1[1] - (ai * p1[0] + ar * p1[1]);
  return [ar, ai, -ai, ar, ex, ey];
}

function invert(m: Matrix, [x, y]: Pt): Pt {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c || 1;
  const X = x - e;
  const Y = y - f;
  return [(d * X - c * Y) / det, (-b * X + a * Y) / det];
}

function esc(t: string): string {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
