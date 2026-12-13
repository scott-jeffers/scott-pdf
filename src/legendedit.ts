// Edit legend: its title, which rows it lists and in what order, what each is called,
// count and total columns, units and text size. The preview is drawn from the same
// layout the PDF is drawn from, so what you see is what you get.

import { openForm, showField, type Field } from "./dialog";
import { EXTRA_AREAS, UNITS, unitsOf } from "./measurelabels";
import { areaUnitName, type LabelFormat } from "./engine/measurefmt";
import { layoutLegend, legendSvg, orderRows, totalText, type LegendColumns, type LegendOptions, type LegendRow } from "./engine/legendlayout";

const COLUMN_CHOICES: [LegendColumns, string][] = [
  ["both", "Count and total"],
  ["count", "Count only"],
  ["total", "Total only"],
  ["none", "None"],
];

const SVGNS = "http://www.w3.org/2000/svg";
const SIZES = [6, 7, 8, 9, 10, 12, 14, 18, 24];
const round1 = (v: number) => Math.round(v * 10) / 10;

/** A small picture of a row's sample, as the legend draws it. */
function sample(row: LegendRow): SVGSVGElement {
  const svg = document.createElementNS(SVGNS, "svg");
  const l = layoutLegend("", [{ ...row, label: "" }], { columns: "count", headings: false, size: 8, rows: {}, order: [] });
  // The sample sits at the start of the first row: its middle is 30 down at size 8.
  svg.setAttribute("viewBox", "6 23 20 14");
  svg.setAttribute("width", "24");
  svg.setAttribute("height", "17");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = legendSvg({ ...l, prims: l.prims.slice(3, 4) });
  return svg;
}

const btn = (text: string, title: string) => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "icon-btn legend-move";
  b.textContent = text;
  b.title = title;
  b.setAttribute("aria-label", title);
  return b;
};

/**
 * The Edit legend dialog. `rows` are the kinds of markup on the page now.
 * Returns the new title and options, or null if cancelled.
 */
