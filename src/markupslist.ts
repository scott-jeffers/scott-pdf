// The Markups list: every markup in the document as a table docked under the pages,
// like Bluebeam's. Sort by any column, choose the columns, filter, set status,
// jump to a markup, delete, and export what's shown to CSV.

import type { Engine } from "./engine/client";
import type { AnnotData, EditOp } from "./engine/protocol";
import { css, markupName } from "./annotate";
import { baseName, download } from "./util";

export interface MarkupsListHost {
  edit(op: EditOp): Promise<unknown>;
  reveal(page: number, id: number): void;
  author(): string;
  fileName(): string;
  /** The page's label (sheet number) if it has one. */
  pageLabel(page: number): string;
  toast(msg: string): void;
}

interface Row {
  a: AnnotData;
  page: number;
  pageLabel: string;
  subject: string;
  comments: string;
  author: string;
  date: string;
  status: string;
  color: string;
  measurement: string;
  measureValue: number | null;
  replies: number;
  locked: boolean;
}

interface Column {
  key: keyof Row;
  label: string;
  /** Sort by this instead of the shown text. */
  sortBy?: (r: Row) => string | number;
  width?: string;
}

const COLUMNS: Column[] = [
  { key: "pageLabel", label: "Page", sortBy: (r) => r.page, width: "64px" },
  { key: "subject", label: "Subject", width: "120px" },
  { key: "comments", label: "Comments" },
  { key: "author", label: "Author", width: "110px" },
  { key: "date", label: "Date", sortBy: (r) => r.a.modified || "", width: "160px" },
  { key: "status", label: "Status", width: "112px" },
  { key: "color", label: "Colour", width: "56px" },
  { key: "measurement", label: "Measurement", sortBy: (r) => r.measureValue ?? -Infinity, width: "120px" },
  { key: "replies", label: "Replies", width: "64px" },
  { key: "locked", label: "Locked", width: "60px" },
];

const DEFAULT_SHOWN = ["pageLabel", "subject", "comments", "author", "date", "status", "measurement"];
const STATUSES = ["", "Accepted", "Rejected", "Cancelled", "Completed"];
const PREFS = "scottpdf.markupsList";

interface Prefs {
  shown: string[];
  sort: string;
  desc: boolean;
  height: number;
}

