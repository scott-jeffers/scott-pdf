// Fillable form fields: live inputs placed over each field on the page.

import type { Engine } from "./engine/client";
import type { EditOp, LinkData, WidgetData } from "./engine/protocol";
import { openForm, showField } from "./dialog";
import { checkFormula, checkValue, formatValue, specialName, type CalcOp, type CalcSpec, type FormatSpec } from "./engine/formcalc";
import type { Viewer } from "./viewer";

export interface FormHost {
  edit(op: EditOp): Promise<unknown>;
  /** Run a push button's action (print, reset, open a link, go to a page). */
  pressButton(f: WidgetData): void;
  /** Tell the person something briefly. */
  notify(message: string): void;
  sign(field: WidgetData): void;
  goTo(page: number): void;
  deleteLink(page: number, index: number, label: string): void;
  /** Follow a link to another file ("file:A-201.pdf#page=3"), through a set that holds it. */
  openFileLink(uri: string): void;
}

export type LayerTarget = { kind: "field"; field: WidgetData } | { kind: "link"; link: LinkData; page: number; index: number };

export class FormLayer {
  /** The field picked for moving, resizing or deleting while marking up. */
  private picked: { page: number; id: number } | null = null;
  private shown = new Map<number, HTMLElement>();
  private fields = new Map<number, WidgetData[]>();
  private targets = new WeakMap<Element, LayerTarget>();

  /** The field or link under an element, for the right-click menu. */
  targetOf(el: Element): LayerTarget | null {
    for (let e: Element | null = el; e && !e.classList.contains("form-layer"); e = e.parentElement) {
      const t = this.targets.get(e);
      if (t) return t;
    }
    return null;
  }

  constructor(
    private engine: Engine,
    private viewer: Viewer,
    private host: FormHost,
  ) {
    // Arrow keys nudge the picked field; Delete removes it.
    document.addEventListener("keydown", (e) => {
      const f = this.pickedField();
      if (!f || !document.body.classList.contains("arranging-fields") || document.querySelector("dialog[open], .context-menu")) return;
      const t = e.target as HTMLElement;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return;
      const step = e.shiftKey ? 10 : 1;
      const d: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (d[e.key]) {
        e.preventDefault();
        e.stopPropagation();
        void this.setRect(f, { ...f.rect, x: f.rect.x + d[e.key][0], y: f.rect.y + d[e.key][1] });
      } else if ((e.key === "Delete" || e.key === "Backspace") && !f.signed) {
        e.preventDefault();
        e.stopPropagation();
        this.picked = null;
        void this.host.edit({ op: "field-delete", page: f.page, id: f.id });
      } else if (e.key === "Escape") {
        this.pick(null);
      }
    }, true);
    document.addEventListener("pointerdown", (e) => {
      if (this.picked && !(e.target as HTMLElement).closest(".ff-frame, .context-menu, dialog")) this.pick(null);
    });
  }

  private pickedField(): WidgetData | null {
    const p = this.picked;
    return p ? this.fields.get(p.page)?.find((f) => f.id === p.id) ?? null : null;
  }

  private pick(target: { page: number; id: number } | null): void {
    this.picked = target;
    for (const el of document.querySelectorAll<HTMLElement>(".ff-frame")) el.classList.toggle("picked", !!target && el.dataset.page === String(target.page) && el.dataset.id === String(target.id));
  }

  private async setRect(f: WidgetData, rect: WidgetData["rect"]): Promise<void> {
    const r = { x: Math.round(rect.x * 10) / 10, y: Math.round(rect.y * 10) / 10, width: Math.max(6, Math.round(rect.width * 10) / 10), height: Math.max(6, Math.round(rect.height * 10) / 10) };
    // Keep the new place right away, so quick nudges build on each other.
    f.rect = r;
    await this.host.edit({ op: "field-update", page: f.page, id: f.id, field: { rect: r } });
    await this.reload([f.page]);
  }

