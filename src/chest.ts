// The Tool Chest: any markup (or a set of them, like a cloud with its note) saved
// as a reusable tool, kept in this browser, placed with a click.

import type { AnnotData, AnnotSpec, Pt } from "./engine/protocol";
import { css, specOf } from "./annotate";
import { openForm } from "./dialog";
import { download } from "./util";

export interface ChestTool {
  id: string;
  name: string;
  /** A bar tool saved with its style: picking it draws with that tool and style. */
  preset?: { tool: string; style: Record<string, unknown>; icon: string };
  /** Markups relative to the tool's centre. */
  specs: AnnotSpec[];
  w: number;
  h: number;
}

export interface ChestHost {
  /** Start placing a tool (null stops). */
  start(tool: ChestTool | null): void;
  /** Draw with a saved tool and style. */
  preset(tool: ChestTool): void;
  toast(msg: string): void;
}

const KEY = "scottpdf.toolChest";

function load(): ChestTool[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export class ToolChest {
  private tools = load();
  private menu: HTMLElement;
  private active: string | null = null;
  readonly wrap: HTMLElement;
  private main: HTMLButtonElement;

  constructor(private host: ChestHost) {
    this.wrap = document.createElement("div");
    this.wrap.className = "tool-family";
    this.wrap.dataset.family = "chest";
    this.main = document.createElement("button");
    this.main.type = "button";
    this.main.className = "icon-btn family-main";
    this.main.title = "Tool Chest: your saved markups";
    this.main.setAttribute("aria-label", "Tool Chest");
    this.main.setAttribute("aria-haspopup", "menu");
    this.main.setAttribute("aria-pressed", "false");
    this.main.innerHTML = `<svg viewBox="0 0 24 24"><path d="M3 9h18v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" fill="currentColor" fill-opacity=".2"/><path d="M3 9l2-4h14l2 4M3 13h18M10 13v2h4v-2"/></svg>`;
    // A ▾ like the other families have; the chest button itself opens the menu too.
    const more = document.createElement("button");
    more.type = "button";
    more.className = "family-more";
    more.setAttribute("aria-label", "Open the Tool Chest");
    more.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>';
    more.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.menu.hidden) this.open();
      else this.close();
    });
    this.wrap.append(this.main, more);
    this.menu = document.createElement("div");
    this.menu.className = "tool-menu chest-menu";
    this.menu.dataset.family = "chest";
    this.menu.setAttribute("role", "menu");
    this.menu.hidden = true;
    document.body.append(this.menu);
    this.main.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.menu.hidden) this.open();
      else this.close();
    });
    document.addEventListener("pointerdown", (e) => {
      if (!this.menu.hidden && !(e.target as HTMLElement).closest(".chest-menu, [data-family='chest']")) this.close();
    });
    window.addEventListener("resize", () => this.close());
  }

  /** The tool being placed, if any. */
  get current(): ChestTool | null {
    return this.tools.find((t) => t.id === this.active) ?? null;
  }

  /** The markup tool changed: stop placing unless it's still the chest. */
  toolChanged(tool: string): void {
    if (tool !== "chest") this.active = null;
    this.main.setAttribute("aria-pressed", String(tool === "chest"));
  }

  private open(): void {
    const list = this.tools
      .map(
        (t) => `<div class="chest-row${t.id === this.active ? " active" : ""}" data-id="${t.id}">
          <button type="button" class="tool-item chest-pick" role="menuitem">${t.preset ? presetPreview(t) : preview(t)}<span class="tool-name">${esc(t.name)}</span></button>
          <button type="button" class="icon-btn chest-del" title="Remove from Tool Chest" aria-label="Remove ${esc(t.name)}"><svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg></button>
        </div>`,
      )
      .join("");
    this.menu.innerHTML = `<div class="menu-heading">Tool Chest</div>
      ${list || `<p class="chest-empty">Two ways to fill it:<br>• Right-click a tool on this bar and choose <b>Add to Tool Chest</b> to keep it with its colour and line.<br>• Right-click a markup on the page (or several) to keep a copy you can place again with a click.<br>It stays in this browser; Export to move it.</p>`}
      <div class="chest-foot">
        <button type="button" class="btn small" data-act="import">Import…</button>
        <button type="button" class="btn small" data-act="export" ${this.tools.length ? "" : "disabled"}>Export</button>
      </div>`;
    for (const row of this.menu.querySelectorAll<HTMLElement>(".chest-row")) {
      const t = this.tools.find((x) => x.id === row.dataset.id)!;
      row.querySelector(".chest-pick")!.addEventListener("click", () => {
        this.close();
        if (t.preset) {
          this.active = null;
          this.host.preset(t);
          return;
        }
        this.active = t.id;
        this.host.start(t);
      });
      row.querySelector(".chest-del")!.addEventListener("click", () => {
        this.tools = this.tools.filter((x) => x.id !== t.id);
        if (this.active === t.id) {
          this.active = null;
          this.host.start(null);
        }
        this.save();
        this.open();
      });
    }
    this.menu.querySelector('[data-act="export"]')!.addEventListener("click", () => {
      download(JSON.stringify({ scottpdfToolChest: 1, tools: this.tools }, null, 1), "tool-chest.scottpdf-tools.json", "application/json");
      this.close();
    });
    this.menu.querySelector('[data-act="import"]')!.addEventListener("click", () => this.importFile());
    this.menu.hidden = false;
    const r = this.wrap.getBoundingClientRect();
    const w = this.menu.offsetWidth;
    this.menu.style.left = `${Math.max(6, Math.min(r.left, innerWidth - w - 6))}px`;
    this.menu.style.top = `${r.bottom + 4}px`;
    this.menu.style.maxHeight = `${Math.max(160, innerHeight - r.bottom - 12)}px`;
  }

  private close(): void {
    this.menu.hidden = true;
  }

  private save(): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.tools));
    } catch {
      this.host.toast("This browser won't keep the Tool Chest (storage is full or turned off).");
    }
  }

  private importFile(): void {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.addEventListener("change", async () => {
      const f = input.files?.[0];
      if (!f) return;
      try {
        const data = JSON.parse(await f.text()) as { tools?: ChestTool[] };
        const incoming = (data.tools ?? []).filter((t) => t && typeof t.name === "string" && Array.isArray(t.specs));
        if (!incoming.length) throw new Error();
        for (const t of incoming) this.tools.push({ ...t, id: crypto.randomUUID() });
        this.save();
        this.host.toast(`Added ${incoming.length} tool${incoming.length === 1 ? "" : "s"} to the Tool Chest.`);
      } catch {
        this.host.toast("That file isn't a ScottPDF Tool Chest export.");
      }
    });
    input.click();
    this.close();
  }

  /** Save a bar tool with its current style. */
  async addPreset(tool: string, label: string, icon: string, style: Record<string, unknown>): Promise<void> {
    const v = await openForm({
      title: "Add to Tool Chest",
      description: `Keep ${label.toLowerCase()} with its current colour, line and fill, to pick it again from the Tool Chest.`,
      fields: [{ kind: "text", key: "name", label: "Name", value: label, required: true }],
      submitLabel: "Save tool",
    });
    if (!v) return;
    this.tools.push({ id: crypto.randomUUID(), name: String(v.name).trim(), specs: [], w: 0, h: 0, preset: { tool, style, icon } });
    this.save();
    this.host.toast(`Saved “${String(v.name).trim()}” in the Tool Chest.`);
  }

  /** Save the selected markups as one tool. */
  async add(selection: AnnotData[]): Promise<void> {
    const usable = selection.filter((a) => a.editable && a.replyTo === null && !a.measure && !(a.type === "Stamp" && !a.icon));
    if (!usable.length) {
      this.host.toast(selection.some((a) => a.measure) ? "Measurements are saved as Takeoff items instead (in the Takeoff tab)." : "That markup can't be saved as a tool.");
      return;
    }
    const x0 = Math.min(...usable.map((a) => a.rect.x));
    const y0 = Math.min(...usable.map((a) => a.rect.y));
    const x1 = Math.max(...usable.map((a) => a.rect.x + a.rect.width));
    const y1 = Math.max(...usable.map((a) => a.rect.y + a.rect.height));
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const v = await openForm({
      title: "Add to Tool Chest",
      description: `Save ${usable.length === 1 ? "this markup" : `these ${usable.length} markups`} as a tool you can place again with a click, in any document.`,
      fields: [{ kind: "text", key: "name", label: "Name", value: defaultName(usable), required: true }],
      submitLabel: "Save tool",
    });
    if (!v) return;
    const specs = usable.map((a) => {
      const s = specOf(a, -cx, -cy);
      delete s.author;
      return s;
    });
    this.tools.push({ id: crypto.randomUUID(), name: String(v.name).trim(), specs, w: x1 - x0, h: y1 - y0 });
    this.save();
    this.host.toast(`Saved “${String(v.name).trim()}” in the Tool Chest.`);
  }

  /** The specs to create for a tool placed with its centre at a point. */
  static place(tool: ChestTool, at: Pt): AnnotSpec[] {
    return tool.specs.map((s) => {
      const shift = (p: Pt): Pt => [p[0] + at[0], p[1] + at[1]];
      return {
        ...s,
        rect: s.rect ? { ...s.rect, x: s.rect.x + at[0], y: s.rect.y + at[1] } : undefined,
        quads: s.quads?.map((q) => q.map((v, i) => v + (i % 2 ? at[1] : at[0]))),
        vertices: s.vertices?.map(shift),
        ink: s.ink?.map((st) => st.map(shift)),
        line: s.line ? [shift(s.line[0]), shift(s.line[1])] : undefined,
        callout: s.callout?.map(shift),
      };
    });
  }
}

