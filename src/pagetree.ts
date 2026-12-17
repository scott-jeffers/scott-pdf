// The page tree: each page's markups listed under its thumbnail in the Pages
// panel, like LDGraph's navigator nests results and graphs under their table.
// A summary line (count and measured totals) opens and closes the list; a row
// shows the markup's colour, name and measurement and jumps to it on click.

import type { Engine } from "./engine/client";
import type { AnnotData } from "./engine/protocol";
import { css, markupName } from "./annotate";
import { measureName } from "./markupslist";

export interface PageTreeHost {
  reveal(page: number, id: number): void;
  /** Open the Markups list (for "+N more"). */
  openList(): void;
}

/** Rows shown per page before "+N more". */
const MAX_ROWS = 8;

const nf = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 2 });

/** A short number for a narrow column: 2,340 / 64.5 / 0.42. */
export function shortNum(v: number): string {
  const a = Math.abs(v);
  return a >= 100 ? nf.format(v) : a >= 10 ? nf1.format(v) : nf2.format(v);
}

interface Item {
  id: number;
  page: number;
  name: string;
  value: string;
  color: string;
  measure?: { value: number; unit: string; kind: string };
}

export function treeItem(a: AnnotData): Item {
  const m = a.measure;
  let name: string;
  if (m) name = m.subject || measureName(m.kind);
  else {
    name = markupName(a);
    const text = (a.contents ?? "").trim().replace(/\s+/g, " ");
    if (text) name += ` · ${text}`;
  }
  return {
    id: a.id,
    page: a.page,
    name,
    value: !m ? "" : m.kind === "count" ? "1" : `${shortNum(m.value)} ${m.unit}`,
    color: a.color ? css(a.color) : a.textColor ? css(a.textColor) : "transparent",
    measure: m ? { value: m.value, unit: m.unit, kind: m.kind } : undefined,
  };
}

/** "5 markups · 2,340 sf · 64 ft": the count, then up to two measured totals by unit (largest first). */
export function pageSummary(items: Item[]): string {
  const n = items.length;
  const totals = new Map<string, number>();
  for (const it of items) {
    const m = it.measure;
    if (!m || m.kind === "count" || m.kind === "angle" || !m.unit) continue;
    totals.set(m.unit, (totals.get(m.unit) ?? 0) + m.value);
  }
  const parts = [`${n} markup${n === 1 ? "" : "s"}`];
  const byCount = [...totals.entries()].sort((a, b) => countOf(items, b[0]) - countOf(items, a[0]));
  for (const [unit, v] of byCount.slice(0, 2)) parts.push(`${shortNum(v)} ${unit}`);
  return parts.join(" · ");
}

function countOf(items: Item[], unit: string): number {
  return items.filter((i) => i.measure?.unit === unit).length;
}

export class PageTree {
  private byPage = new Map<number, Item[]>();
  /** Pages whose list was closed by hand (kept across refreshes). */
  private closed = new Set<number>();
  private selected = new Set<string>();
  private timer = 0;

  constructor(
    private engine: Engine,
    private thumbs: HTMLElement,
    private host: PageTreeHost,
  ) {
    thumbs.addEventListener("click", (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>(".pt-row");
      if (row) {
        e.stopPropagation();
        this.host.reveal(Number(row.dataset.page), Number(row.dataset.id));
        return;
      }
      if ((e.target as HTMLElement).closest(".pt-more")) {
        e.stopPropagation();
        this.host.openList();
      }
    });
    thumbs.addEventListener(
      "toggle",
      (e) => {
        const d = e.target as HTMLDetailsElement;
        if (!d.classList?.contains("pt-kids")) return;
        const page = Number(d.dataset.page);
        if (d.open) this.closed.delete(page);
        else this.closed.add(page);
      },
      true,
    );
  }

  /** Re-read the markups soon (coalesces bursts of edits and page rebuilds). */
  refresh(): void {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.load(), 200);
  }

  clear(): void {
    clearTimeout(this.timer);
    this.byPage.clear();
    this.closed.clear();
    this.thumbs.querySelectorAll(".pt-kids").forEach((el) => el.remove());
  }

  /** Mark the rows of the markups selected on the page. */
  showSelection(items: { page: number; id: number }[]): void {
    this.selected = new Set(items.map((t) => `${t.page}:${t.id}`));
    for (const row of this.thumbs.querySelectorAll<HTMLElement>(".pt-row"))
      row.classList.toggle("selected", this.selected.has(`${row.dataset.page}:${row.dataset.id}`));
  }

  private async load(): Promise<void> {
    let all: AnnotData[] = [];
    try {
      await this.engine.idle();
      all = await this.engine.call("all-annots", {});
    } catch {
      all = [];
    }
    this.byPage.clear();
    for (const a of all) {
      if (a.replyTo !== null || a.type === "Popup" || a.type === "Link" || a.type === "Widget") continue;
      const list = this.byPage.get(a.page) ?? [];
      list.push(treeItem(a));
      this.byPage.set(a.page, list);
    }
    this.render();
  }

  private render(): void {
    this.thumbs.querySelectorAll(".pt-kids").forEach((el) => el.remove());
    for (const thumb of this.thumbs.querySelectorAll<HTMLElement>(".thumb[data-index]")) {
      const page = Number(thumb.dataset.index);
      const items = this.byPage.get(page);
      if (!items?.length) continue;
      thumb.after(this.build(page, items));
    }
  }

  private build(page: number, items: Item[]): HTMLElement {
    const d = document.createElement("details");
    d.className = "pt-kids";
    d.dataset.page = String(page);
    d.open = !this.closed.has(page);
    const sum = document.createElement("summary");
    sum.textContent = pageSummary(items);
    d.append(sum);
    const list = document.createElement("div");
    list.className = "pt-list";
    list.setAttribute("role", "list");
    for (const it of items.slice(0, MAX_ROWS)) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "pt-row";
      row.setAttribute("role", "listitem");
      row.dataset.page = String(page);
      row.dataset.id = String(it.id);
      row.style.setProperty("--c", it.color);
      row.title = it.value ? `${it.name}: ${it.value}` : it.name;
      if (this.selected.has(`${page}:${it.id}`)) row.classList.add("selected");
      const dot = document.createElement("span");
      dot.className = "pt-dot";
      const name = document.createElement("span");
      name.className = "pt-name";
      name.textContent = it.name;
      row.append(dot, name);
      if (it.value) {
        const v = document.createElement("span");
        v.className = "pt-value";
        v.textContent = it.value;
        row.append(v);
      }
      list.append(row);
    }
    if (items.length > MAX_ROWS) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "pt-more link";
      more.textContent = `+${items.length - MAX_ROWS} more in the Markups list`;
      list.append(more);
    }
    d.append(list);
    return d;
  }
}