  /**
   * While marking up, each field gets a frame: drag it to move the field, drag a
   * corner to resize, double-click for its properties. (Close Markup to fill in.)
   */
  private frame(f: WidgetData): HTMLElement {
    const el = document.createElement("div");
    el.className = "ff-frame" + (this.picked?.page === f.page && this.picked.id === f.id ? " picked" : "");
    el.dataset.page = String(f.page);
    el.dataset.id = String(f.id);
    el.title = `${f.label || f.name} · drag to move, corners to resize, double-click for properties`;
    this.targets.set(el, { kind: "field", field: f });
    const place = (r: WidgetData["rect"]) => Object.assign(el.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });
    place(f.rect);
    for (const c of ["nw", "ne", "sw", "se"]) {
      const h = document.createElement("span");
      h.className = `ff-handle ${c}`;
      h.dataset.corner = c;
      el.append(h);
    }
    el.addEventListener("dblclick", () => void this.properties(f));
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.pick({ page: f.page, id: f.id });
      const corner = (e.target as HTMLElement).dataset.corner;
      const k = el.getBoundingClientRect().width / f.rect.width || 1;
      const sx = e.clientX;
      const sy = e.clientY;
      let r = { ...f.rect };
      el.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => {
        const dx = (ev.clientX - sx) / k;
        const dy = (ev.clientY - sy) / k;
        r = { ...f.rect };
        if (!corner) {
          r.x += dx;
          r.y += dy;
        } else {
          if (corner.includes("w")) {
            r.x += dx;
            r.width -= dx;
          } else r.width += dx;
          if (corner.includes("n")) {
            r.y += dy;
            r.height -= dy;
          } else r.height += dy;
          // Checkboxes and radio buttons stay square.
          if (f.kind === "checkbox" || f.kind === "radio") r.width = r.height = Math.max(r.width, r.height);
        }
        place(r);
      };
      const up = () => {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        el.removeEventListener("pointercancel", up);
        if (Math.abs(r.x - f.rect.x) > 0.3 || Math.abs(r.y - f.rect.y) > 0.3 || Math.abs(r.width - f.rect.width) > 0.3 || Math.abs(r.height - f.rect.height) > 0.3) void this.setRect(f, r);
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
    });
    return el;
  }

  /** True if the document has any fields on pages seen so far. */
  get hasFields(): boolean {
    for (const list of this.fields.values()) if (list.length) return true;
    return false;
  }

  async pageShown(page: number): Promise<void> {
    const layer = this.viewer.pageLayer(page);
    if (!layer) return;
    let el = layer.querySelector<HTMLElement>(".form-layer");
    if (!el) {
      el = document.createElement("div");
      el.className = "form-layer";
      layer.append(el);
    }
    this.shown.set(page, el);
    await this.load(page);
  }

  pageHidden(page: number): void {
    this.shown.get(page)?.replaceChildren();
    this.shown.delete(page);
    this.fields.delete(page);
  }

  reset(): void {
    this.shown.clear();
    this.fields.clear();
  }

  async reload(pages?: number[]): Promise<void> {
    const list = pages ?? [...this.shown.keys()];
    await Promise.all(list.filter((p) => this.shown.has(p)).map((p) => this.load(p)));
  }

  private async load(page: number): Promise<void> {
    let list: WidgetData[];
    let links: LinkData[] = [];
    try {
      [list, links] = await Promise.all([this.engine.call("widgets", { page }), this.engine.call("links", { page }).catch(() => [])]);
    } catch {
      return;
    }
    const el = this.shown.get(page);
    if (!el) return;
    this.fields.set(page, list);
    // The field being typed in is left exactly as it is (rebuilding it would
    // drop what's being typed and the cursor); everything else is rebuilt.
    const active = el.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    const typing = active instanceof HTMLTextAreaElement || (active instanceof HTMLInputElement && !["checkbox", "radio", "date"].includes(active.type));
    const keep = active && typing && !(active as HTMLInputElement).readOnly && list.some((f) => String(f.id) === active.dataset.id) ? active : null;
    const arranging = document.body.classList.contains("arranging-fields");
    const nodes = [
      ...links.map((l, i) => this.link(l, page, i)),
      ...list.map((f) => (keep && String(f.id) === keep.dataset.id ? keep : this.input(f))),
      ...(arranging ? list.map((f) => this.frame(f)) : []),
    ];
    for (const c of [...el.children]) if (c !== keep) c.remove();
    let before = true;
    for (const n of nodes) {
      if (n === keep) before = false;
      else if (keep && before) el.insertBefore(n, keep);
      else el.append(n);
    }
  }

  private input(f: WidgetData): HTMLElement {
    let el: HTMLElement;
    const commit = (value: string) => {
      if (value !== f.value) void this.host.edit({ op: "field-set", page: f.page, id: f.id, value });
    };
    switch (f.kind) {
      case "text": {
        if (f.dateFormat) {
          const d = document.createElement("input");
          d.type = "date";
          d.value = toIsoDate(f.value);
          d.addEventListener("change", () => commit(fromIsoDate(d.value, f.dateFormat!)));
          d.style.fontSize = `${f.fontSize || Math.min(12, Math.max(6, f.rect.height * 0.62))}px`;
          el = d;
          break;
        }
        const t = f.multiline ? document.createElement("textarea") : document.createElement("input");
        if (t instanceof HTMLInputElement) t.type = f.password ? "password" : "text";
        // Formatted fields show "$1,234.50" but are edited as the plain value.
        const shown = () => formatValue(f.value, f.format);
        t.value = shown();
        if (f.maxLen > 0) t.maxLength = f.maxLen;
        if (f.format && (f.format.kind === "number" || f.format.kind === "percent")) t.inputMode = "decimal";
        if (f.calc) t.readOnly = true;
        t.addEventListener("focus", () => {
          if (!f.calc && f.format && f.format.kind !== "percent") t.value = f.value;
          t.removeAttribute("aria-invalid");
        });
        t.addEventListener("blur", () => {
          if (t.value === f.value && !t.hasAttribute("aria-invalid")) t.value = shown();
        });
        t.addEventListener("change", () => {
          if (f.calc) return;
          const r = checkValue(t.value, f.format, f.validate);
          if ("error" in r) {
            t.setAttribute("aria-invalid", "true");
            this.host.notify(`${f.label || f.name}: ${r.error}`);
            t.value = shown();
            setTimeout(() => t.removeAttribute("aria-invalid"), 2500);
            return;
          }
          commit(r.value);
        });
        t.addEventListener("keydown", (e) => {
          if ((e as KeyboardEvent).key === "Enter" && t instanceof HTMLInputElement) t.blur();
        });
        const size = f.fontSize || Math.min(12, Math.max(6, f.rect.height * 0.62));
        t.style.fontSize = `${size}px`;
        el = t;
        break;
      }
      case "checkbox":
      case "radio": {
        const b = document.createElement("button");
        b.type = "button";
        const on = f.value !== "" && f.value !== "Off";
        b.setAttribute("role", f.kind);
        b.setAttribute("aria-checked", String(on));
        b.addEventListener("click", () => void this.host.edit({ op: "field-set", page: f.page, id: f.id, value: on && f.kind === "checkbox" ? "off" : "on" }));
        el = b;
        break;
      }
      case "combo":
      case "list": {
        const s = document.createElement("select");
        if (f.kind === "list") s.size = Math.max(2, Math.min(f.options.length, Math.floor(f.rect.height / 12)));
        if (f.kind === "combo" && !f.options.includes(f.value)) s.append(new Option("", ""));
        for (const o of f.options) s.append(new Option(o, o));
        s.value = f.value;
        s.addEventListener("change", () => commit(s.value));
        s.style.fontSize = `${f.fontSize || Math.min(12, Math.max(6, f.rect.height * 0.6))}px`;
        el = s;
        break;
      }
      case "signature": {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = f.signed ? "" : "Sign here";
        b.addEventListener("click", () => this.host.sign(f));
        el = b;
        break;
      }
      case "button": {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = f.caption ?? "";
        b.addEventListener("click", () => this.host.pressButton(f));
        el = b;
        break;
      }
      default: {
        el = document.createElement("div");
      }
    }
    el.className = `ff ff-${f.kind}`;
    el.dataset.id = String(f.id);
    el.title = f.label || f.name;
    el.setAttribute("aria-label", f.label || f.name);
    if (f.readOnly && "disabled" in el) (el as HTMLInputElement).disabled = true;
    if (f.required) {
      el.setAttribute("aria-required", "true");
      el.classList.add("required");
    }
    if (f.calc) {
      el.classList.add("calculated");
      el.title = `${f.label || f.name} (calculated)`;
    }
    if (f.signed) {
      el.classList.add("signed");
      el.title = "Digitally signed. Click to check the signature.";
      el.setAttribute("aria-label", `${f.label || f.name}: digitally signed. Check the signature.`);
    }
    el.style.left = `${f.rect.x}px`;
    el.style.top = `${f.rect.y}px`;
    el.style.width = `${f.rect.width}px`;
    el.style.height = `${f.rect.height}px`;
    this.targets.set(el, { kind: "field", field: f });
    return el;
  }

  private link(l: LinkData, page: number, index: number): HTMLElement {
    const a = document.createElement("a");
    this.targets.set(a, { kind: "link", link: l, page, index });
    a.className = "pdf-link";
    Object.assign(a.style, { left: `${l.rect.x}px`, top: `${l.rect.y}px`, width: `${l.rect.width}px`, height: `${l.rect.height}px` });
    if (l.page !== null) {
      a.href = "#";
      a.title = `Go to page ${l.page + 1}`;
      a.addEventListener("click", (e) => {
        e.preventDefault();
        this.host.goTo(l.page!);
      });
    } else if (/^(https?:|mailto:|tel:)/i.test(l.uri)) {
      a.href = l.uri;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.title = l.uri;
    } else if (/^file:/i.test(l.uri)) {
      // Another PDF of a drawing set: opened from the set that holds it, never from the disk directly.
      const m = /([^/\\]+?)(?:#page=(\d+))?$/.exec(l.uri.replace(/^file:(\/\/\/?)?/i, ""));
      a.href = "#";
      a.title = m ? `Go to ${safeDecode(m[1])}${m[2] ? `, page ${m[2]}` : ""}` : l.uri;
      a.addEventListener("click", (e) => {
        e.preventDefault();
        this.host.openFileLink(l.uri);
      });
    } else {
      // Other schemes (javascript:, launch actions) are not followed.
      a.title = `Link not opened for safety: ${l.uri}`;
      a.addEventListener("click", (e) => e.preventDefault());
    }
    return a;
  }

  /** Field properties: name, choices, format, calculation, checks, button action. */
  async properties(f: WidgetData): Promise<void> {
    const text = f.kind === "text";
    const button = f.kind === "button";
    const names = text ? new Set((await this.engine.call("form-data", {})).map((x) => x.name)) : new Set<string>();
    const fmt = f.format;
    const fmtKey = !fmt
      ? "none"
      : fmt.kind === "number"
        ? fmt.currency
          ? "currency"
          : "number"
        : fmt.kind === "percent"
          ? "percent"
          : fmt.kind === "date"
            ? "date"
            : `special${fmt.which}`;
    const calc = f.calc;
    const calcKey = !calc ? "none" : calc.kind === "formula" ? "formula" : calc.op;
    const action = f.action ?? { kind: "none" };
    const v = await openForm({
      title: button ? "Button properties" : "Form field properties",
      fields: [
        { kind: "text", key: "name", label: "Name", value: f.name, required: true, hint: text ? "Calculations refer to fields by name. Fields with the same name share a value." : "Fields with the same name share a value." },
        ...(f.kind === "combo" || f.kind === "list"
          ? [{ kind: "textarea" as const, key: "options", label: "Choices (one per line)", value: f.options.join("\n"), rows: 5 }]
          : []),
        ...(button
          ? [
              { kind: "text" as const, key: "caption", label: "Label", value: f.caption ?? "" },
              {
                kind: "select" as const,
                key: "action",
                label: "When clicked",
                value: action.kind,
                options: [
                  ["print", "Print the document"],
                  ["reset", "Clear the form"],
                  ["url", "Open a web page"],
                  ["page", "Go to a page"],
                  ["none", "Do nothing"],
                ] as [string, string][],
              },
              { kind: "text" as const, key: "url", label: "Web address", value: action.kind === "url" ? action.url : "https://", placeholder: "https://example.com" },
              { kind: "number" as const, key: "page", label: "Page", value: action.kind === "page" ? action.page + 1 : 1, min: 1 },
            ]
          : []),
        ...(text
          ? [
              {
                kind: "select" as const,
                key: "format",
                label: "Format",
                value: fmtKey,
                options: [
                  ["none", "None (any text)"],
                  ["number", "Number"],
                  ["currency", "Currency"],
                  ["percent", "Percent"],
                  ["date", "Date"],
                  ["special0", specialName(0)],
                  ["special1", specialName(1)],
                  ["special2", specialName(2)],
                  ["special3", specialName(3)],
                ] as [string, string][],
              },
              {
                kind: "row" as const,
                fields: [
                  { kind: "number" as const, key: "decimals", label: "Decimal places", value: fmt && fmt.kind !== "date" && fmt.kind !== "special" ? fmt.decimals : 2, min: 0, max: 10 },
                  { kind: "text" as const, key: "symbol", label: "Currency symbol", value: fmt?.kind === "number" && fmt.currency ? fmt.currency : "$" },
                ],
              },
              {
                kind: "select" as const,
                key: "datePattern",
                label: "Date format",
                value: fmt?.kind === "date" ? fmt.pattern : f.dateFormat ?? "mm/dd/yyyy",
                options: [
                  ["mm/dd/yyyy", "12/31/2026"],
                  ["dd/mm/yyyy", "31/12/2026"],
                  ["yyyy-mm-dd", "2026-12-31"],
                  ["mm/dd/yy", "12/31/26"],
                ] as [string, string][],
              },
              {
                kind: "select" as const,
                key: "calc",
                label: "Calculate",
                value: calcKey,
                options: [
                  ["none", "Nothing (people type the value)"],
                  ["SUM", "Sum of fields"],
                  ["PRD", "Product of fields"],
                  ["AVG", "Average of fields"],
                  ["MIN", "Smallest of fields"],
                  ["MAX", "Largest of fields"],
                  ["formula", "Formula"],
                ] as [string, string][],
              },
              { kind: "text" as const, key: "fields", label: "Fields", value: calc?.kind === "simple" ? calc.fields.join(", ") : "", placeholder: "e.g. Line 1, Line 2, Line 3", hint: "Field names separated by commas. A group name like “Line” includes Line.1, Line.2…" },
              { kind: "text" as const, key: "formula", label: "Formula", value: calc?.kind === "formula" ? calc.expr : "", placeholder: "e.g. Qty * Price - Discount", hint: "Use + − * / and brackets. Put a backslash before spaces in names: Unit\\ Price." },
              {
                kind: "row" as const,
                fields: [
                  { kind: "text" as const, key: "min", label: "Smallest allowed", value: f.validate?.min !== undefined ? String(f.validate.min) : "", placeholder: "No limit" },
                  { kind: "text" as const, key: "max", label: "Largest allowed", value: f.validate?.max !== undefined ? String(f.validate.max) : "", placeholder: "No limit" },
                ],
              },
            ]
          : []),
        ...(f.kind === "text" && !f.dateFormat ? [{ kind: "checkbox" as const, key: "multiline", label: "Multiple lines", value: f.multiline }] : []),
        ...(!button && f.kind !== "signature" ? [{ kind: "checkbox" as const, key: "required", label: "Required", value: !!f.required }] : []),
        ...(f.kind === "text" || f.kind === "combo" || f.kind === "list" || button
          ? [{ kind: "number" as const, key: "fontSize", label: "Font size (0 = fit)", value: f.fontSize, min: 0, max: 72 }]
          : []),
        { kind: "checkbox", key: "delete", label: "Delete this field", value: false },
      ],
      submitLabel: "Save",
      onChange(values, form) {
        if (button) {
          showField(form, "url", values.action === "url");
          showField(form, "page", values.action === "page");
        }
        if (text) {
          const fm = String(values.format);
          showField(form, "decimals", fm === "number" || fm === "currency" || fm === "percent");
          showField(form, "symbol", fm === "currency");
          showField(form, "datePattern", fm === "date");
          const c = String(values.calc);
          showField(form, "fields", c !== "none" && c !== "formula");
          showField(form, "formula", c === "formula");
          const numeric = fm === "number" || fm === "currency" || fm === "percent" || fm === "none";
          showField(form, "min", numeric);
          showField(form, "max", numeric);
        }
      },
      validate(values) {
        if (values.delete) return null;
        if (text) {
          const c = String(values.calc);
          if (c === "formula") {
            const err = checkFormula(String(values.formula), new Set([...names].filter((n) => n !== f.name)));
            if (err) return err;
          } else if (c !== "none") {
            const list = String(values.fields).split(",").map((x) => x.trim()).filter(Boolean);
            if (!list.length) return "List the fields to calculate from.";
            const missing = list.filter((n) => ![...names].some((x) => x === n || x.startsWith(n + ".")));
            if (missing.length) return `No field named ${missing.map((m) => `“${m}”`).join(", ")}. Names are case-sensitive.`;
          }
          for (const k of ["min", "max"]) if (String(values[k]).trim() && !Number.isFinite(Number(values[k]))) return "Limits must be numbers.";
        }
        if (button && values.action === "url" && !/^(https?:|mailto:)/i.test(String(values.url))) return "Enter a web address starting with https://";
        return null;
      },
    });
    if (!v) return;
    if (v.delete) {
      await this.host.edit({ op: "field-delete", page: f.page, id: f.id });
      return;
    }
    let format: FormatSpec | null | undefined;
    let calcOut: CalcSpec | null | undefined;
    let validate: { min?: number; max?: number } | null | undefined;
    if (text) {
      const fm = String(v.format);
      const decimals = Math.max(0, Math.min(10, Number(v.decimals) || 0));
      format =
        fm === "number"
          ? { kind: "number", decimals, separator: 0, negative: 0, currency: "", currencyFirst: true }
          : fm === "currency"
            ? { kind: "number", decimals, separator: 0, negative: 0, currency: String(v.symbol), currencyFirst: true }
            : fm === "percent"
              ? { kind: "percent", decimals, separator: 0 }
              : fm === "date"
                ? { kind: "date", pattern: String(v.datePattern) }
                : fm.startsWith("special")
                  ? { kind: "special", which: Number(fm.slice(7)) as 0 }
                  : null;
      const c = String(v.calc);
      calcOut =
        c === "none"
          ? null
          : c === "formula"
            ? { kind: "formula", expr: String(v.formula).trim() }
            : { kind: "simple", op: c as CalcOp, fields: String(v.fields).split(",").map((x) => x.trim()).filter(Boolean) };
      const min = String(v.min).trim();
      const max = String(v.max).trim();
      validate = min || max ? { ...(min ? { min: Number(min) } : {}), ...(max ? { max: Number(max) } : {}) } : null;
    }
    await this.host.edit({
      op: "field-update",
      page: f.page,
      id: f.id,
      field: {
        name: String(v.name),
        options: v.options !== undefined ? String(v.options).split("\n").map((s) => s.trim()).filter(Boolean) : undefined,
        multiline: v.multiline !== undefined ? !!v.multiline : undefined,
        required: v.required !== undefined ? !!v.required : undefined,
        fontSize: v.fontSize !== undefined ? Number(v.fontSize) : undefined,
        ...(text ? { format, calc: calcOut, validate } : {}),
        ...(button
          ? {
              caption: String(v.caption),
              action:
                v.action === "url"
                  ? { kind: "url" as const, url: String(v.url) }
                  : v.action === "page"
                    ? { kind: "page" as const, page: Math.max(0, Number(v.page) - 1) }
                    : { kind: v.action as "print" | "reset" | "none" },
            }
          : {}),
      },
    });
  }
}

/** "12/07/2026" (in the field's format) → "2026-12-07" for a date input. */
function toIsoDate(v: string): string {
  const m = /(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})/.exec(v);
  if (!m) return "";
  const [a, b, c] = [m[1], m[2], m[3]];
  const [y, mo, d] = a.length === 4 ? [a, b, c] : [c.length === 2 ? "20" + c : c, a, b];
  return `${y.padStart(4, "0")}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

function fromIsoDate(iso: string, format: string): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return format
    .replace(/yyyy/i, y)
    .replace(/yy/i, y.slice(2))
    .replace(/mm/, m)
    .replace(/m/, String(Number(m)))
    .replace(/dd/i, d)
    .replace(/d/i, String(Number(d)));
}

/** decodeURIComponent that leaves a malformed name (a stray %) as it is. */
function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