export async function legendDialog(title: string, opts: LegendOptions, rows: LegendRow[]): Promise<{ title: string; options: LegendOptions } | null> {
  const ordered = orderRows(rows, opts);
  const state = ordered.map((r) => ({ row: r as LegendRow, name: opts.rows[r.key]?.label ?? "", hidden: r.hidden, columns: (opts.rows[r.key]?.columns ?? "") as LegendColumns | "" }));
  const hasTotals = rows.some((r) => totalText(r, { ...opts, format: undefined }));
  const areaRow = rows.find((r) => /^sq /.test(r.unit) && r.kind !== "count");
  const base = areaRow ? areaRow.unit.slice(3) : rows.find((r) => r.kind && r.unit && r.unit !== "items")?.unit ?? "ft";

  // ---- Rows: show, rename, reorder ----
  const list = document.createElement("div");
  list.className = "legend-rows";
  list.setAttribute("role", "list");
  const rowsField = document.createElement("div");
  rowsField.className = "field";
  const rowsLabel = document.createElement("label");
  rowsLabel.textContent = "Rows";
  const rowsHint = document.createElement("small");
  rowsHint.className = "hint-text";
  rowsHint.textContent = "Untick a row to leave it out. Type over a name to rename it (empty goes back to the markup's own name). The legend keeps counting as markups change.";
  rowsField.append(rowsLabel, list, rowsHint);
  /** Each row's count and total, as the legend will write them. */
  const qtys = new Map<string, HTMLElement>();
  let current: LegendOptions = opts;
  const showQty = () => {
    for (const s of state) {
      const el = qtys.get(s.row.key);
      const total = totalText(s.row, current);
      if (el) el.textContent = `${s.row.n}${total ? ` · ${total}` : ""}`;
    }
  };
  const changed = () => list.dispatchEvent(new Event("input", { bubbles: true }));
  const drawList = (focusKey?: string, focusDir?: "up" | "down") => {
    list.replaceChildren();
    if (!state.length) {
      const p = document.createElement("p");
      p.className = "hint-text";
      p.textContent = "There are no markups on this page yet. Rows appear here as you add them.";
      list.append(p);
    }
    state.forEach((s, i) => {
      const el = document.createElement("div");
      el.className = "legend-row" + (s.hidden ? " off" : "");
      el.setAttribute("role", "listitem");
      el.dataset.key = s.row.key;
      const show = document.createElement("input");
      show.type = "checkbox";
      show.checked = !s.hidden;
      show.title = "Show this row";
      show.setAttribute("aria-label", `Show ${s.name || s.row.label}`);
      show.addEventListener("change", () => {
        s.hidden = !show.checked;
        el.classList.toggle("off", s.hidden);
        changed();
      });
      const name = document.createElement("input");
      name.type = "text";
      name.value = s.name || s.row.label;
      name.placeholder = s.row.label;
      name.spellcheck = false;
      name.autocomplete = "off";
      name.setAttribute("aria-label", `Name for ${s.row.label}`);
      name.addEventListener("input", () => {
        // Its own name (or nothing) means it isn't renamed.
        s.name = name.value.trim() === s.row.label ? "" : name.value;
        changed();
      });
      const qty = document.createElement("span");
      qty.className = "legend-qty";
      qtys.set(s.row.key, qty);
      const up = btn("↑", "Move up");
      const down = btn("↓", "Move down");
      up.disabled = i === 0;
      down.disabled = i === state.length - 1;
      const move = (d: number, dir: "up" | "down") => {
        const [it] = state.splice(i, 1);
        state.splice(i + d, 0, it);
        drawList(it.row.key, dir);
        changed();
      };
      up.addEventListener("click", () => move(-1, "up"));
      down.addEventListener("click", () => move(1, "down"));
      const cols = document.createElement("select");
      cols.className = "legend-cols";
      cols.title = "What this row shows";
      cols.setAttribute("aria-label", `Columns for ${s.name || s.row.label}`);
      for (const [v, t] of [["", "Same as legend"], ...COLUMN_CHOICES]) {
        const o = document.createElement("option");
        o.value = v;
        o.textContent = t;
        cols.append(o);
      }
      cols.value = s.columns;
      cols.addEventListener("change", () => {
        s.columns = cols.value as LegendColumns | "";
        changed();
      });
      el.append(show, sample(s.row), name, qty, cols, up, down);
      showQty();
      list.append(el);
      if (focusKey === s.row.key) {
        const target = focusDir === "up" ? (up.disabled ? down : up) : down.disabled ? up : down;
        requestAnimationFrame(() => target.focus());
      }
    });
  };
  drawList();

  // ---- Preview ----
  const preview = document.createElement("div");
  preview.className = "field legend-preview-field";
  const pl = document.createElement("label");
  pl.textContent = "Preview";
  const box = document.createElement("div");
  box.className = "legend-preview";
  const svg = document.createElementNS(SVGNS, "svg");
  box.append(svg);
  preview.append(pl, box);

  const f = opts.format ?? {};
  const unitChoice = f.unit ? UNITS.find(([, , v]) => v.unit === f.unit && v.lengths === (f.lengths ?? "ft-in"))?.[0] ?? "" : "";
  const sizes = SIZES.includes(round1(opts.size)) ? SIZES : [...SIZES, round1(opts.size)].sort((a, b) => a - b);
  const fields: Field[] = [
    { kind: "text", key: "title", label: "Title", value: title, placeholder: "Legend" },
    { kind: "custom", el: rowsField },
    {
      kind: "row",
      fields: [
        { kind: "select", key: "columns", label: "Columns", value: opts.columns, options: COLUMN_CHOICES, hint: hasTotals ? "For every row, unless a row picks its own above." : "Totals appear for measurements. A row can pick its own above." },
        { kind: "select", key: "size", label: "Text size", value: String(round1(opts.size)), options: sizes.map((s) => [String(s), `${s} pt`]) },
      ],
    },
    { kind: "checkbox", key: "headings", label: "Column headings (Count, Total)", value: opts.headings },
    ...(hasTotals
      ? ([
          {
            kind: "row",
            fields: [
              { kind: "select", key: "units", label: "Total units", value: unitChoice, options: [["", "As each label"], ...UNITS.map(([id, name]) => [id, name.replace(/ \(.*\)$/, "")] as [string, string])] },
              { kind: "select", key: "decimals", label: "Decimal places", value: f.decimals === undefined ? "" : String(f.decimals), options: [["", "As each label"], ["0", "None"], ["1", "1 place"], ["2", "2 places"], ["3", "3 places"]] },
              ...(areaRow
                ? [
                    {
                      kind: "select",
                      key: "areaUnit",
                      label: "Area units",
                      value: f.areaUnit ?? "",
                      options: [["", "As each label"], ...(["sq", "abbr", "sup"] as const).map((s) => [s, areaUnitName(base, s)] as [string, string]), ...EXTRA_AREAS],
                    } as Field,
                  ]
                : []),
            ],
          },
        ] as Field[])
      : []),
    { kind: "custom", el: preview },
  ];

  const build = (v: Record<string, unknown>): { title: string; options: LegendOptions } => {
    const fmt: Partial<LabelFormat> = {};
    if (v.units) Object.assign(fmt, unitsOf(String(v.units)));
    if (v.decimals !== undefined && v.decimals !== "") fmt.decimals = Number(v.decimals);
    if (v.areaUnit) fmt.areaUnit = v.areaUnit as LabelFormat["areaUnit"];
    // Rows no longer on the page keep their settings, in case their markups come back.
    const here = new Set(state.map((s) => s.row.key));
    const keep = Object.fromEntries(Object.entries(opts.rows).filter(([k]) => !here.has(k)));
    const mine = Object.fromEntries(
      state
        .filter((s) => s.name.trim() || s.hidden || s.columns)
        .map((s) => [s.row.key, { ...(s.name.trim() ? { label: s.name.trim() } : {}), ...(s.hidden ? { hidden: true } : {}), ...(s.columns ? { columns: s.columns } : {}) }]),
    );
    const options: LegendOptions = {
      columns: String(v.columns) as LegendColumns,
      headings: !!v.headings,
      size: Number(v.size) === round1(opts.size) ? opts.size : Number(v.size),
      ...(Object.keys(fmt).length ? { format: fmt } : {}),
      rows: { ...keep, ...mine },
      order: [...state.map((s) => s.row.key), ...opts.order.filter((k) => !here.has(k))],
    };
    return { title: String(v.title ?? "").trim() || "Legend", options };
  };

  const v = await openForm({
    title: "Edit legend",
    fields,
    submitLabel: "Save",
    onChange: (vals, form) => {
      const b = build(vals);
      current = b.options;
      showQty();
      // Square-unit names follow the units chosen (sq ft, m²…).
      const areaSel = form.querySelector<HTMLSelectElement>('[data-key="areaUnit"]');
      if (areaSel) {
        const u = b.options.format?.unit || base;
        for (const o of areaSel.options) if (o.value === "sq" || o.value === "abbr" || o.value === "sup") o.textContent = areaUnitName(u, o.value);
        // The same name twice (m² and m²): offer it once.
        const names = [...areaSel.options].map((o) => o.textContent);
        [...areaSel.options].forEach((o, i) => (o.hidden = names.indexOf(o.textContent) !== i));
      }
      const l = layoutLegend(b.title, rows, b.options);
      svg.setAttribute("viewBox", `0 0 ${l.width} ${l.height}`);
      // Shown at 1.5× page size (as at 150% zoom), shrunk to fit the dialog.
      svg.style.width = `${Math.round(l.width * 1.5)}px`;
      svg.style.aspectRatio = `${l.width} / ${l.height}`;
      svg.innerHTML = legendSvg(l);
      showField(form, "headings", orderRows(rows, b.options).some((r) => !r.hidden && r.columns !== "none"));
    },
  });
  if (!v) return null;
  return build(v);
}

/** The placement preview for a new legend: the legend itself, faded, its top-left at the pointer. */
export function legendGhost(rows: LegendRow[], x: number, y: number): string {
  const l = layoutLegend("Legend", rows, { columns: "both", headings: true, size: 8, rows: {}, order: [] });
  return `<g opacity="0.75">${legendSvg(l, x, y)}</g>`;
}
