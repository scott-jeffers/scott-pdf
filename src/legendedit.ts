// Edit legend: an outline of the legend's rows on the left, the legend itself on the right.
// Rows come from the markups on the page (one per type or kind of markup). They can be
// renamed, given a note, hidden, made bold, and put in groups (groups inside groups too);
// a group adds itself up in a subtotal row. There's a subtitle, a grand total and a
// footnote, and the rarer settings (columns, text size, units) are folded under Look.
// The preview is drawn from the same layout the PDF is drawn from, so what you see is
// what you get.

import { openForm } from "./dialog";
import { EXTRA_AREAS, UNITS, unitsOf } from "./measurelabels";
import { areaUnitName, type LabelFormat } from "./engine/measurefmt";
import {
  layoutLegend,
  legendSvg,
  legendTree,
  rowsIn,
  sumRows,
  totalText,
  FOOT_RED,
  type LegendColumns,
  type LegendGroup,
  type LegendNode,
  type LegendOptions,
  type LegendRow,
  type LegendRowOpts,
} from "./engine/legendlayout";

const COLUMN_CHOICES: [LegendColumns, string][] = [
  ["both", "Count and total"],
  ["count", "Count only"],
  ["total", "Total only"],
  ["none", "None"],
];

const SVGNS = "http://www.w3.org/2000/svg";
const SIZES = [6, 7, 8, 9, 10, 12, 14, 18, 24];
const round1 = (v: number) => Math.round(v * 10) / 10;
const TITLE_INK = [0.1, 0.1, 0.1];

/** Things the subtitle's Insert buttons can write. */
export interface LegendContext {
  sheet?: string;
  scale?: string;
  file?: string;
}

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

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

const button = (text: string, title: string, cls = "btn small") => {
  const b = el("button", cls, text);
  b.type = "button";
  b.title = title;
  if (text.length <= 2) b.setAttribute("aria-label", title);
  return b;
};

const check = (label: string, on: boolean, change: (v: boolean) => void) => {
  const l = el("label", "lg-check");
  const c = el("input");
  c.type = "checkbox";
  c.checked = on;
  c.addEventListener("change", () => change(c.checked));
  l.append(c, document.createTextNode(label));
  return l;
};

const textInput = (value: string, placeholder: string, label: string, input: (v: string) => void) => {
  const t = el("input");
  t.type = "text";
  t.value = value;
  t.placeholder = placeholder;
  t.spellcheck = false;
  t.autocomplete = "off";
  t.setAttribute("aria-label", label);
  t.addEventListener("input", () => input(t.value));
  return t;
};

const toHex = (c: number[] | undefined, fallback: number[]) =>
  "#" + (c?.length === 3 ? c : fallback).map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
const fromHex = (h: string) => [1, 3, 5].map((i) => Math.round((parseInt(h.slice(i, i + 2), 16) / 255) * 1000) / 1000);

const colorInput = (value: number[] | undefined, fallback: number[], label: string, input: (c: number[]) => void) => {
  const c = el("input", "lg-color");
  c.type = "color";
  c.value = toHex(value, fallback);
  c.title = label;
  c.setAttribute("aria-label", label);
  c.addEventListener("input", () => input(fromHex(c.value)));
  return c;
};

let groupSeq = 0;
const newGroupId = () => `group:${Date.now().toString(36)}${(groupSeq++).toString(36)}`;

/**
 * The Edit legend dialog. `rows` are the kinds of markup on the page now.
 * Returns the new title and options, or null if cancelled.
 */
