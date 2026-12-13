// A small form-dialog builder used by every tool, so each tool only
// describes its fields and what to do with the answers.

export type Field =
  | { kind: "text" | "password"; key: string; label: string; value?: string; placeholder?: string; hint?: string; required?: boolean }
  | { kind: "textarea"; key: string; label: string; value?: string; placeholder?: string; hint?: string; rows?: number }
  | { kind: "number"; key: string; label: string; value: number; min?: number; max?: number; step?: number; hint?: string; unit?: string }
  | { kind: "select"; key: string; label: string; value: string; options: [string, string][]; hint?: string }
  | { kind: "checkbox"; key: string; label: string; value: boolean; hint?: string }
  | { kind: "color"; key: string; label: string; value: string }
  | { kind: "range"; key: string; label: string; value: number; min: number; max: number; step: number; format?: (v: number) => string }
  | { kind: "file"; key: string; label: string; accept: string; multiple?: boolean; hint?: string }
  | { kind: "note"; text: string; tone?: "info" | "warn" }
  | { kind: "row"; fields: Field[] }
  /** Anything else: an element the caller builds and reads itself (it fires input events to refresh onChange). */
  | { kind: "custom"; el: HTMLElement };

export type FormValues = Record<string, string | number | boolean | File[]>;

export interface FormOptions {
  title: string;
  description?: string;
  fields: Field[];
  submitLabel: string;
  /** Return an error message to keep the dialog open, or null to accept. */
  validate?: (values: FormValues) => string | null;
  /** Called on every change, e.g. to show or hide fields. */
  onChange?: (values: FormValues, form: HTMLFormElement) => void;
}

let uid = 0;

export function openForm(opts: FormOptions): Promise<FormValues | null> {
  const dialog = document.createElement("dialog");
  dialog.className = "tool-dialog";
  const form = document.createElement("form");
  form.method = "dialog";
  form.noValidate = true;
  const h = document.createElement("h2");
  h.textContent = opts.title;
  form.append(h);
  if (opts.description) {
    const p = document.createElement("p");
    p.className = "dialog-desc";
    p.textContent = opts.description;
    form.append(p);
  }
  const body = document.createElement("div");
  body.className = "form-fields";
  for (const f of opts.fields) body.append(renderField(f));
  form.append(body);

  const error = document.createElement("p");
  error.className = "form-error";
  error.setAttribute("role", "alert");
  error.hidden = true;
  form.append(error);

  const actions = document.createElement("div");
  actions.className = "dialog-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "btn";
  cancel.textContent = "Cancel";
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "btn primary";
  submit.textContent = opts.submitLabel;
  actions.append(cancel, submit);
  form.append(actions);
  dialog.append(form);
  document.body.append(dialog);

  const read = (): FormValues => {
    const values: FormValues = {};
    for (const el of form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("[data-key]")) {
      const key = el.dataset.key!;
      if (el instanceof HTMLInputElement && el.type === "checkbox") values[key] = el.checked;
      else if (el instanceof HTMLInputElement && el.type === "file") values[key] = Array.from(el.files ?? []);
      else if (el instanceof HTMLInputElement && (el.type === "number" || el.type === "range")) values[key] = Number(el.value);
      else values[key] = el.value;
    }
    return values;
  };

  const changed = () => opts.onChange?.(read(), form);
  form.addEventListener("input", changed);
  form.addEventListener("change", changed);
  changed();

  dialog.showModal();
  (form.querySelector<HTMLElement>("textarea, input:not([type=checkbox]):not([type=hidden]), select") ?? submit).focus();

  return new Promise((resolve) => {
    const finish = (v: FormValues | null) => {
      dialog.close();
      dialog.remove();
      resolve(v);
    };
    cancel.addEventListener("click", () => finish(null));
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      finish(null);
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const values = read();
      for (const el of form.querySelectorAll<HTMLInputElement>("[data-required]")) {
        if (!el.value.trim() && !el.closest("[hidden]")) {
          showError(`${el.dataset.label} is required.`);
          el.focus();
          return;
        }
      }
      const problem = opts.validate?.(values) ?? null;
      if (problem) {
        showError(problem);
        return;
      }
      finish(values);
    });
  });

  function showError(msg: string) {
    error.textContent = msg;
    error.hidden = false;
  }
}

