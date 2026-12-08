// Fillable form fields: live inputs placed over each field on the page.

import type { Engine } from "./engine/client";
import type { EditOp, LinkData, WidgetData } from "./engine/protocol";
import { openForm } from "./dialog";
import type { Viewer } from "./viewer";

export interface FormHost {
  edit(op: EditOp): Promise<unknown>;
  sign(field: WidgetData): void;
  goTo(page: number): void;
  deleteLink(page: number, index: number, label: string): void;
}

export type LayerTarget = { kind: "field"; field: WidgetData } | { kind: "link"; link: LinkData; page: number; index: number };

export class FormLayer {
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
  ) {}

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
    // Keep the keyboard focus on the same field across a rebuild.
    const focused = el.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.id : undefined;
    el.replaceChildren(...links.map((l, i) => this.link(l, page, i)), ...list.map((f) => this.input(f)));
    if (focused) el.querySelector<HTMLElement>(`[data-id="${focused}"]`)?.focus();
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
        t.value = f.value;
        if (f.maxLen > 0) t.maxLength = f.maxLen;
        t.addEventListener("change", () => commit(t.value));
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
      default: {
        el = document.createElement("div");
      }
    }
    el.className = `ff ff-${f.kind}`;
    el.dataset.id = String(f.id);
    el.title = f.label || f.name;
    el.setAttribute("aria-label", f.label || f.name);
    if (f.readOnly && "disabled" in el) (el as HTMLInputElement).disabled = true;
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
    } else {
      // Other schemes (file:, javascript:, launch actions) are not followed.
      a.title = `Link not opened for safety: ${l.uri}`;
      a.addEventListener("click", (e) => e.preventDefault());
    }
    return a;
  }

  /** Field properties (right-click a field). */
  async properties(f: WidgetData): Promise<void> {
    const v = await openForm({
      title: "Form field properties",
      fields: [
        { kind: "text", key: "name", label: "Name", value: f.name, required: true, hint: "Fields with the same name share a value." },
        ...(f.kind === "combo" || f.kind === "list"
          ? [{ kind: "textarea" as const, key: "options", label: "Choices (one per line)", value: f.options.join("\n"), rows: 5 }]
          : []),
        ...(f.kind === "text" ? [{ kind: "checkbox" as const, key: "multiline", label: "Multiple lines", value: f.multiline }] : []),
        ...(f.kind === "text" || f.kind === "combo" || f.kind === "list"
          ? [{ kind: "number" as const, key: "fontSize", label: "Font size (0 = fit)", value: f.fontSize, min: 0, max: 72 }]
          : []),
        { kind: "checkbox", key: "delete", label: "Delete this field", value: false },
      ],
      submitLabel: "Save",
    });
    if (!v) return;
    if (v.delete) {
      await this.host.edit({ op: "field-delete", page: f.page, id: f.id });
      return;
    }
    await this.host.edit({
      op: "field-update",
      page: f.page,
      id: f.id,
      field: {
        name: String(v.name),
        options: v.options !== undefined ? String(v.options).split("\n").map((s) => s.trim()).filter(Boolean) : undefined,
        multiline: v.multiline !== undefined ? !!v.multiline : undefined,
        fontSize: v.fontSize !== undefined ? Number(v.fontSize) : undefined,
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