export async function legendDialog(title: string, opts: LegendOptions, rows: LegendRow[], ctx: LegendContext = {}): Promise<{ title: string; options: LegendOptions } | null> {
  // ---- What's being edited ----
  const st = {
    title,
    subtitle: opts.subtitle ?? "",
    titleColor: opts.titleColor,
    titleBold: !!opts.titleBold,
    footnote: opts.footnote ?? "",
    footColor: opts.footColor,
    grand: opts.grand,
    columns: opts.columns,
    headings: opts.headings,
    size: opts.size,
    dividers: opts.dividers !== false,
    format: { ...(opts.format ?? {}) } as Partial<LabelFormat>,
    rows: Object.fromEntries(Object.entries(opts.rows).map(([k, v]) => [k, { ...v }])) as Record<string, LegendRowOpts>,
    groups: (opts.groups ?? []).map((g) => ({ ...g })) as LegendGroup[],
    order: [...opts.order],
  };
  let selected: string | null = null;
  const collapsed = new Set<string>();
  const here = new Set(rows.map((r) => r.key));
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const hasTotals = rows.some((r) => totalText(r, { ...opts, format: undefined }));
  const areaRow = rows.find((r) => /^sq /.test(r.unit) && r.kind !== "count");
  const base = areaRow ? areaRow.unit.slice(3) : rows.find((r) => r.kind && r.unit && r.unit !== "items")?.unit ?? "ft";

  const options = (): LegendOptions => {
    // Drop empty per-row settings, so an untouched row stores nothing.
    const rowOpts: Record<string, LegendRowOpts> = {};
    for (const [k, v] of Object.entries(st.rows)) {
      const o: LegendRowOpts = {};
      if (v.label?.trim()) o.label = v.label.trim();
      if (v.hidden) o.hidden = true;
      if (v.columns) o.columns = v.columns;
      if (v.note?.trim()) o.note = v.note.trim();
      if (v.bold) o.bold = true;
      if (v.group && st.groups.some((g) => g.id === v.group)) o.group = v.group;
      if (Object.keys(o).length) rowOpts[k] = o;
    }
    return {
      columns: st.columns,
      headings: st.headings,
      size: st.size,
      ...(Object.keys(st.format).length ? { format: { ...st.format } } : {}),
      rows: rowOpts,
      order: st.order,
      ...(st.subtitle.trim() ? { subtitle: st.subtitle.trim() } : {}),
      ...(st.titleColor ? { titleColor: st.titleColor } : {}),
      ...(st.titleBold ? { titleBold: true } : {}),
      ...(st.groups.length ? { groups: st.groups.map((g) => ({ ...g, name: g.name.trim() || "Group" })) } : {}),
      ...(st.grand !== undefined ? { grand: st.grand } : {}),
      ...(st.footnote.trim() ? { footnote: st.footnote.trim() } : {}),
      ...(st.footColor ? { footColor: st.footColor } : {}),
      ...(st.dividers ? {} : { dividers: false }),
    };
  };
  const tree = () => legendTree(rows, options());
  const rowOf = (key: string) => (st.rows[key] ??= {});
  const groupOf = (id: string) => st.groups.find((g) => g.id === id);

  // ---- Moving things about ----
  /** Every row and group's parent and place among its siblings, from the tree. */
  const kidsMap = () => {
    const m = new Map<string | undefined, string[]>();
    const walk = (nodes: LegendNode[], parent?: string) => {
      m.set(parent, nodes.map((n) => (n.kind === "row" ? n.row.key : n.group.id)));
      for (const n of nodes) if (n.kind === "group") walk(n.children, n.group.id);
    };
    walk(tree());
    return m;
  };
  const parentIn = (m: Map<string | undefined, string[]>, id: string) => [...m.entries()].find(([, ids]) => ids.includes(id))?.[0];
  /** Is `id` the group `inside` or holds it? */
  const holds = (id: string, inside: string | undefined): boolean => {
    for (let q = inside; q; q = groupOf(q)?.parent) if (q === id) return true;
    return false;
  };
  /** Put a row or group into a group (undefined: the top level) at a place among its rows. */
  const moveTo = (id: string, parent: string | undefined, index: number) => {
    if (holds(id, parent)) return;
    const m = kidsMap();
    const from = parentIn(m, id);
    const old = m.get(from)!;
    const at = old.indexOf(id);
    old.splice(at, 1);
    if (from === parent && at < index) index--;
    const list = m.get(parent) ?? [];
    list.splice(Math.max(0, Math.min(index, list.length)), 0, id);
    m.set(parent, list);
    if (byKey.has(id)) rowOf(id).group = parent;
    else {
      const g = groupOf(id);
      if (g) g.parent = parent;
    }
    // The order is the outline read top to bottom.
    const order: string[] = [];
    const flat = (p?: string) => {
      for (const k of m.get(p) ?? []) {
        order.push(k);
        if (!byKey.has(k)) flat(k);
      }
    };
    flat(undefined);
    // Rows not on the page now keep their place at the end, in case their markups come back.
    st.order = [...order, ...st.order.filter((k) => !here.has(k) && !groupOf(k))];
  };
  const step = (id: string, d: -1 | 1) => {
    const m = kidsMap();
    const p = parentIn(m, id);
    const sibs = m.get(p)!;
    const i = sibs.indexOf(id);
    if (i + d < 0 || i + d >= sibs.length) return;
    moveTo(id, p, d < 0 ? i - 1 : i + 2);
  };
  /** Into the group just above it, at its end. */
  const indent = (id: string): boolean => {
    const m = kidsMap();
    const sibs = m.get(parentIn(m, id))!;
    const prev = sibs[sibs.indexOf(id) - 1];
    if (!prev || byKey.has(prev) || !groupOf(prev)) return false;
    collapsed.delete(prev);
    moveTo(id, prev, (m.get(prev) ?? []).length);
    return true;
  };
  /** Out of its group, just after it. */
  const outdent = (id: string): boolean => {
    const m = kidsMap();
    const p = parentIn(m, id);
    if (!p) return false;
    const gp = parentIn(m, p);
    moveTo(id, gp, m.get(gp)!.indexOf(p) + 1);
    return true;
  };
  const addGroup = () => {
    const n = st.groups.length + 1;
    const m = kidsMap();
    // With a row or group picked, the new group takes its place and it goes inside.
    const at = selected && (byKey.has(selected) || groupOf(selected)) ? selected : null;
    const parent = at ? parentIn(m, at) : undefined;
    const g: LegendGroup = { id: newGroupId(), name: `Group ${n}`, subtotal: true, bold: !parent, ...(parent ? { parent } : {}) };
    st.groups.push(g);
    if (at) {
      moveTo(g.id, parent, m.get(parent)!.indexOf(at));
      moveTo(at, g.id, 0);
    } else moveTo(g.id, undefined, (m.get(undefined) ?? []).length);
    selected = g.id;
    redraw(true, "name");
  };
  const ungroup = (id: string) => {
    const m = kidsMap();
    const p = parentIn(m, id);
    let i = m.get(p)!.indexOf(id);
    for (const k of [...(m.get(id) ?? [])]) moveTo(k, p, ++i);
    st.groups = st.groups.filter((g) => g.id !== id);
    st.order = st.order.filter((k) => k !== id);
    selected = null;
    redraw(true);
  };

  // ---- Layout of the dialog ----
  const root = el("div", "lg-editor");
  const side = el("div", "lg-side");
  const view = el("div", "lg-view");
  root.append(side, view);

  // Start from: a few looks, which keep names, groups and notes.
  const presets = el("div", "lg-presets");
  const PRESETS: [string, string, () => void, () => boolean][] = [
    ["Simple key", "Swatch and name only", () => Object.assign(st, { columns: "none", headings: false, grand: undefined }), () => st.columns === "none"],
    ["Quantities", "Count and total for each row, with headings", () => Object.assign(st, { columns: "both", headings: true }), () => st.columns === "both"],
    [
      "Takeoff summary",
      "Totals only, bold title, a grand total and lines between groups",
      () => {
        Object.assign(st, { columns: "total", headings: false, titleBold: true, dividers: true, grand: st.grand ?? "Grand total" });
        // The grand total and subtotals take over from the automatic kind totals.
        for (const r of rows) if (r.type === "Total") rowOf(r.key).hidden = true;
      },
      () => st.columns === "total" && st.grand !== undefined,
    ],
  ];
  const drawPresets = () => {
    presets.replaceChildren(el("span", "lg-presets-label", "Start from"));
    for (const [name, hint, apply, on] of PRESETS) {
      const b = button(name, hint, "lg-preset");
      b.setAttribute("aria-pressed", String(on()));
      b.addEventListener("click", () => {
        apply();
        redraw(true);
        drawLook();
      });
      presets.append(b);
    }
  };

  // Title and subtitle.
  const head = el("div", "lg-head");
  const titleRow = el("div", "lg-line");
  const titleIn = textInput(st.title, "Legend", "Title", (v) => {
    st.title = v;
    redraw(false);
  });
  titleIn.className = "lg-title-in";
  const boldTitle = button("B", "Bold title", "lg-toggle lg-bold");
  boldTitle.setAttribute("aria-pressed", String(st.titleBold));
  boldTitle.addEventListener("click", () => {
    st.titleBold = !st.titleBold;
    boldTitle.setAttribute("aria-pressed", String(st.titleBold));
    redraw(false);
  });
  titleRow.append(
    titleIn,
    colorInput(st.titleColor, TITLE_INK, "Title colour", (c) => {
      st.titleColor = c.join() === TITLE_INK.join() ? undefined : c;
      redraw(false);
    }),
    boldTitle,
  );
  const subIn = textInput(st.subtitle, "Subtitle (optional): client, date, scale…", "Subtitle", (v) => {
    st.subtitle = v;
    redraw(false);
  });
  subIn.className = "lg-sub-in";
  const inserts = el("div", "lg-inserts");
  inserts.append(el("span", "", "Insert"));
  const today = new Date();
  const ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  for (const [name, text] of [["Date", ymd], ["Sheet", ctx.sheet], ["Scale", ctx.scale], ["File name", ctx.file]] as [string, string | undefined][]) {
    if (!text) continue;
    const b = button(name, `Add “${text}” to the subtitle`, "lg-chip");
    b.addEventListener("click", () => {
      const s = subIn.selectionStart ?? subIn.value.length;
      const e = subIn.selectionEnd ?? s;
      const before = subIn.value.slice(0, s);
      const sep = before && !/[\s|(]$/.test(before) ? " | " : "";
      subIn.value = before + sep + text + subIn.value.slice(e);
      subIn.focus();
      subIn.setSelectionRange(s + sep.length + text.length, s + sep.length + text.length);
      st.subtitle = subIn.value;
      redraw(false);
    });
    inserts.append(b);
  }
  const titleLabel = el("label", "lg-label", "Title");
  titleLabel.htmlFor = titleIn.id = "lg-title";
  head.append(titleLabel, titleRow, subIn, inserts);

  // The outline.
  const rowsHead = el("div", "lg-label lg-rows-head");
  const addBtn = button("+ Group", "Add a group. With a row picked, the group starts with that row in it.", "lg-add");
  addBtn.addEventListener("click", addGroup);
  rowsHead.append(el("span", "", "Rows"), addBtn);
  const outline = el("div", "lg-outline");
  outline.setAttribute("role", "tree");
  outline.setAttribute("aria-label", "Legend rows");
  const hint = el("small", "hint-text lg-hint", "Drag rows to reorder, or onto a group to put them in it. Click a row to rename it or add a note. Alt+↑/↓ moves, Tab and Shift+Tab move into or out of the group above.");

  // Footnote.
  const foot = el("div", "lg-foot");
  const footLabel = el("label", "lg-label", "Footnote");
  const footIn = el("textarea");
  footIn.rows = 3;
  footIn.value = st.footnote;
  footIn.placeholder = "Optional: basis of the numbers, exclusions, what to check before issue…";
  footIn.id = footLabel.htmlFor = "lg-foot";
  footIn.addEventListener("input", () => {
    st.footnote = footIn.value;
    redraw(false);
  });
  const footHead = el("div", "lg-line");
  footHead.append(
    footLabel,
    colorInput(st.footColor, FOOT_RED, "Footnote colour", (c) => {
      st.footColor = c.join() === FOOT_RED.join() ? undefined : c;
      redraw(false);
    }),
  );
  foot.append(footHead, footIn);

  // Look: the rarer settings, folded away.
  const look = el("details", "lg-look");
  const lookSum = el("summary");
  const lookBody = el("div", "lg-look-body");
  look.append(lookSum, lookBody);
  const select = (label: string, value: string, choices: [string, string][], change: (v: string) => void, key = "") => {
    const l = el("label", "lg-field");
    const s = el("select");
    if (key) s.dataset.key = key;
    for (const [v, t] of choices) {
      const o = el("option", "", t);
      o.value = v;
      s.append(o);
    }
    s.value = value;
    s.addEventListener("change", () => change(s.value));
    l.append(el("span", "", label), s);
    return l;
  };
  const sizes = SIZES.includes(round1(opts.size)) ? SIZES : [...SIZES, round1(opts.size)].sort((a, b) => a - b);
  const unitChoice = () => (st.format.unit ? UNITS.find(([, , v]) => v.unit === st.format.unit && v.lengths === (st.format.lengths ?? "ft-in"))?.[0] ?? "" : "");
  const drawLook = () => {
    const cols = COLUMN_CHOICES.find(([v]) => v === st.columns)?.[1] ?? "";
    lookSum.textContent = `Look · ${cols.toLowerCase()} · ${round1(st.size)} pt${st.dividers ? " · lines between groups" : ""}`;
    lookBody.replaceChildren(
      select("Columns", st.columns, COLUMN_CHOICES, (v) => {
        st.columns = v as LegendColumns;
        redraw(true);
        drawLook();
      }, "columns"),
      select("Text size", String(round1(st.size)), sizes.map((s) => [String(s), `${s} pt`]), (v) => {
        st.size = Number(v) === round1(opts.size) ? opts.size : Number(v);
        redraw(false);
        drawLook();
      }, "size"),
      check("Column headings (Count, Total)", st.headings, (v) => {
        st.headings = v;
        redraw(false);
      }),
      check("Lines between groups", st.dividers, (v) => {
        st.dividers = v;
        redraw(false);
        drawLook();
      }),
    );
    if (!hasTotals) return;
    const fmtChange = () => {
      redraw(true);
    };
    lookBody.append(
      select("Total units", unitChoice(), [["", "As each label"], ...UNITS.map(([id, name]) => [id, name.replace(/ \(.*\)$/, "")] as [string, string])], (v) => {
        delete st.format.unit;
        delete st.format.lengths;
        if (v) Object.assign(st.format, unitsOf(v));
        fmtChange();
        drawLook();
      }),
      select("Decimal places", st.format.decimals === undefined ? "" : String(st.format.decimals), [["", "As each label"], ["0", "None"], ["1", "1 place"], ["2", "2 places"], ["3", "3 places"]], (v) => {
        if (v === "") delete st.format.decimals;
        else st.format.decimals = Number(v);
        fmtChange();
      }),
    );
    if (areaRow) {
      const u = st.format.unit || base;
      const names = new Set<string>();
      const choices: [string, string][] = [["", "As each label"]];
      // The same name twice (m² and m²): offer it once.
      for (const s of ["sq", "abbr", "sup"] as const) {
        const n = areaUnitName(u, s);
        if (!names.has(n)) choices.push([s, n]);
        names.add(n);
      }
      lookBody.append(
        select("Area units", st.format.areaUnit ?? "", [...choices, ...EXTRA_AREAS], (v) => {
          if (v) st.format.areaUnit = v as LabelFormat["areaUnit"];
          else delete st.format.areaUnit;
          fmtChange();
        }),
      );
    }
  };

  // The grand total sits under the outline, so it shows however long the list is.
  const grandBox = el("div", "lg-grand-box");
  side.append(presets, head, rowsHead, outline, grandBox, hint, foot, look);

  // ---- The outline's items ----
  let dragId: string | null = null;
  const valueText = (rs: LegendRow[]) => {
    const o = options();
    if (rs.length === 1 && rs[0].type === "Total") return totalText(rs[0], o) || String(rs[0].n);
    const s = sumRows(rs.map((r) => ({ ...r, name: r.label, hidden: false, note: "", bold: false, columns: o.columns })), o);
    return s.total || (rs.length === 1 ? String(rs[0].n) : "");
  };
  const itemEl = (id: string, cls: string, label: string) => {
    const e = el("div", `lg-item ${cls}`);
    e.dataset.id = id;
    e.tabIndex = -1;
    e.setAttribute("role", "treeitem");
    e.setAttribute("aria-label", label);
    e.setAttribute("aria-selected", String(id === selected));
    return e;
  };
  /** Dragging an item by its line (not its fields, so text in them can still be selected). */
  const dragBy = (line: HTMLElement, e: HTMLElement, id: string) => {
    line.draggable = true;
    line.addEventListener("dragstart", (ev) => {
      ev.stopPropagation();
      dragId = id;
      ev.dataTransfer?.setData("text/plain", id);
      if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "move";
      requestAnimationFrame(() => e.classList.add("dragging"));
    });
    line.addEventListener("dragend", () => {
      dragId = null;
      e.classList.remove("dragging");
      clearDrop();
    });
  };
  const select_ = (id: string, focus?: "name") => {
    selected = selected === id ? null : id;
    redraw(true, focus);
    // Closed again: keep the keyboard on it.
    if (!selected) outline.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  };
  const moveBtns = (id: string) => {
    const box = el("div", "lg-moves");
    const mk = (t: string, title: string, fn: () => unknown) => {
      const b = button(t, title, "icon-btn lg-move");
      b.addEventListener("click", () => {
        fn();
        redraw(true);
      });
      return b;
    };
    box.append(mk("↑", "Move up (Alt+↑)", () => step(id, -1)), mk("↓", "Move down (Alt+↓)", () => step(id, 1)), mk("→", "Into the group above (Tab)", () => indent(id)), mk("←", "Out of its group (Shift+Tab)", () => outdent(id)));
    return box;
  };
  const rowItem = (key: string): HTMLElement => {
    const r = byKey.get(key)!;
    const o = rowOf(key);
    const name = o.label?.trim() || r.label;
    const e = itemEl(key, "lg-row" + (o.hidden ? " off" : "") + (key === selected ? " sel" : ""), name);
    const line = el("div", "lg-row-line");
    const show = el("input");
    show.type = "checkbox";
    show.checked = !o.hidden;
    show.title = "Show this row";
    show.setAttribute("aria-label", `Show ${name}`);
    show.addEventListener("click", (ev) => ev.stopPropagation());
    show.addEventListener("change", () => {
      o.hidden = !show.checked;
      redraw(true);
    });
    const nameEl = el("span", "lg-name" + (o.bold ? " bold" : ""), name);
    const note = el("span", "lg-note", o.note ?? "");
    const qty = el("span", "lg-qty", valueText([r]));
    line.append(show, sample(r), nameEl, note, qty);
    dragBy(line, e, key);
    e.append(line);
    if (key === selected) {
      const d = el("div", "lg-detail");
      d.addEventListener("click", (ev) => ev.stopPropagation());
      const nameIn = textInput(o.label ?? r.label, r.label, `Name for ${r.label}`, (v) => {
        // Its own name (or nothing) means it isn't renamed.
        o.label = v.trim() === r.label ? "" : v;
        nameEl.textContent = v.trim() || r.label;
        redraw(false);
      });
      nameIn.dataset.focus = "name";
      const noteIn = textInput(o.note ?? "", "Note, e.g. see A-204", `Note for ${name}`, (v) => {
        o.note = v;
        note.textContent = v;
        redraw(false);
      });
      const cols = el("select", "lg-cols");
      cols.title = "What this row shows";
      cols.setAttribute("aria-label", `Columns for ${name}`);
      for (const [v, t] of [["", "Columns as legend"], ...COLUMN_CHOICES]) {
        const op = el("option", "", t);
        op.value = v;
        cols.append(op);
      }
      cols.value = o.columns ?? "";
      cols.addEventListener("change", () => {
        o.columns = (cols.value || undefined) as LegendColumns | undefined;
        redraw(false);
      });
      const a = el("div", "lg-line");
      a.append(el("span", "lg-k", "Name"), nameIn);
      const b = el("div", "lg-line");
      b.append(el("span", "lg-k", "Note"), noteIn);
      const c = el("div", "lg-line lg-opts");
      c.append(
        check("Bold", !!o.bold, (v) => {
          o.bold = v;
          nameEl.classList.toggle("bold", v);
          redraw(false);
        }),
        cols,
        moveBtns(key),
      );
      d.append(a, b, c);
      e.append(d);
    }
    e.addEventListener("click", (ev) => {
      ev.stopPropagation();
      select_(key);
    });
    return e;
  };
  const groupItem = (n: Extract<LegendNode, { kind: "group" }>): HTMLElement => {
    // The tree holds copies: change the group being edited.
    const g = groupOf(n.group.id)!;
    const kids = rowsIn(n.children);
    const e = itemEl(g.id, "lg-group" + (g.id === selected ? " sel" : "") + (collapsed.has(g.id) ? " shut" : ""), g.name);
    e.setAttribute("aria-expanded", String(!collapsed.has(g.id)));
    const line = el("div", "lg-group-line");
    const fold = button(collapsed.has(g.id) ? "▸" : "▾", collapsed.has(g.id) ? "Show its rows" : "Hide its rows", "lg-fold");
    fold.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (collapsed.has(g.id)) collapsed.delete(g.id);
      else collapsed.add(g.id);
      redraw(true);
    });
    const nameEl = el("span", "lg-gname", g.name);
    const chip = (text: string, title: string, on: boolean, flip: () => void, cls = "") => {
      const b = button(text, title, `lg-chip-toggle ${cls}`);
      b.setAttribute("aria-pressed", String(on));
      b.addEventListener("click", (ev) => {
        ev.stopPropagation();
        flip();
        redraw(true);
      });
      return b;
    };
    const visible = kids.filter((r) => !rowOf(r.key).hidden);
    const qty = el("span", "lg-qty", g.subtotal !== false ? valueText(visible) : "");
    line.append(
      fold,
      nameEl,
      chip("Σ Subtotal", "Add up its rows in a subtotal row", g.subtotal !== false, () => (g.subtotal = g.subtotal === false)),
      chip("B", "Subtotal in bold", !!g.bold, () => (g.bold = !g.bold), "lg-bold"),
      qty,
    );
    dragBy(line, e, g.id);
    e.append(line);
    if (g.id === selected) {
      const d = el("div", "lg-detail");
      d.addEventListener("click", (ev) => ev.stopPropagation());
      const subIn = textInput(g.subLabel ?? "", `${g.name} subtotal`, `Subtotal name for ${g.name}`, (v) => {
        g.subLabel = v;
        redraw(false);
      });
      const nameIn = textInput(g.name, "Group name", "Group name", (v) => {
        g.name = v;
        nameEl.textContent = v || "Group";
        subIn.placeholder = `${v || "Group"} subtotal`;
        redraw(false);
      });
      nameIn.dataset.focus = "name";
      const a = el("div", "lg-line");
      a.append(el("span", "lg-k", "Name"), nameIn);
      const b = el("div", "lg-line");
      b.append(el("span", "lg-k", "Subtotal"), subIn);
      const c = el("div", "lg-line lg-opts");
      const un = button("Ungroup", "Take the group away; its rows stay, where it was");
      un.addEventListener("click", () => ungroup(g.id));
      c.append(
        check("Name as a heading", !!g.heading, (v) => {
          g.heading = v;
          redraw(false);
        }),
        un,
        moveBtns(g.id),
      );
      d.append(a, b, c);
      e.append(d);
    }
    const box = el("div", "lg-kids");
    box.setAttribute("role", "group");
    if (!collapsed.has(g.id)) for (const c of n.children) box.append(nodeEl(c));
    if (!n.children.length && !collapsed.has(g.id)) box.append(el("div", "lg-empty", "Drag rows here"));
    e.append(box);
    e.addEventListener("click", (ev) => {
      ev.stopPropagation();
      select_(g.id);
    });
    return e;
  };
  const nodeEl = (n: LegendNode): HTMLElement => (n.kind === "row" ? rowItem(n.row.key) : groupItem(n));

  const grandEl = () => {
    const e = el("div", "lg-grand" + (st.grand === undefined ? " off" : "") + (selected === "grand" ? " sel" : ""));
    e.dataset.id = "grand";
    const on = check("Grand total", st.grand !== undefined, (v) => {
      st.grand = v ? "Grand total" : undefined;
      redraw(true);
    });
    e.append(on);
    if (st.grand !== undefined) {
      const t = textInput(st.grand, "Grand total", "Grand total name", (v) => {
        st.grand = v;
        redraw(false);
      });
      t.dataset.focus = "grand";
      const vis = rows.filter((r) => !rowOf(r.key).hidden);
      e.append(t, el("span", "lg-qty", valueText(vis)));
    }
    return e;
  };

  // ---- Drag and drop ----
  let dropMark: { el: HTMLElement; cls: string } | null = null;
  const clearDrop = () => {
    dropMark?.el.classList.remove(dropMark.cls);
    dropMark = null;
  };
  /** Where a drop at this pointer would go: before or after an item, or inside a group. */
  const dropAt = (ev: DragEvent): { target: HTMLElement; where: "before" | "after" | "inside" } | null => {
    const t = (ev.target as HTMLElement).closest<HTMLElement>(".lg-item, .lg-empty");
    if (!t || !outline.contains(t)) return null;
    if (t.classList.contains("lg-empty")) return { target: t.closest<HTMLElement>(".lg-item")!, where: "inside" };
    const line = t.querySelector<HTMLElement>(":scope > .lg-row-line, :scope > .lg-group-line") ?? t;
    const r = line.getBoundingClientRect();
    const f = (ev.clientY - r.top) / r.height;
    if (t.classList.contains("lg-group")) {
      if (ev.clientY > r.bottom) return { target: t, where: "after" };
      return { target: t, where: f < 0.3 ? "before" : "inside" };
    }
    return { target: t, where: f < 0.5 ? "before" : "after" };
  };
  outline.addEventListener("dragover", (ev) => {
    if (!dragId) return;
    const d = dropAt(ev);
    clearDrop();
    if (!d || d.target.dataset.id === dragId || holds(dragId, d.target.dataset.id)) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
    dropMark = { el: d.target, cls: `drop-${d.where}` };
    d.target.classList.add(dropMark.cls);
  });
  outline.addEventListener("dragleave", (ev) => {
    if (!outline.contains(ev.relatedTarget as Node)) clearDrop();
  });
  outline.addEventListener("drop", (ev) => {
    const d = dropAt(ev);
    const id = dragId;
    clearDrop();
    if (!d || !id) return;
    ev.preventDefault();
    const to = d.target.dataset.id!;
    if (to === id) return;
    const m = kidsMap();
    if (d.where === "inside") {
      if (holds(id, to)) return;
      collapsed.delete(to);
      moveTo(id, to, (m.get(to) ?? []).length);
    } else {
      const p = parentIn(m, to);
      if (holds(id, p)) return;
      moveTo(id, p, m.get(p)!.indexOf(to) + (d.where === "after" ? 1 : 0));
    }
    selected = id;
    redraw(true);
  });

  // ---- Keys ----
  outline.addEventListener("keydown", (ev) => {
    const item = (ev.target as HTMLElement).closest<HTMLElement>(".lg-item");
    if (!item || (ev.target as HTMLElement).matches("input, select, textarea, button")) return;
    const id = item.dataset.id!;
    const all = [...outline.querySelectorAll<HTMLElement>(".lg-item")];
    const i = all.indexOf(item);
    let moved = false;
    if (ev.altKey && (ev.key === "ArrowUp" || ev.key === "ArrowDown")) {
      step(id, ev.key === "ArrowUp" ? -1 : 1);
      moved = true;
    } else if (ev.key === "Tab" && !ev.shiftKey) moved = indent(id);
    else if (ev.key === "Tab" && ev.shiftKey) moved = outdent(id);
    else if (ev.key === "ArrowUp" || ev.key === "ArrowDown") {
      ev.preventDefault();
      all[i + (ev.key === "ArrowUp" ? -1 : 1)]?.focus();
      return;
    } else if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      select_(id, "name");
      return;
    } else return;
    if (!moved) return;
    ev.preventDefault();
    selected = id;
    redraw(true);
  });

  // ---- Preview ----
  const viewHead = el("div", "lg-label lg-view-head");
  viewHead.append(el("span", "", "Preview, as it goes on the sheet"), el("span", "lg-view-tip", "Click a line to edit it"));
  const box = el("div", "legend-preview");
  const svg = document.createElementNS(SVGNS, "svg");
  box.append(svg);
  view.append(viewHead, box);
  svg.addEventListener("click", (ev) => {
    const ref = (ev.target as Element).closest("[data-ref]")?.getAttribute("data-ref");
    if (!ref) return;
    const focus = (x: HTMLElement) => {
      x.focus();
      x.scrollIntoView({ block: "nearest" });
    };
    if (ref === "title") return focus(titleIn);
    if (ref === "subtitle") return focus(subIn);
    if (ref === "footnote") return focus(footIn);
    if (ref === "grand") {
      selected = "grand";
      redraw(true);
      const t = grandBox.querySelector<HTMLElement>('[data-focus="grand"]');
      if (t) focus(t);
      return;
    }
    // Open the groups it's in, so it shows.
    for (let q = byKey.has(ref) ? rowOf(ref).group : groupOf(ref)?.parent; q; q = groupOf(q)?.parent) collapsed.delete(q);
    selected = ref;
    redraw(true, "name");
  });

  // ---- Drawing ----
  /** Redraw the preview, and the outline too when its shape changed. */
  function redraw(outlineToo: boolean, focus?: "name") {
    const o = options();
    const l = layoutLegend(st.title.trim() || "Legend", rows, o);
    svg.setAttribute("viewBox", `0 0 ${l.width} ${l.height}`);
    // Shown at 1.5× page size (as at 150% zoom), shrunk to fit the dialog.
    svg.style.width = `${Math.round(l.width * 1.5)}px`;
    svg.style.aspectRatio = `${l.width} / ${l.height}`;
    const hits = (l.hits ?? [])
      .map((h) => {
        const on = h.ref === selected;
        return `<rect data-ref="${h.ref.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")}" class="lg-hit${on ? " on" : ""}" fill="transparent" stroke="none" x="1" y="${h.y}" width="${l.width - 2}" height="${h.h}" rx="1.5"/>`;
      })
      .join("");
    svg.innerHTML = legendSvg(l) + hits;
    if (!outlineToo) return;
    drawPresets();
    const scroll = outline.scrollTop;
    outline.replaceChildren(...tree().map(nodeEl));
    grandBox.replaceChildren(grandEl());
    if (!rows.length) outline.prepend(el("p", "hint-text lg-none", "There are no markups on this page yet. Rows appear here as you add them."));
    outline.scrollTop = scroll;
    const sel = selected ? side.querySelector<HTMLElement>(`[data-id="${CSS.escape(selected)}"]`) : null;
    const first = outline.querySelector<HTMLElement>(".lg-item");
    if (sel?.classList.contains("lg-item")) sel.tabIndex = 0;
    else if (first) first.tabIndex = 0;
    if (sel) {
      sel.scrollIntoView({ block: "nearest" });
      if (focus) sel.querySelector<HTMLInputElement>(`[data-focus="${focus}"]`)?.select();
      else if (sel.classList.contains("lg-item")) {
        const a = document.activeElement;
        // Keep the keyboard on the outline, unless typing somewhere else.
        if (!a || a === document.body || !root.contains(a) || outline.contains(a) || a.closest(".lg-view")) sel.focus({ preventScroll: true });
      }
    }
  }
  drawLook();
  redraw(true);

  const v = await openForm({ title: "Edit legend", fields: [{ kind: "custom", el: root }], submitLabel: "Save" });
  if (!v) return null;
  return { title: st.title.trim() || "Legend", options: options() };
}

/** The placement preview for a new legend: the legend itself, faded, its top-left at the pointer. */
export function legendGhost(rows: LegendRow[], x: number, y: number): string {
  const l = layoutLegend("Legend", rows, { columns: "both", headings: true, size: 8, rows: {}, order: [] });
  return `<g opacity="0.75">${legendSvg(l, x, y)}</g>`;
}