function loadPrefs(): Prefs {
  const d: Prefs = { shown: DEFAULT_SHOWN, sort: "pageLabel", desc: false, height: 260 };
  try {
    return { ...d, ...JSON.parse(localStorage.getItem(PREFS) ?? "{}") };
  } catch {
    return d;
  }
}

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export class MarkupsList {
  private all: AnnotData[] = [];
  private rows: Row[] = [];
  private prefs = loadPrefs();
  private filter = { text: "", subject: "", status: "", author: "" };
  private selected = new Set<string>();
  private timer = 0;
  private body: HTMLElement;
  private head: HTMLElement;
  private countEl: HTMLElement;

  constructor(
    private engine: Engine,
    private root: HTMLElement,
    private host: MarkupsListHost,
  ) {
    root.innerHTML = `
      <div class="ml-resize" title="Drag to resize"></div>
      <div class="ml-bar">
        <strong class="ml-title">Markups</strong>
        <span class="ml-count" aria-live="polite"></span>
        <input type="search" class="ml-filter" placeholder="Filter" aria-label="Filter markups" />
        <select class="ml-f" data-f="subject" aria-label="Subject"></select>
        <select class="ml-f" data-f="status" aria-label="Status"></select>
        <select class="ml-f" data-f="author" aria-label="Author"></select>
        <span class="ml-spacer"></span>
        <div class="ml-cols-wrap">
          <button class="btn small" data-act="columns" aria-haspopup="true" aria-expanded="false">Columns</button>
          <div class="ml-cols" hidden></div>
        </div>
        <button class="btn small" data-act="csv" title="Export the rows and columns shown">Export CSV</button>
        <button class="icon-btn" data-act="close" title="Close (Alt+L)" aria-label="Close the markups list"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>
      <div class="ml-scroll">
        <table class="ml-table">
          <thead><tr></tr></thead>
          <tbody></tbody>
        </table>
      </div>`;
    this.head = root.querySelector("thead tr")!;
    this.body = root.querySelector("tbody")!;
    this.countEl = root.querySelector(".ml-count")!;
    root.querySelector<HTMLInputElement>(".ml-filter")!.addEventListener("input", (e) => {
      this.filter.text = (e.target as HTMLInputElement).value.toLowerCase();
      this.render();
    });
    for (const sel of root.querySelectorAll<HTMLSelectElement>(".ml-f"))
      sel.addEventListener("change", () => {
        this.filter[sel.dataset.f as "subject" | "status" | "author"] = sel.value;
        this.render();
      });
    root.querySelector('[data-act="csv"]')!.addEventListener("click", () => this.exportCsv());
    root.querySelector('[data-act="close"]')!.addEventListener("click", () => this.toggle(false));
    const colsBtn = root.querySelector<HTMLElement>('[data-act="columns"]')!;
    const cols = root.querySelector<HTMLElement>(".ml-cols")!;
    colsBtn.addEventListener("click", () => {
      cols.hidden = !cols.hidden;
      colsBtn.setAttribute("aria-expanded", String(!cols.hidden));
    });
    document.addEventListener("pointerdown", (e) => {
      if (!cols.hidden && !(e.target as HTMLElement).closest(".ml-cols-wrap")) {
        cols.hidden = true;
        colsBtn.setAttribute("aria-expanded", "false");
      }
    });
    cols.innerHTML = COLUMNS.map((c) => `<label><input type="checkbox" value="${c.key}" /> ${c.label}</label>`).join("");
    for (const cb of cols.querySelectorAll<HTMLInputElement>("input")) {
      cb.checked = this.prefs.shown.includes(cb.value);
      cb.addEventListener("change", () => {
        this.prefs.shown = COLUMNS.map((c) => c.key).filter((k) => cols.querySelector<HTMLInputElement>(`input[value="${k}"]`)!.checked);
        if (!this.prefs.shown.length) this.prefs.shown = ["subject"];
        this.savePrefs();
        this.render();
      });
    }
    this.resizable(root.querySelector(".ml-resize")!);
    root.addEventListener("keydown", (e) => this.onKey(e));
    document.documentElement.style.setProperty("--dock-h", `${this.prefs.height}px`);
  }

  get isOpen(): boolean {
    return document.body.classList.contains("markups-open");
  }

  toggle(open = !this.isOpen): void {
    document.body.classList.toggle("markups-open", open);
    this.root.hidden = !open;
    if (open) void this.load();
  }

  /** Re-read the markups soon (coalesces bursts of edits). */
  refresh(): void {
    if (!this.isOpen) return;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.load(), 250);
  }

  clear(): void {
    this.all = [];
    this.selected.clear();
    if (this.isOpen) this.render();
  }

  /** Highlight the rows of the markups selected on the page. */
  showSelection(items: { page: number; id: number }[]): void {
    this.selected = new Set(items.map((t) => `${t.page}:${t.id}`));
    let first: HTMLElement | null = null;
    for (const tr of this.body.querySelectorAll<HTMLElement>("tr")) {
      const on = this.selected.has(tr.dataset.key!);
      tr.classList.toggle("selected", on);
      if (on && !first) first = tr;
    }
    first?.scrollIntoView({ block: "nearest" });
  }

  private async load(): Promise<void> {
    try {
      await this.engine.idle();
      this.all = await this.engine.call("all-annots", {});
    } catch {
      this.all = [];
    }
    const replies = new Map<number, AnnotData[]>();
    for (const a of this.all) if (a.replyTo !== null) replies.set(a.replyTo, [...(replies.get(a.replyTo) ?? []), a]);
    this.rows = this.all
      .filter((a) => a.replyTo === null && a.type !== "Popup")
      .map((a) => {
        const rs = replies.get(a.id) ?? [];
        const m = a.measure;
        return {
          a,
          page: a.page,
          pageLabel: this.host.pageLabel(a.page),
          subject: m?.subject || (m ? measureName(m.kind) : markupName(a)),
          comments: m ? "" : (a.contents ?? "").trim(),
          author: a.author ?? "",
          date: formatDate(a.modified),
          status: noneIsEmpty([...rs].reverse().find((r) => r.state)?.state ?? ""),
          color: a.color ? css(a.color) : a.textColor ? css(a.textColor) : "",
          measurement: m && m.kind !== "count" ? `${round(m.value)} ${m.unit}` : m ? "1" : "",
          measureValue: m ? m.value : null,
          replies: rs.filter((r) => r.type === "Text" && r.contents && !r.state).length,
          locked: !!a.locked,
        };
      });
    this.fillFilters();
    this.render();
  }

  private fillFilters(): void {
    for (const sel of this.root.querySelectorAll<HTMLSelectElement>(".ml-f")) {
      const f = sel.dataset.f as "subject" | "status" | "author";
      const values = [...new Set(this.rows.map((r) => r[f]).filter(Boolean))].sort();
      const all = f === "subject" ? "All subjects" : f === "status" ? "Any status" : "All authors";
      sel.innerHTML = `<option value="">${all}</option>` + values.map((v) => `<option>${esc(v)}</option>`).join("");
      if (values.includes(this.filter[f])) sel.value = this.filter[f];
      else this.filter[f] = "";
    }
  }

  private shownRows(): Row[] {
    const f = this.filter;
    const rows = this.rows.filter(
      (r) =>
        (!f.subject || r.subject === f.subject) &&
        (!f.status || r.status === f.status) &&
        (!f.author || r.author === f.author) &&
        (!f.text || [r.subject, r.comments, r.author, r.pageLabel, r.status, r.measurement].join(" ").toLowerCase().includes(f.text)),
    );
    const col = COLUMNS.find((c) => c.key === this.prefs.sort) ?? COLUMNS[0];
    const key = col.sortBy ?? ((r: Row) => String(r[col.key]));
    const dir = this.prefs.desc ? -1 : 1;
    return rows.sort((x, y) => {
      const a = key(x);
      const b = key(y);
      const c = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
      return c * dir || x.page - y.page || x.a.id - y.a.id;
    });
  }

  private render(): void {
    const cols = COLUMNS.filter((c) => this.prefs.shown.includes(c.key));
    this.head.innerHTML = cols
      .map((c) => {
        const on = c.key === this.prefs.sort;
        return `<th scope="col" data-key="${c.key}" aria-sort="${on ? (this.prefs.desc ? "descending" : "ascending") : "none"}" style="${c.width ? `width:${c.width}` : ""}"><button type="button">${c.label}${on ? (this.prefs.desc ? " ▾" : " ▴") : ""}</button></th>`;
      })
      .join("");
    for (const th of this.head.querySelectorAll<HTMLElement>("th"))
      th.querySelector("button")!.addEventListener("click", () => {
        if (this.prefs.sort === th.dataset.key) this.prefs.desc = !this.prefs.desc;
        else {
          this.prefs.sort = th.dataset.key!;
          this.prefs.desc = false;
        }
        this.savePrefs();
        this.render();
      });
    const rows = this.shownRows();
    this.countEl.textContent = this.rows.length ? (rows.length === this.rows.length ? `${rows.length}` : `${rows.length} of ${this.rows.length}`) : "";
    if (!this.rows.length) {
      this.body.innerHTML = `<tr class="ml-empty"><td colspan="${cols.length}">No markups yet. Use the Markup tools to highlight, draw, comment and measure.</td></tr>`;
      return;
    }
    const frag = document.createDocumentFragment();
    for (const r of rows) {
      const tr = document.createElement("tr");
      tr.dataset.key = `${r.page}:${r.a.id}`;
      tr.tabIndex = -1;
      if (this.selected.has(tr.dataset.key)) tr.classList.add("selected");
      for (const c of cols) {
        const td = document.createElement("td");
        td.dataset.key = c.key;
        if (c.key === "color") {
          if (r.color) td.innerHTML = `<span class="ml-swatch" style="background:${r.color}"></span>`;
        } else if (c.key === "status") {
          const sel = document.createElement("select");
          sel.setAttribute("aria-label", "Status");
          sel.innerHTML = STATUSES.map((s) => `<option value="${s}">${s || "—"}</option>`).join("");
          sel.value = r.status;
          sel.addEventListener("change", () => this.setStatus(r, sel.value));
          td.append(sel);
        } else if (c.key === "locked") {
          td.textContent = r.locked ? "Yes" : "";
        } else {
          td.textContent = String(r[c.key] ?? "");
          if (c.key === "comments") td.title = r.comments;
        }
        tr.append(td);
      }
      tr.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest("select")) return;
        this.host.reveal(r.page, r.a.id);
        tr.focus({ preventScroll: true });
      });
      frag.append(tr);
    }
    this.body.replaceChildren(frag);
  }

  private onKey(e: KeyboardEvent): void {
    const tr = (e.target as HTMLElement).closest<HTMLElement>("tbody tr");
    if (!tr?.dataset.key) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      const next = (e.key === "ArrowDown" ? tr.nextElementSibling : tr.previousElementSibling) as HTMLElement | null;
      next?.click();
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      const [page, id] = tr.dataset.key.split(":").map(Number);
      const row = this.rows.find((r) => r.page === page && r.a.id === id);
      if (row?.locked) return this.host.toast("That markup is locked. Right-click it to unlock it.");
      const next = (tr.nextElementSibling ?? tr.previousElementSibling) as HTMLElement | null;
      void this.host.edit({ op: "annot-delete", items: [{ page, id }] }).then(() => next?.dataset.key && setTimeout(() => this.body.querySelector<HTMLElement>(`tr[data-key="${next.dataset.key}"]`)?.focus(), 400));
    }
  }

  private setStatus(r: Row, status: string): void {
    // Review status is a reply carrying a state, as Acrobat and Bluebeam write it.
    void this.host.edit({
      op: "annot-add",
      page: r.page,
      spec: { type: "Text", rect: r.a.rect, contents: `Status: ${status || "None"}`, replyTo: r.a.id, state: status || "None", author: this.host.author() || undefined },
    });
  }

  private exportCsv(): void {
    const cols = COLUMNS.filter((c) => this.prefs.shown.includes(c.key) && c.key !== "color");
    const cell = (v: unknown) => {
      const s = String(v ?? "");
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = this.shownRows();
    if (!rows.length) return this.host.toast("There are no markups to export.");
    const lines = [cols.map((c) => c.label).join(","), ...rows.map((r) => cols.map((c) => cell(c.key === "locked" ? (r.locked ? "Yes" : "") : r[c.key])).join(","))];
    download("﻿" + lines.join("\r\n"), `${baseName(this.host.fileName())}-markups.csv`, "text/csv");
  }

  private resizable(grip: HTMLElement): void {
    grip.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const startY = e.clientY;
      const startH = this.root.getBoundingClientRect().height;
      const move = (ev: PointerEvent) => {
        this.prefs.height = Math.round(Math.min(Math.max(startH + startY - ev.clientY, 120), innerHeight * 0.7));
        document.documentElement.style.setProperty("--dock-h", `${this.prefs.height}px`);
      };
      const up = () => {
        grip.removeEventListener("pointermove", move);
        grip.removeEventListener("pointerup", up);
        this.savePrefs();
      };
      grip.addEventListener("pointermove", move);
      grip.addEventListener("pointerup", up);
    });
  }

  private savePrefs(): void {
    try {
      localStorage.setItem(PREFS, JSON.stringify(this.prefs));
    } catch {
      /* storage unavailable */
    }
  }
}

export function measureName(kind: string): string {
  const names: Record<string, string> = { distance: "Length", perimeter: "Perimeter", area: "Area", volume: "Volume", count: "Count", angle: "Angle", radius: "Radius", diameter: "Diameter", arc: "Arc length" };
  return names[kind] ?? kind;
}

export function round(v: number): string {
  return Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(2);
}

function formatDate(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime()) || d.getFullYear() < 1990) return "";
  return d.toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

function noneIsEmpty(s: string): string {
  return s === "None" ? "" : s;
}
