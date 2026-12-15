// The Takeoff panel: types (reusable takeoff items: a name, a kind of measurement,
// a colour and a unit cost) and a live quantity table of every measurement in the
// document, grouped by type, with costs and an Excel export.
//
// A type is sticky: once picked for a measuring tool (here or in the Markup bar),
// everything drawn with that tool gets it until another type, or No type, is picked.

import type { Engine } from "./engine/client";
import type { AnnotData, EditOp, Pt, RGB, Space } from "./engine/protocol";
import { css } from "./annotate";
import { openForm } from "./dialog";
import { baseName, download } from "./util";

export type TakeoffKind = "distance" | "perimeter" | "area" | "volume" | "count";

export interface TakeoffItem {
  id: string;
  name: string;
  kind: TakeoffKind;
  color: RGB;
  /** Cost per unit (per ft, per sq ft, per cu yd, per item…). */
  cost?: number;
  /** Volumes: the depth to use, as typed (e.g. 4"). */
  depth?: string;
}

export interface TakeoffHost {
  edit(op: EditOp): Promise<unknown>;
  reveal(page: number, id: number): void;
  /** Start measuring with an item (or stop, with null). */
  start(item: TakeoffItem | null): void;
  fileName(): string;
  toast(msg: string): void;
  /** Currency symbol for costs. */
  currency(): string;
  /** Spaces on a page. */
  spaces(page: number): Space[];
}

const KEY = "scottpdf.takeoffItems";
export const KIND_NAMES: Record<TakeoffKind, string> = { distance: "Length", perimeter: "Perimeter", area: "Area", volume: "Volume", count: "Count" };
const KIND_ICON: Record<TakeoffKind, string> = {
  distance: '<path d="M3 12h18M3 8v8M21 8v8"/>',
  perimeter: '<path d="M4 18V8l6-4 10 5v9z"/>',
  area: '<path d="M4 18V8l6-4 10 5v9z" fill="currentColor" fill-opacity=".25"/>',
  volume: '<path d="M4 8l8-4 8 4v8l-8 4-8-4z"/><path d="M4 8l8 4 8-4M12 12v8"/>',
  count: '<circle cx="7" cy="7" r="2.5"/><circle cx="17" cy="7" r="2.5"/><circle cx="12" cy="17" r="2.5"/>',
};
/** The kinds of type a measuring tool can take (none: the tool takes no type). */
export function typeKinds(tool: string): TakeoffKind[] {
  if (tool === "m-fill") return ["area", "volume"];
  const k = tool.slice(2) as TakeoffKind;
  return tool.startsWith("m-") && k in KIND_NAMES ? [k] : [];
}

const PALETTE: RGB[] = [[0.86, 0.15, 0.15], [0.1, 0.45, 0.9], [0.1, 0.55, 0.3], [0.9, 0.5, 0.05], [0.55, 0.2, 0.75], [0.0, 0.55, 0.6], [0.75, 0.2, 0.5], [0.45, 0.35, 0.2]];

export function loadItems(): TakeoffItem[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function saveItems(items: TakeoffItem[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(items));
  } catch {
    // Private mode: items last for this visit.
  }
}

const hex = (c: RGB) => "#" + c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
const fromHex = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as RGB;
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const num = (n: number, d = 2) => n.toLocaleString(undefined, { maximumFractionDigits: d });
const cash = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

interface Row {
  key: string;
  name: string;
  unit: string;
  color: RGB | null;
  qty: number;
  cost: number | null;
  item: TakeoffItem | null;
  marks: AnnotData[];
}

export class TakeoffPanel {
  private items = loadItems();
  private all: AnnotData[] = [];
  private timer = 0;
  private active: string | null = null;
  /** The type each measuring tool keeps using, by the first kind it takes (area for Area and Dynamic fill). */
  private sticky = new Map<TakeoffKind, string>();
  private open = new Set<string>();
  private bySpace = false;

