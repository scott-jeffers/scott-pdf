// The Format panel: a column on the right for the selected markup, like LDGraph's
// "Format graph" inspector. Picture tiles switch what a measurement measures (the
// shape stays), swatches set its colour, chips choose what its label shows, and a
// unit price gives its cost. It opens and closes by hand (View › Format, Alt+F)
// so the page never jumps when the selection changes.

import type { AnnotData, EditOp, RGB } from "./engine/protocol";
import { buildTemplate, parseTemplate } from "./engine/measurelabel";
import { markupName } from "./annotate";
import { measureName } from "./markupslist";
import { shortNum } from "./pagetree";

export interface FormatHost {
  edit(op: EditOp): Promise<{ createdId?: number } | null | unknown>;
  /** Selected markups, freshest data. */
  selections(): AnnotData[];
  select(page: number, id: number): Promise<void>;
  setColor(c: RGB): Promise<void>;
  editLabel(a: AnnotData): void;
  editProps(a: AnnotData): void;
  currency(): string;
  swatches(): string[];
}

const KEY = "scottpdf.formatPanel";
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

type Kind = "area" | "perimeter" | "distance" | "volume";
/** The tiles, with a small drawing of each. */
const TILES: { kind: Kind; name: string; svg: string }[] = [
  { kind: "area", name: "Area", svg: '<path d="M4 6h12l4 5v7H4z" fill="currentColor" fill-opacity=".25"/>' },
  { kind: "perimeter", name: "Perimeter", svg: '<path d="M4 6h12l4 5v7H4z" fill="none"/>' },
  { kind: "distance", name: "Length", svg: '<path d="M4 17L20 7" fill="none"/><path d="M3 14l3 5M18 4l3 5" fill="none"/>' },
  { kind: "volume", name: "Volume", svg: '<path d="M4 9l8-4 8 4v8l-8 4-8-4z" fill="currentColor" fill-opacity=".2"/><path d="M4 9l8 4 8-4M12 13v8" fill="none"/>' },
];

const toHex = (c: RGB) => "#" + c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
const fromHex = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as RGB;

export class FormatPanel {
  private body: HTMLElement;

  constructor(
    private root: HTMLElement,
    private host: FormatHost,
  ) {
    root.innerHTML = `
      <div class="fp-head">
        <h2>Format markup</h2>
        <button class="icon-btn" data-act="close" title="Close (Alt+F)" aria-label="Close the Format panel"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>
      <div class="fp-body"></div>`;
    this.body = root.querySelector(".fp-body")!;
    root.querySelector('[data-act="close"]')!.addEventListener("click", () => this.toggle(false));
    root.addEventListener("click", (e) => void this.onClick(e));
    root.addEventListener("change", (e) => void this.onChange(e));
  }

  get isOpen(): boolean {
    return document.body.classList.contains("format-open");
  }

  /** Open as last left (between visits). */
  restore(): void {
    let open = false;
    try {
      open = localStorage.getItem(KEY) === "1";
    } catch {
      /* storage unavailable */
    }
    if (open) this.toggle(true, false);
  }

  toggle(open = !this.isOpen, remember = true): void {
    document.body.classList.toggle("format-open", open);
    this.root.hidden = !open;
    document.getElementById("format-btn")?.setAttribute("aria-pressed", String(open));
    if (remember)
      try {
        localStorage.setItem(KEY, open ? "1" : "0");
      } catch {
        /* storage unavailable */
      }
    if (open) this.refresh();
  }

  private timer = 0;