function defaultName(list: AnnotData[]): string {
  const a = list[0];
  if (list.length === 1 && a.contents?.trim()) return a.contents.trim().split("\n")[0].slice(0, 40);
  const names: Record<string, string> = { Square: "Box", Circle: "Ellipse", Polygon: "Polygon", PolyLine: "Polyline", Line: "Line", Ink: "Drawing", FreeText: "Text", Stamp: "Stamp", Text: "Note" };
  return list.length > 1 ? `${names[a.type] ?? a.type} set` : names[a.type] ?? a.type;
}

/** A small picture of a tool for its menu. */
function preview(t: ChestTool): string {
  const pad = 2;
  const w = Math.max(t.w, 1);
  const h = Math.max(t.h, 1);
  const vb = `${-w / 2 - pad} ${-h / 2 - pad} ${w + pad * 2} ${h + pad * 2}`;
  const sw = Math.max(w, h) / 14;
  const body = t.specs
    .map((s) => {
      const c = s.color ? css(s.color) : "currentColor";
      const fill = s.interior ? css(s.interior) : "none";
      const st = `stroke="${c}" stroke-width="${sw}" fill="${fill}"`;
      if (s.vertices) return `<polyline points="${s.vertices.map((p) => p.join(",")).join(" ")}${s.type === "Polygon" ? " " + s.vertices[0].join(",") : ""}" ${st}/>`;
      if (s.line) return `<line x1="${s.line[0][0]}" y1="${s.line[0][1]}" x2="${s.line[1][0]}" y2="${s.line[1][1]}" ${st}/>`;
      if (s.ink) return s.ink.map((k) => `<polyline points="${k.map((p) => p.join(",")).join(" ")}" ${st} fill="none"/>`).join("");
      const r = s.rect;
      if (!r) return "";
      if (s.type === "Circle") return `<ellipse cx="${r.x + r.width / 2}" cy="${r.y + r.height / 2}" rx="${r.width / 2}" ry="${r.height / 2}" ${st}/>`;
      if (s.type === "FreeText" || s.type === "Stamp") return `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" stroke="${s.textColor ? css(s.textColor) : c}" stroke-width="${sw}" fill="none" stroke-dasharray="${sw * 2} ${sw}"/><path d="M${r.x + r.width * 0.2} ${r.y + r.height / 2}h${r.width * 0.6}" stroke="${s.textColor ? css(s.textColor) : c}" stroke-width="${sw * 1.4}"/>`;
      return `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" ${st}/>`;
    })
    .join("");
  return `<svg class="chest-preview" viewBox="${vb}" preserveAspectRatio="xMidYMid meet">${body}</svg>`;
}

/** A saved bar tool: its icon in its colour. */
function presetPreview(t: ChestTool): string {
  const c = t.preset!.style.color as [number, number, number] | undefined;
  const color = c ? css(c) : "currentColor";
  return t.preset!.icon.replace("<svg", `<svg class="chest-preview" style="color:${color}"`);
}