  constructor(
    private engine: Engine,
    private root: HTMLElement,
    private host: TakeoffHost,
  ) {
    root.innerHTML = `
      <div class="to-section">
        <div class="to-title"><span>Types</span><button class="btn small" id="to-new" type="button">+ New type</button></div>
        <div class="to-items" id="to-items"></div>
      </div>
      <div class="to-section to-grow">
        <div class="to-title"><span>Quantities</span><select id="to-group" aria-label="Group quantities"><option value="item">By type</option><option value="space">By space</option></select><span class="to-total" id="to-total"></span></div>
        <div class="to-table" id="to-table"></div>
      </div>
      <div class="cm-foot">
        <button class="btn small" id="to-xlsx" type="button" title="A spreadsheet with every measurement and totals">Export Excel</button>
        <button class="btn small" id="to-csv" type="button">Export CSV</button>
      </div>`;
    root.querySelector("#to-new")!.addEventListener("click", () => void this.editItem(null));
    root.querySelector<HTMLSelectElement>("#to-group")!.addEventListener("change", (e) => {
      this.bySpace = (e.target as HTMLSelectElement).value === "space";
      this.render();
    });
    root.querySelector("#to-xlsx")!.addEventListener("click", () => void this.exportXlsx());
    root.querySelector("#to-csv")!.addEventListener("click", () => this.exportCsv());
    this.renderItems();
  }

  /** Items of one kind (for picking one elsewhere). */
  itemsOf(kind: TakeoffKind): TakeoffItem[] {
    return this.items.filter((i) => i.kind === kind);
  }

  /** The item measurements are being taken with, if any. */
  get current(): TakeoffItem | null {
    return this.items.find((i) => i.id === this.active) ?? null;
  }

  /** The measuring tool changed elsewhere: carry on with the type that tool last used, if any. */
  toolChanged(tool: string): void {
    const kinds = typeKinds(tool);
    const id = kinds.length ? this.sticky.get(kinds[0]) : undefined;
    const it = id ? this.items.find((i) => i.id === id) : undefined;
    const next = it && kinds.includes(it.kind) ? it.id : null;
    if (next !== this.active) {
      this.active = next;
      this.renderItems();
    }
  }

  /** Use a type (or none) with a measuring tool, from now until another is picked. */
  useType(tool: string, item: TakeoffItem | null): void {
    const kinds = typeKinds(tool);
    if (!kinds.length) return;
    if (item) this.sticky.set(kinds[0], item.id);
    else this.sticky.delete(kinds[0]);
    this.active = item?.id ?? null;
    this.renderItems();
  }

  /** Give measurements a type, or take it away (null). */
  async setType(marks: { page: number; id: number }[], item: TakeoffItem | null): Promise<void> {
    if (!marks.length) return;
    await this.host.edit({ op: "measure-meta", items: marks, subject: item?.name ?? null, cost: item?.cost ?? null, color: item?.color });
  }