  /** Show the selection again once the markups have reloaded after an edit. */
  refreshSoon(): void {
    if (!this.isOpen) return;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.refresh(), 300);
  }

  /** Show the current selection. */
  refresh(): void {
    if (!this.isOpen) return;
    const sels = this.host.selections();
    if (!sels.length) {
      this.body.innerHTML = `<p class="fp-empty">Select a markup to format it.</p><p class="fp-hint">Click a markup on the page, or a row under a page thumbnail.</p>`;
      return;
    }
    if (sels.length > 1) {
      this.body.innerHTML = `<p class="fp-sub">${sels.length} markups selected</p>${this.colourHtml(sels[0])}<p class="fp-hint">A colour applies to all of them.</p>`;
      return;
    }
    const a = sels[0];
    const m = a.measure;
    const kindName = m ? measureName(m.kind) : markupName(a);
    const sub = m?.subject ? `${kindName} · ${m.subject}` : kindName;
    let html = `<p class="fp-sub">${esc(sub)}</p>`;
    if (m) {
      html += this.tilesHtml(a);
      html += this.valueHtml(a);
    }
    html += this.colourHtml(a);
    if (m && m.kind !== "count" && m.kind !== "distance") html += this.showHtml(a);
    if (m) html += this.priceHtml(a);
    html += `<p class="fp-hint">${m ? "Drag a corner on the page to reshape. Double-click it for more label options." : "Drag to move. Double-click to edit."}</p>`;
    this.body.innerHTML = html;
  }

  private tilesHtml(a: AnnotData): string {
    const m = a.measure!;
    const switchable = ["area", "perimeter", "distance", "volume"].includes(m.kind);
    if (!switchable) return "";
    const n = a.vertices?.length ?? (a.line ? 2 : 0);
    const closedRing = m.kind === "perimeter" && n > 3 && a.vertices && Math.hypot(a.vertices[0][0] - a.vertices[n - 1][0], a.vertices[0][1] - a.vertices[n - 1][1]) < 0.01;
    const ok = (k: Kind): boolean => {
      if (k === m.kind) return true;
      if (k === "area" || k === "volume") return m.kind === "area" || m.kind === "volume" || (m.kind === "perimeter" && (n >= 3 && (n > 3 || !closedRing)));
      if (k === "distance") return n === 2;
      return n >= 2;
    };
    const tiles = TILES.map((t) => {
      const on = t.kind === m.kind;
      const can = ok(t.kind);
      return `<button type="button" class="fp-tile${on ? " on" : ""}" data-kind="${t.kind}" aria-pressed="${on}"${can ? "" : " disabled"} title="${can ? `Measure as ${t.name.toLowerCase()}` : t.kind === "distance" ? "A length is one straight line" : "Needs three corners or more"}"><svg viewBox="0 0 24 24" aria-hidden="true">${t.svg}</svg>${t.name}</button>`;
    }).join("");
    return `<section><h3>Measure as</h3><div class="fp-tiles">${tiles}</div><p class="fp-note">Switching keeps the shape.${m.kind === "area" ? " Volume asks for a depth." : ""}</p></section>`;
  }

  private valueHtml(a: AnnotData): string {
    const m = a.measure!;
    if (m.kind === "count") return "";
    const extra = m.slopeText ? ` <span class="fp-dim">at ${esc(m.slopeText)} pitch</span>` : "";
    return `<p class="fp-value"><strong>${shortNum(m.value)} ${esc(m.unit)}</strong>${extra}${m.kind === "area" || m.kind === "volume" ? ` <button type="button" class="link" data-act="props">Pitch, depth…</button>` : ""}</p>`;
  }

  private colourHtml(a: AnnotData): string {
    const c = a.type === "FreeText" ? a.textColor : a.color;
    const cur = c ? toHex(c) : "";
    const sw = this.host
      .swatches()
      .map((h) => `<button type="button" class="fp-swatch${h === cur ? " on" : ""}" data-color="${h}" style="background:${h}" aria-label="Colour ${h}" aria-pressed="${h === cur}"></button>`)
      .join("");
    return `<section><h3>Colour</h3><div class="fp-swatches">${sw}<label class="fp-custom" title="Custom colour"><input type="color" data-act="colour" value="${cur || "#000000"}" aria-label="Custom colour" /></label></div></section>`;
  }

  private showHtml(a: AnnotData): string {
    const m = a.measure!;
    const { show, name } = parseTemplate(m.kind, m.template || "{value}");
    if (show === "custom") return `<section><h3>Show on the page</h3><p class="fp-note">Custom label text. <button type="button" class="link" data-act="label">Edit label…</button></p></section>`;
    const chip = (key: string, label: string, on: boolean) => `<button type="button" class="fp-chip${on ? " on" : ""}" data-show="${key}" aria-pressed="${on}">${on ? "✓ " : ""}${label}</button>`;
    let chips = chip("name", "Name", !!name);
    if (m.kind === "area") chips += chip("both", "Perimeter", show === "both");
    if (m.kind === "volume") chips += chip("both", "Area × depth", show === "both");
    return `<section><h3>Show on the page</h3><div class="fp-chips">${chips}<button type="button" class="link" data-act="label">More…</button></div></section>`;
  }

  private priceHtml(a: AnnotData): string {
    const m = a.measure!;
    const cur = this.host.currency();
    const per = m.kind === "count" ? "each" : `per ${m.unit}`;
    const qty = m.kind === "count" ? 1 : m.value;
    const total = m.cost ? qty * m.cost : 0;
    return `<section><h3>Price</h3><div class="fp-price"><span class="fp-cur">${esc(cur)}</span><input type="number" min="0" step="0.01" data-act="cost" value="${m.cost ? Number(m.cost.toFixed(4)) : ""}" placeholder="0.00" aria-label="Unit price" /><span class="fp-dim">${esc(per)}</span><strong class="fp-total">${total ? esc(cur) + total.toLocaleString(undefined, { maximumFractionDigits: 0 }) : ""}</strong></div></section>`;
  }

  private async onClick(e: Event): Promise<void> {
    const t = e.target as HTMLElement;
    const a = this.host.selections()[0];
    const tile = t.closest<HTMLButtonElement>(".fp-tile");
    if (tile && a?.measure && !tile.disabled) {
      const kind = tile.dataset.kind as Kind;
      const from = a.measure.kind;
      if (kind === from) return;
      if (kind === "volume") {
        // Volume is an area with a depth: switch to an area first, then ask for the depth.
        if (from !== "area") {
          const made = (await this.host.edit({ op: "measure-kind", page: a.page, id: a.id, kind: "area" })) as { createdId?: number } | null;
          if (made?.createdId !== undefined) await this.host.select(a.page, made.createdId);
        }
        const now = this.host.selections()[0];
        if (now?.measure) this.host.editProps(now);
        return;
      }
      const made = (await this.host.edit({ op: "measure-kind", page: a.page, id: a.id, kind: kind })) as { createdId?: number } | null;
      if (made?.createdId !== undefined) await this.host.select(a.page, made.createdId);
      return;
    }
    const sw = t.closest<HTMLElement>(".fp-swatch");
    if (sw) {
      await this.host.setColor(fromHex(sw.dataset.color!));
      this.refresh();
      return;
    }
    const chip = t.closest<HTMLElement>(".fp-chip");
    if (chip && a?.measure) {
      const m = a.measure;
      let { show, name } = parseTemplate(m.kind, m.template || "{value}");
      if (chip.dataset.show === "name") name = name ? "" : m.subject || measureName(m.kind);
      else show = show === "both" ? "value" : "both";
      await this.host.edit({ op: "measure-label", page: a.page, id: a.id, template: buildTemplate(m.kind, show, name, ""), format: m.format });
      return;
    }
    const act = t.closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "label" && a) this.host.editLabel(a);
    if (act === "props" && a) this.host.editProps(a);
  }

  private async onChange(e: Event): Promise<void> {
    const t = e.target as HTMLInputElement;
    const sels = this.host.selections();
    if (t.dataset.act === "colour") {
      await this.host.setColor(fromHex(t.value));
      this.refresh();
    } else if (t.dataset.act === "cost" && sels.length === 1 && sels[0].measure) {
      const v = Number(t.value);
      await this.host.edit({ op: "measure-meta", items: [{ page: sels[0].page, id: sels[0].id }], cost: v > 0 ? v : null });
    }
  }
}