function renderField(f: Field): HTMLElement {
  if (f.kind === "note") {
    const p = document.createElement("p");
    p.className = `form-note ${f.tone ?? "info"}`;
    p.textContent = f.text;
    return p;
  }
  if (f.kind === "custom") return f.el;
  if (f.kind === "row") {
    const row = document.createElement("div");
    row.className = "form-row";
    for (const sub of f.fields) row.append(renderField(sub));
    return row;
  }
  const id = `f${++uid}`;
  const wrap = document.createElement("div");
  wrap.className = `field field-${f.kind}`;
  wrap.dataset.field = f.key;
  const label = document.createElement("label");
  label.htmlFor = id;
  label.textContent = f.label;

  let input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  switch (f.kind) {
    case "textarea": {
      const t = document.createElement("textarea");
      t.value = f.value ?? "";
      t.rows = f.rows ?? 4;
      if (f.placeholder) t.placeholder = f.placeholder;
      input = t;
      break;
    }
    case "select": {
      const sel = document.createElement("select");
      for (const [value, text] of f.options) {
        const o = document.createElement("option");
        o.value = value;
        o.textContent = text;
        sel.append(o);
      }
      sel.value = f.value;
      input = sel;
      break;
    }
    case "checkbox": {
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = f.value;
      input = cb;
      break;
    }
    case "number": {
      const n = document.createElement("input");
      n.type = "number";
      n.value = String(f.value);
      if (f.min !== undefined) n.min = String(f.min);
      if (f.max !== undefined) n.max = String(f.max);
      n.step = String(f.step ?? 1);
      input = n;
      break;
    }
    case "range": {
      const r = document.createElement("input");
      r.type = "range";
      r.min = String(f.min);
      r.max = String(f.max);
      r.step = String(f.step);
      r.value = String(f.value);
      const out = document.createElement("output");
      const fmt = f.format ?? ((v: number) => String(v));
      out.textContent = fmt(f.value);
      r.addEventListener("input", () => (out.textContent = fmt(Number(r.value))));
      input = r;
      wrap.append(label, r, out);
      r.id = id;
      r.dataset.key = f.key;
      return wrap;
    }
    case "color": {
      const c = document.createElement("input");
      c.type = "color";
      c.value = f.value;
      input = c;
      break;
    }
    case "file": {
      const fi = document.createElement("input");
      fi.type = "file";
      fi.accept = f.accept;
      fi.multiple = !!f.multiple;
      input = fi;
      break;
    }
    default: {
      const t = document.createElement("input");
      t.type = f.kind;
      t.value = f.value ?? "";
      if (f.placeholder) t.placeholder = f.placeholder;
      t.autocomplete = "off";
      t.spellcheck = false;
      if (f.required) {
        t.dataset.required = "";
        t.dataset.label = f.label;
      }
      input = t;
    }
  }
  input.id = id;
  input.dataset.key = f.key;
  if (f.kind === "checkbox") {
    label.prepend(input);
    wrap.append(label);
  } else {
    wrap.append(label, input);
    if (f.kind === "number" && f.unit) {
      const u = document.createElement("span");
      u.className = "unit";
      u.textContent = f.unit;
      wrap.append(u);
    }
  }
  if ("hint" in f && f.hint) {
    const hint = document.createElement("small");
    hint.className = "hint-text";
    hint.textContent = f.hint;
    wrap.append(hint);
  }
  return wrap;
}

/** Show or hide a field by key (used from onChange). */
export function showField(form: HTMLFormElement, key: string, show: boolean): void {
  const el = form.querySelector<HTMLElement>(`[data-field="${key}"]`);
  if (el) el.hidden = !show;
}

/** A simple yes/no confirmation. */
export async function confirmDialog(title: string, text: string, ok: string): Promise<boolean> {
  return (await openForm({ title, description: text, fields: [], submitLabel: ok })) !== null;
}