  refresh(): void {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.load(), 250);
  }

  clear(): void {
    this.all = [];
    this.render();
  }

  private async load(): Promise<void> {
    try {
      await this.engine.idle();
      this.all = (await this.engine.call("all-annots", {})).filter((a) => a.measure && a.replyTo === null);
    } catch {
      this.all = [];
    }
    this.render();
  }

  // ---- Items -------------------------------------------------------------------

  private renderItems(): void {
    const list = this.root.querySelector<HTMLElement>("#to-items")!;
    if (!this.items.length) {
      list.innerHTML = `<p class="sidebar-empty">Make a type for each thing you count or measure, like “Interior wall”, “Concrete slab” or “TPO roofing”. Click it to measure; everything you draw keeps that type until you pick another, and is totalled below. You can also pick a type in the Markup bar while measuring.</p>`;
      return;
    }
    list.innerHTML = this.items
      .map(
        (it) => `<div class="to-item${it.id === this.active ? " active" : ""}" data-id="${it.id}">
          <button type="button" class="to-pick" title="Measure ${esc(it.name)}" aria-pressed="${it.id === this.active}">
            <span class="to-swatch" style="background:${hex(it.color)}"></span>
            <svg viewBox="0 0 24 24" class="to-kind">${KIND_ICON[it.kind]}</svg>
            <span class="to-name">${esc(it.name)}</span>
            ${it.cost ? `<span class="to-cost">${this.host.currency()}${cash(it.cost)}/${unitWord(it.kind)}</span>` : ""}
          </button>
          <button type="button" class="icon-btn to-more" title="Edit item" aria-label="Edit ${esc(it.name)}"><svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg></button>
        </div>`,
      )
      .join("");
    for (const el of list.querySelectorAll<HTMLElement>(".to-item")) {
      const it = this.items.find((i) => i.id === el.dataset.id)!;
      el.querySelector(".to-pick")!.addEventListener("click", () => {
        this.active = this.active === it.id ? null : it.id;
        const key = typeKinds(`m-${it.kind}`)[0];
        if (this.active) this.sticky.set(key, it.id);
        else this.sticky.delete(key);
        this.renderItems();
        this.host.start(this.current);
      });
      el.querySelector(".to-more")!.addEventListener("click", () => void this.editItem(it));
    }
  }

  async editItem(it: TakeoffItem | null, preset?: Partial<TakeoffItem>): Promise<TakeoffItem | null> {
    const base: TakeoffItem = it ?? { id: crypto.randomUUID(), name: "", kind: "distance", color: PALETTE[this.items.length % PALETTE.length], ...preset };
    const v = await openForm({
      title: it ? "Type" : "New type",
      fields: [
        { kind: "text", key: "name", label: "Name", value: base.name, placeholder: "e.g. TPO roofing, Interior wall, Outlets", required: true },
        { kind: "row", fields: [
          { kind: "select", key: "kind", label: "Measure", value: base.kind, options: (Object.keys(KIND_NAMES) as TakeoffKind[]).map((k) => [k, KIND_NAMES[k]]) },
          { kind: "color", key: "color", label: "Colour", value: hex(base.color) },
        ] },
        { kind: "text", key: "depth", label: "Depth", value: base.depth ?? "", placeholder: 'e.g. 4" or 0.1 m', hint: "Volumes: used for every area you draw with this item." },
        { kind: "number", key: "cost", label: `Unit cost (${this.host.currency()})`, value: base.cost ?? 0, min: 0, step: 0.01, hint: "Per foot, square foot, cubic yard or item, in the page's units. 0 for none." },
        ...(it ? [{ kind: "checkbox" as const, key: "delete", label: "Delete this type (measurements stay)", value: false }] : []),
      ],
      submitLabel: it ? "Save" : "Add type",
      onChange: (vals, form) => {
        const d = form.querySelector<HTMLElement>('[data-field="depth"]');
        if (d) d.hidden = vals.kind !== "volume";
      },
    });
    if (!v) return null;
    if (it && v.delete) {
      this.items = this.items.filter((x) => x.id !== it.id);
      if (this.active === it.id) {
        this.active = null;
        this.host.start(null);
      }
      saveItems(this.items);
      this.renderItems();
      this.render();
      return null;
    }
    const next: TakeoffItem = {
      ...base,
      name: String(v.name).trim(),
      kind: v.kind as TakeoffKind,
      color: fromHex(String(v.color)),
      cost: Number(v.cost) > 0 ? Number(v.cost) : undefined,
      depth: v.kind === "volume" && String(v.depth).trim() ? String(v.depth).trim() : undefined,
    };
    const old = it ? this.items.indexOf(it) : -1;
    if (old >= 0) this.items[old] = next;
    else this.items.push(next);
    saveItems(this.items);
    // Renaming, recolouring or repricing an item updates what's already measured with it.
    if (it) {
      const marks = this.all.filter((a) => a.measure?.subject === it.name);
      if (marks.length && (it.name !== next.name || hex(it.color) !== hex(next.color) || it.cost !== next.cost)) {
        await this.host.edit({
          op: "measure-meta",
          items: marks.map((a) => ({ page: a.page, id: a.id })),
          subject: next.name,
          cost: next.cost ?? null,
          color: hex(it.color) !== hex(next.color) ? next.color : undefined,
        });
      }
      if (this.active === it.id) this.host.start(next);
    }
    this.renderItems();
    this.render();
    return next;
  }

  /** Give measurements a type, picked or made in a dialog. */
  async assign(marks: { page: number; id: number }[], kindHint?: TakeoffKind): Promise<void> {
    if (!marks.length) return;
    const NEW = "__new";
    const NONE = "__none";
    const v = await openForm({
      title: "Type",
      description: `Give ${marks.length === 1 ? "this measurement" : `these ${marks.length} measurements`} a type, so they're totalled together.`,
      fields: [
        { kind: "select", key: "item", label: "Type", value: this.items[0]?.id ?? NEW, options: [...this.items.map((i) => [i.id, `${i.name} (${KIND_NAMES[i.kind]})`] as [string, string]), [NEW, "New type…"], [NONE, "No type"]] },
      ],
      submitLabel: "Apply",
    });
    if (!v) return;
    let item: TakeoffItem | null = null;
    if (v.item === NEW) {
      item = await this.editItem(null, kindHint ? { kind: kindHint } : undefined);
      if (!item) return;
    } else if (v.item !== NONE) item = this.items.find((i) => i.id === v.item) ?? null;
    await this.setType(marks, item);
  }

  // ---- Quantities ----------------------------------------------------------------

  /** The space a measurement is in (by its middle), or "". */
  spaceOf(a: AnnotData): string {
    const spaces = this.host.spaces(a.page);
    if (!spaces.length) return "";
    const pts: Pt[] = a.vertices ?? (a.line ? [...a.line] : [[a.rect.x + a.rect.width / 2, a.rect.y + a.rect.height / 2]]);
    const mid: Pt = [pts.reduce((t, p) => t + p[0], 0) / pts.length, pts.reduce((t, p) => t + p[1], 0) / pts.length];
    for (let i = spaces.length - 1; i >= 0; i--) if (inside(mid, spaces[i].points)) return spaces[i].name;
    return "";
  }

  private rows(bySpace = this.bySpace): Row[] {
    const groups = new Map<string, Row>();
    for (const a of this.all) {
      const m = a.measure!;
      const item = m.subject ? this.items.find((i) => i.name === m.subject) ?? null : null;
      const base = m.subject ?? `Untyped ${pluralKind(m.kind)}`;
      const name = bySpace ? `${this.spaceOf(a) || "No space"} · ${base}` : base;
      const key = `${name}|${m.unit}`;
      const r = groups.get(key) ?? { key, name, unit: m.unit, color: item?.color ?? (m.subject ? a.color ?? null : null), qty: 0, cost: null, item, marks: [] };
      r.qty += m.value;
      const c = m.cost ?? item?.cost;
      if (c) r.cost = (r.cost ?? 0) + c * m.value;
      r.marks.push(a);
      groups.set(key, r);
    }
    return [...groups.values()].sort((a, b) => Number(a.name.startsWith("Untyped")) - Number(b.name.startsWith("Untyped")) || a.name.localeCompare(b.name));
  }

  private render(): void {
    const table = this.root.querySelector<HTMLElement>("#to-table")!;
    const totalEl = this.root.querySelector<HTMLElement>("#to-total")!;
    const rows = this.rows();
    const cur = this.host.currency();
    const grand = rows.reduce((s, r) => s + (r.cost ?? 0), 0);
    totalEl.textContent = grand ? `${cur}${cash(grand)}` : "";
    if (!rows.length) {
      table.innerHTML = `<p class="sidebar-empty">Nothing measured yet. Pick a type above, or use the Measure tools on the left.</p>`;
      return;
    }
    table.innerHTML = rows
      .map((r) => {
        const open = this.open.has(r.key);
        return `<div class="to-row${open ? " open" : ""}" data-key="${esc(r.key)}">
          <button type="button" class="to-sum" aria-expanded="${open}">
            <span class="to-swatch" style="background:${r.color ? css(r.color) : "transparent"};${r.color ? "" : "border:1px dashed var(--ink-3)"}"></span>
            <span class="to-name">${esc(r.name)} <small>${r.marks.length}×</small></span>
            <span class="to-qty">${num(r.qty, r.unit === "items" ? 0 : 2)} ${esc(r.unit === "items" ? "" : r.unit)}</span>
            ${r.cost ? `<span class="to-money">${cur}${cash(r.cost)}</span>` : ""}
          </button>
          ${open ? `<div class="to-marks">${r.marks
            .map((a) => `<button type="button" class="to-mark" data-page="${a.page}" data-id="${a.id}"><span>p.${a.page + 1}</span><span>${esc(firstLine(a.contents) || num(a.measure!.value))}</span></button>`)
            .join("")}</div>` : ""}
        </div>`;
      })
      .join("");
    for (const el of table.querySelectorAll<HTMLElement>(".to-row")) {
      el.querySelector(".to-sum")!.addEventListener("click", () => {
        const k = el.dataset.key!;
        if (this.open.has(k)) this.open.delete(k);
        else this.open.add(k);
        this.render();
      });
      for (const m of el.querySelectorAll<HTMLElement>(".to-mark")) m.addEventListener("click", () => this.host.reveal(Number(m.dataset.page), Number(m.dataset.id)));
    }
  }

  // ---- Export -------------------------------------------------------------------

  private detail(): (string | number)[][] {
    return this.all.map((a) => {
      const m = a.measure!;
      const item = m.subject ? this.items.find((i) => i.name === m.subject) : undefined;
      return [m.subject ?? `Untyped ${pluralKind(m.kind)}`, m.kind, a.page + 1, firstLine(a.contents), Math.round(m.value * 10000) / 10000, m.unit, m.cost ?? item?.cost ?? 0, this.spaceOf(a)];
    });
  }

  private exportCsv(): void {
    if (!this.all.length) return this.host.toast("Nothing has been measured yet.");
    const rows = [["Type", "Kind", "Page", "Label", "Quantity", "Unit", "Unit cost", "Space", "Cost"], ...this.detail().map((r) => [...r, Math.round(Number(r[4]) * Number(r[6]) * 100) / 100])];
    const csv = rows.map((r) => r.map((c) => String(c)).map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\r\n");
    download("﻿" + csv, `${baseName(this.host.fileName())}-takeoff.csv`, "text/csv");
  }

  private async exportXlsx(): Promise<void> {
    if (!this.all.length) return this.host.toast("Nothing has been measured yet.");
    const ExcelJS = (await import("exceljs/dist/exceljs.min.js")).default as typeof import("exceljs");
    const wb = new ExcelJS.Workbook();
    wb.creator = "ScottPDF";
    const cur = this.host.currency();
    const money = `"${cur}"#,##0.00`;
    // Summary: one row per item and unit, with totals worked out by formulas from the detail sheet.
    const sum = wb.addWorksheet("Summary");
    const det = wb.addWorksheet("Measurements");
    det.columns = [
      { header: "Type", key: "item", width: 26 },
      { header: "Kind", key: "type", width: 11 },
      { header: "Page", key: "page", width: 7 },
      { header: "Label", key: "label", width: 36 },
      { header: "Quantity", key: "qty", width: 12, style: { numFmt: "#,##0.00" } },
      { header: "Unit", key: "unit", width: 9 },
      { header: "Unit cost", key: "rate", width: 11, style: { numFmt: money } },
      { header: "Cost", key: "cost", width: 13, style: { numFmt: money } },
      { header: "Space", key: "space", width: 18 },
    ];
    const detail = this.detail();
    detail.forEach((r, i) => {
      const n = i + 2;
      det.addRow([r[0], r[1], r[2], r[3], r[4], r[5], r[6], { formula: `E${n}*G${n}`, result: Number(r[4]) * Number(r[6]) }, r[7]]);
    });
    const last = detail.length + 1;
    sum.columns = [
      { header: "Type", key: "item", width: 30 },
      { header: "Count", key: "n", width: 8 },
      { header: "Quantity", key: "qty", width: 14, style: { numFmt: "#,##0.00" } },
      { header: "Unit", key: "unit", width: 9 },
      { header: "Cost", key: "cost", width: 14, style: { numFmt: money } },
    ];
    const rows = this.rows();
    rows.forEach((r, i) => {
      const n = i + 2;
      const name = r.name;
      const crit = `Measurements!$A$2:$A$${last},A${n},Measurements!$F$2:$F$${last},D${n}`;
      sum.addRow([name, { formula: `COUNTIFS(${crit})`, result: r.marks.length }, { formula: `SUMIFS(Measurements!$E$2:$E$${last},${crit})`, result: r.qty }, r.unit, { formula: `SUMIFS(Measurements!$H$2:$H$${last},${crit})`, result: r.cost ?? 0 }]);
    });
    const tot = sum.addRow(["Total", null, null, null, { formula: `SUM(E2:E${rows.length + 1})`, result: rows.reduce((t, r) => t + (r.cost ?? 0), 0) }]);
    tot.font = { bold: true };
    // By space: each space's quantities per item, when the drawings have spaces.
    const spaced = detail.some((r) => r[7]);
    const extra = spaced ? [wb.addWorksheet("By space")] : [];
    if (spaced) {
      const bs = extra[0];
      bs.columns = [
        { header: "Space", key: "space", width: 22 },
        { header: "Type", key: "item", width: 28 },
        { header: "Quantity", key: "qty", width: 14, style: { numFmt: "#,##0.00" } },
        { header: "Unit", key: "unit", width: 9 },
        { header: "Cost", key: "cost", width: 14, style: { numFmt: money } },
      ];
      const combos = new Map<string, { space: string; item: string; unit: string; qty: number; cost: number }>();
      for (const r of detail) {
        const k = `${r[7]}|${r[0]}|${r[5]}`;
        const c = combos.get(k) ?? { space: String(r[7]), item: String(r[0]), unit: String(r[5]), qty: 0, cost: 0 };
        c.qty += Number(r[4]);
        c.cost += Number(r[4]) * Number(r[6]);
        combos.set(k, c);
      }
      [...combos.values()].sort((a, b) => a.space.localeCompare(b.space) || a.item.localeCompare(b.item)).forEach((c, i) => {
        const n = i + 2;
        const crit = `Measurements!$I$2:$I$${last},A${n},Measurements!$A$2:$A$${last},B${n},Measurements!$F$2:$F$${last},D${n}`;
        bs.addRow([c.space, c.item, { formula: `SUMIFS(Measurements!$E$2:$E$${last},${crit})`, result: c.qty }, c.unit, { formula: `SUMIFS(Measurements!$H$2:$H$${last},${crit})`, result: c.cost }]);
      });
    }
    for (const ws of [sum, det, ...extra]) {
      ws.getRow(1).font = { bold: true };
      ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEDEBE8" } };
      ws.views = [{ state: "frozen", ySplit: 1 }];
    }
    const buf = await wb.xlsx.writeBuffer();
    download(buf as ArrayBuffer, `${baseName(this.host.fileName())}-takeoff.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  }
}

function firstLine(t: string | null | undefined): string {
  return (t ?? "").split("\n")[0].trim();
}

function unitWord(k: TakeoffKind): string {
  return k === "area" ? "sq unit" : k === "volume" ? "cu unit" : k === "count" ? "each" : "unit";
}

function pluralKind(k: string): string {
  const m: Record<string, string> = { distance: "lengths", perimeter: "perimeters", area: "areas", volume: "volumes", count: "counts", angle: "angles", radius: "radii", diameter: "diameters", arc: "arcs" };
  return m[k] ?? k;
}

function inside(p: Pt, poly: Pt[]): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}
