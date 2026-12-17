// The Pages & file menu: every everyday PDF tool as a dialog.

import type { Engine } from "./engine/client";
import type { DocumentInfo, EditOp, Permission, SaveOptions, StampPosition, StampSpec } from "./engine/protocol";
import { openForm, showField, type Field, type FormValues } from "./dialog";
import { OCR_LANGUAGES } from "./ocr";
import { Engine as EngineClass } from "./engine/client";
import { baseName, downloadFiles, formatBytes, formatRanges, parseRanges } from "./util";

export interface ToolContext {
  engine: Engine;
  info(): DocumentInfo;
  fileName(): string;
  fileSize(): number;
  currentPage(): number;
  selection(): number[];
  edit(op: EditOp): Promise<unknown>;
  /** Save the document to a new file the person picks or downloads. */
  saveCopy(opts: SaveOptions, name: string, markSaved: boolean): Promise<number | null>;
  insertFiles(at: number, files?: File[]): Promise<void>;
  busy<T>(label: string, fn: () => Promise<T>): Promise<T>;
  /** A progress bar with a Stop button, for long jobs. */
  progress(label: string): Progress;
  toast(message: string): void;
  goTo(page: number): void;
  /** Open a second view beside the first. */
  split(): void;
  /** Start Visual Search: box a symbol on the page. */
  visualSearch(): void;
  /** Lay another PDF over this one in the viewer. */
  overlay(file: File): Promise<void>;
}

export interface Tool {
  id: string;
  label: string;
  group: string;
  icon: string;
  hint: string;
  available?(ctx: ToolContext): boolean;
  run(ctx: ToolContext): Promise<void>;
}

const UNIT: Record<string, number> = { pt: 1, mm: 72 / 25.4, in: 72 };

const PAGE_SIZES: Record<string, [number, number, string]> = {
  letter: [612, 792, "Letter (8.5 × 11 in)"],
  legal: [612, 1008, "Legal (8.5 × 14 in)"],
  tabloid: [792, 1224, "Tabloid (11 × 17 in)"],
  a5: [419.53, 595.28, "A5"],
  a4: [595.28, 841.89, "A4"],
  a3: [841.89, 1190.55, "A3"],
  a2: [1190.55, 1683.78, "A2"],
  arch_d: [1728, 2592, "ARCH D (24 × 36 in)"],
};

const POSITIONS: [StampPosition, string][] = [
  ["bottom-center", "Bottom center"],
  ["bottom-right", "Bottom right"],
  ["bottom-left", "Bottom left"],
  ["top-center", "Top center"],
  ["top-right", "Top right"],
  ["top-left", "Top left"],
  ["center", "Center"],
];

const FONTS: [StampSpec["font"], string][] = [
  ["Helvetica", "Helvetica"],
  ["Helvetica-Bold", "Helvetica Bold"],
  ["Times-Roman", "Times"],
  ["Courier", "Courier"],
];

function pagesField(ctx: ToolContext, label = "Pages"): Field {
  // Pages selected in Organize are filled in; clear the box to use all pages.
  const sel = ctx.selection();
  return {
    kind: "text",
    key: "pages",
    label,
    value: sel.length ? formatRanges(sel) : "",
    placeholder: "All pages (or e.g. 1-3, 5, 8-)",
    ...(sel.length ? { hint: "The pages selected in Organize. Clear the box to use all pages." } : {}),
  };
}

function pagesFrom(v: FormValues, ctx: ToolContext): number[] {
  return parseRanges(String(v.pages ?? ""), ctx.info().pageCount);
}

function validatePages(ctx: ToolContext) {
  return (v: FormValues) => {
    try {
      pagesFrom(v, ctx);
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  };
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function stamp(partial: Partial<StampSpec> & { text: string }): StampSpec {
  return {
    position: "bottom-center",
    size: 10,
    font: "Helvetica",
    color: [0, 0, 0],
    opacity: 1,
    rotation: 0,
    margin: 28,
    startNumber: 1,
    batesPrefix: "",
    batesDigits: 6,
    ...partial,
  };
}

const ICON = {
  merge: '<path d="M8 4v6a4 4 0 0 0 4 4h0a4 4 0 0 1 4 4v2M16 4v6a4 4 0 0 1-4 4"/><path d="M5 7l3-3 3 3M13 7l3-3 3 3"/>',
  split: '<path d="M6 3v18M18 3v18"/><path d="M10 12h4M12 9l3 3-3 3"/>',
  extract: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M12 8v8M9 13l3 3 3-3"/>',
  compress: '<path d="M4 9h16M4 15h16M12 3v4l-2-2M12 3l2 2M12 21v-4l-2 2M12 21l2-2"/>',
  numbers: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M10 17h1.5M12.5 17h1.5"/>',
  header: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 7h8M8 17h8"/>',
  bates: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 17h6M9 14h3"/>',
  watermark: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 16l8-8"/>',
  crop: '<path d="M6 2v14a2 2 0 0 0 2 2h14M2 6h14a2 2 0 0 1 2 2v14"/>',
  size: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M9 15l6-6M11 9h4v4"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  unlock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M21 16l-5-5-8 8"/>',
};

export const TOOLS: Tool[] = [
  // ---- Pages ----------------------------------------------------------------
  {
    id: "insert",
    label: "Merge & insert files",
    group: "Pages",
    icon: ICON.merge,
    hint: "Add PDFs or images to this document",
    async run(ctx) {
      const info = ctx.info();
      const v = await openForm({
        title: "Merge & insert files",
        description: "Add pages from other PDFs or images. Files are combined on this device and never uploaded.",
        fields: [
          { kind: "file", key: "files", label: "Files", accept: "application/pdf,.pdf,image/*", multiple: true, hint: "Pick several to add them in order." },
          {
            kind: "select",
            key: "where",
            label: "Insert",
            value: "end",
            options: [
              ["end", "At the end"],
              ["start", "At the beginning"],
              ["after", `After the current page (${ctx.currentPage() + 1})`],
            ],
          },
        ],
        submitLabel: "Insert",
        validate: (v) => ((v.files as File[]).length ? null : "Choose at least one file."),
      });
      if (!v) return;
      const at = v.where === "start" ? 0 : v.where === "after" ? ctx.currentPage() + 1 : info.pageCount;
      await ctx.insertFiles(at, v.files as File[]);
    },
  },
  {
    id: "split",
    label: "Split",
    group: "Pages",
    icon: ICON.split,
    hint: "Break this PDF into several files",
    async run(ctx) {
      const info = ctx.info();
      const hasOutline = info.outline.some((o) => o.page !== null);
      const v = await openForm({
        title: "Split PDF",
        description: "Each part is saved as its own PDF. Several parts download together as a zip.",
        fields: [
          {
            kind: "select",
            key: "mode",
            label: "Split",
            value: "every",
            options: [
              ["every", "Every N pages"],
              ["ranges", "Into custom ranges"],
              ...(hasOutline ? ([["bookmarks", "At each top-level bookmark"]] as [string, string][]) : []),
              ["size", "Into files under a size"],
            ],
          },
          { kind: "number", key: "n", label: "Pages per file", value: 1, min: 1, max: info.pageCount },
          { kind: "text", key: "ranges", label: "Ranges", placeholder: "e.g. 1-3, 4-10, 11-", hint: "Each range becomes one file." },
          { kind: "number", key: "mb", label: "Largest file size", value: 10, min: 0.1, step: 0.1, unit: "MB" },
        ],
        submitLabel: "Split",
        onChange: (v, form) => {
          showField(form, "n", v.mode === "every");
          showField(form, "ranges", v.mode === "ranges");
          showField(form, "mb", v.mode === "size");
        },
        validate: (v) => {
          if (v.mode !== "ranges") return null;
          try {
            String(v.ranges)
              .split(",")
              .forEach((r) => parseRanges(r, info.pageCount));
            return String(v.ranges).trim() ? null : "Enter at least one range.";
          } catch (e) {
            return (e as Error).message;
          }
        },
      });
      if (!v) return;
      const all = [...Array(info.pageCount).keys()];
      let groups: number[][] = [];
      if (v.mode === "every") {
        const n = Math.max(1, Number(v.n));
        for (let i = 0; i < all.length; i += n) groups.push(all.slice(i, i + n));
      } else if (v.mode === "ranges") {
        groups = String(v.ranges)
          .split(",")
          .filter((r) => r.trim())
          .map((r) => parseRanges(r, info.pageCount));
      } else if (v.mode === "bookmarks") {
        const starts = [...new Set(info.outline.map((o) => o.page).filter((p): p is number => p !== null))].sort((a, b) => a - b);
        if (starts[0] !== 0) starts.unshift(0);
        groups = starts.map((s, i) => all.slice(s, starts[i + 1] ?? all.length));
      } else {
        const limit = Number(v.mb) * 1024 * 1024;
        const sizes = await ctx.busy("Measuring pages…", () => ctx.engine.call("extract", { groups: all.map((p) => [p]) }));
        let cur: number[] = [];
        let total = 0;
        sizes.forEach((buf, p) => {
          if (cur.length && total + buf.byteLength > limit) {
            groups.push(cur);
            cur = [];
            total = 0;
          }
          cur.push(p);
          total += buf.byteLength;
        });
        if (cur.length) groups.push(cur);
      }
      const base = baseName(ctx.fileName());
      const parts = await ctx.busy(`Splitting into ${groups.length} files…`, () => ctx.engine.call("extract", { groups }));
      const width = String(parts.length).length;
      downloadFiles(
        parts.map((data, i) => ({
          name: `${base}-${String(i + 1).padStart(width, "0")} (p${formatRanges(groups[i]).replace(/, /g, "_")}).pdf`,
          data: new Uint8Array(data),
          type: "application/pdf",
        })),
        `${base}-split.zip`,
      );
      ctx.toast(`Split into ${parts.length} file${parts.length === 1 ? "" : "s"}.`);
    },
  },
  {
    id: "extract",
    label: "Extract pages",
    group: "Pages",
    icon: ICON.extract,
    hint: "Save chosen pages as a new PDF",
    async run(ctx) {
      const v = await openForm({
        title: "Extract pages",
        description: "Copy pages into a new PDF. This document stays as it is.",
        fields: [{ ...pagesField(ctx), placeholder: "e.g. 1-3, 5, 8-" } as Field],
        submitLabel: "Extract",
        validate: (v) => (String(v.pages).trim() ? validatePages(ctx)(v) : "Choose the pages to extract."),
      });
      if (!v) return;
      await extractPages(ctx, pagesFrom(v, ctx));
    },
  },
  {
    id: "crop",
    label: "Crop pages",
    group: "Pages",
    icon: ICON.crop,
    hint: "Trim the margins of pages",
    async run(ctx) {
      const v = await openForm({
        title: "Crop pages",
        description: "Trim each edge by the amounts below, as you see the page. Cropping hides content outside the new edges; it doesn't delete it.",
        fields: [
          pagesField(ctx),
          { kind: "select", key: "unit", label: "Units", value: "mm", options: [["mm", "Millimetres"], ["in", "Inches"], ["pt", "Points"]] },
          {
            kind: "row",
            fields: [
              { kind: "number", key: "top", label: "Top", value: 10, min: 0, step: 0.5 },
              { kind: "number", key: "bottom", label: "Bottom", value: 10, min: 0, step: 0.5 },
              { kind: "number", key: "left", label: "Left", value: 10, min: 0, step: 0.5 },
              { kind: "number", key: "right", label: "Right", value: 10, min: 0, step: 0.5 },
            ],
          },
        ],
        submitLabel: "Crop",
        validate: validatePages(ctx),
      });
      if (!v) return;
      const k = UNIT[String(v.unit)];
      await ctx.edit({
        op: "crop",
        pages: pagesFrom(v, ctx),
        margins: { top: Number(v.top) * k, bottom: Number(v.bottom) * k, left: Number(v.left) * k, right: Number(v.right) * k },
      });
    },
  },
  {
    id: "page-size",
    label: "Change page size",
    group: "Pages",
    icon: ICON.size,
    hint: "Fit pages onto Letter, A4 or any size",
    async run(ctx) {
      const v = await openForm({
        title: "Change page size",
        description: "Each page's content is scaled to fit the new size and centered.",
        fields: [
          pagesField(ctx),
          {
            kind: "select",
            key: "size",
            label: "Size",
            value: "letter",
            options: [...Object.entries(PAGE_SIZES).map(([k, [, , name]]) => [k, name] as [string, string]), ["custom", "Custom…"]],
          },
          { kind: "select", key: "orientation", label: "Orientation", value: "auto", options: [["auto", "Match each page"], ["portrait", "Portrait"], ["landscape", "Landscape"]] },
          {
            kind: "row",
            fields: [
              { kind: "number", key: "w", label: "Width", value: 8.5, min: 0.1, step: 0.1 },
              { kind: "number", key: "h", label: "Height", value: 11, min: 0.1, step: 0.1 },
              { kind: "select", key: "unit", label: "Units", value: "in", options: [["in", "in"], ["mm", "mm"], ["pt", "pt"]] },
            ],
          },
        ],
        submitLabel: "Resize",
        onChange: (v, form) => {
          for (const k of ["w", "h", "unit"]) showField(form, k, v.size === "custom");
        },
        validate: validatePages(ctx),
      });
      if (!v) return;
      let [w, h] = v.size === "custom" ? [Number(v.w) * UNIT[String(v.unit)], Number(v.h) * UNIT[String(v.unit)]] : PAGE_SIZES[String(v.size)];
      const pages = pagesFrom(v, ctx);
      const info = ctx.info();
      // Resize page by page so "match each page" keeps each page's orientation.
      const groups = new Map<string, number[]>();
      for (const p of pages) {
        const landscape = v.orientation === "landscape" || (v.orientation === "auto" && info.pages[p].width > info.pages[p].height);
        const [a, b] = landscape ? [Math.max(w, h), Math.min(w, h)] : [Math.min(w, h), Math.max(w, h)];
        const key = `${a}x${b}`;
        groups.set(key, [...(groups.get(key) ?? []), p]);
      }
      for (const [key, ps] of groups) {
        [w, h] = key.split("x").map(Number);
        if (!(await ctx.edit({ op: "resize", pages: ps, width: w, height: h }))) return;
      }
      const n = [...groups.values()].reduce((k, ps) => k + ps.length, 0);
      ctx.toast(`Resized ${n} page${n === 1 ? "" : "s"}.`);
    },
  },

  // ---- Stamps -----------------------------------------------------------------
  {
    id: "page-numbers",
    label: "Page numbers",
    group: "Add to pages",
    icon: ICON.numbers,
    hint: "Number the pages",
    async run(ctx) {
      const v = await openForm({
        title: "Add page numbers",
        fields: [
          {
            kind: "select",
            key: "format",
            label: "Format",
            value: "{n}",
            options: [
              ["{n}", "1"],
              ["Page {n}", "Page 1"],
              ["Page {n} of {total}", "Page 1 of 12"],
              ["{n} / {total}", "1 / 12"],
              ["- {n} -", "- 1 -"],
              ["custom", "Custom…"],
            ],
          },
          { kind: "text", key: "custom", label: "Custom text", value: "Page {n} of {total}", hint: "Use {n} for the number, {total} for the count, {date} for today." },
          { kind: "select", key: "position", label: "Position", value: "bottom-center", options: POSITIONS.filter(([p]) => p !== "center") },
          { kind: "row", fields: [
            { kind: "number", key: "start", label: "First number", value: 1, min: 0 },
            { kind: "number", key: "size", label: "Font size", value: 10, min: 4, max: 72 },
          ] },
          pagesField(ctx, "Number these pages"),
          { kind: "row", fields: [
            { kind: "select", key: "font", label: "Font", value: "Helvetica", options: FONTS },
            { kind: "color", key: "color", label: "Color", value: "#000000" },
          ] },
        ],
        submitLabel: "Add numbers",
        onChange: (v, form) => showField(form, "custom", v.format === "custom"),
        validate: validatePages(ctx),
      });
      if (!v) return;
      const text = v.format === "custom" ? String(v.custom) : String(v.format);
      await ctx.edit({
        op: "stamp",
        pages: pagesFrom(v, ctx),
        label: "Add page numbers",
        stamps: [stamp({ text, position: v.position as StampPosition, size: Number(v.size), startNumber: Number(v.start), font: v.font as StampSpec["font"], color: hexToRgb(String(v.color)) })],
      });
    },
  },
  {
    id: "header-footer",
    label: "Header & footer",
    group: "Add to pages",
    icon: ICON.header,
    hint: "Text at the top and bottom of pages",
    async run(ctx) {
      const hint = "Tokens: {n} page, {total} pages, {date} today, {bates} Bates number";
      const v = await openForm({
        title: "Add header & footer",
        description: hint,
        fields: [
          { kind: "row", fields: [
            { kind: "text", key: "tl", label: "Header left" },
            { kind: "text", key: "tc", label: "Header center" },
            { kind: "text", key: "tr", label: "Header right" },
          ] },
          { kind: "row", fields: [
            { kind: "text", key: "bl", label: "Footer left" },
            { kind: "text", key: "bc", label: "Footer center" },
            { kind: "text", key: "br", label: "Footer right", value: "Page {n} of {total}" },
          ] },
          { kind: "row", fields: [
            { kind: "number", key: "size", label: "Font size", value: 9, min: 4, max: 72 },
            { kind: "number", key: "margin", label: "Margin", value: 0.4, min: 0, step: 0.05, unit: "in" },
            { kind: "number", key: "start", label: "First number", value: 1, min: 0 },
          ] },
          { kind: "row", fields: [
            { kind: "select", key: "font", label: "Font", value: "Helvetica", options: FONTS },
            { kind: "color", key: "color", label: "Color", value: "#333333" },
          ] },
          pagesField(ctx, "Apply to pages"),
        ],
        submitLabel: "Add",
        validate: (v) => (["tl", "tc", "tr", "bl", "bc", "br"].some((k) => String(v[k]).trim()) ? validatePages(ctx)(v) : "Enter some text."),
      });
      if (!v) return;
      const base = { size: Number(v.size), margin: Number(v.margin) * 72, startNumber: Number(v.start), font: v.font as StampSpec["font"], color: hexToRgb(String(v.color)) };
      const map: [string, StampPosition][] = [
        ["tl", "top-left"],
        ["tc", "top-center"],
        ["tr", "top-right"],
        ["bl", "bottom-left"],
        ["bc", "bottom-center"],
        ["br", "bottom-right"],
      ];
      const stamps = map.filter(([k]) => String(v[k]).trim()).map(([k, position]) => stamp({ ...base, text: String(v[k]), position }));
      if (!(await ctx.edit({ op: "stamp", pages: pagesFrom(v, ctx), stamps, label: "Add header & footer" }))) return;
    },
  },
  {
    id: "bates",
    label: "Bates numbering",
    group: "Add to pages",
    icon: ICON.bates,
    hint: "Legal page identifiers like ABC000001",
    async run(ctx) {
      const v = await openForm({
        title: "Bates numbering",
        fields: [
          { kind: "row", fields: [
            { kind: "text", key: "prefix", label: "Prefix", value: "", placeholder: "e.g. SMITH-" },
            { kind: "number", key: "start", label: "Start at", value: 1, min: 0 },
            { kind: "number", key: "digits", label: "Digits", value: 6, min: 1, max: 12 },
          ] },
          { kind: "text", key: "suffix", label: "Suffix", value: "" },
          { kind: "select", key: "position", label: "Position", value: "bottom-right", options: POSITIONS.filter(([p]) => p !== "center") },
          { kind: "row", fields: [
            { kind: "number", key: "size", label: "Font size", value: 10, min: 4, max: 48 },
            { kind: "select", key: "font", label: "Font", value: "Helvetica-Bold", options: FONTS },
          ] },
          pagesField(ctx, "Apply to pages"),
        ],
        submitLabel: "Add Bates numbers",
        validate: validatePages(ctx),
      });
      if (!v) return;
      const s = stamp({
        text: "{bates}" + String(v.suffix),
        batesPrefix: String(v.prefix),
        batesDigits: Number(v.digits),
        startNumber: Number(v.start),
        position: v.position as StampPosition,
        size: Number(v.size),
        font: v.font as StampSpec["font"],
      });
      if (!(await ctx.edit({ op: "stamp", pages: pagesFrom(v, ctx), stamps: [s], label: "Add Bates numbers" }))) return;
    },
  },
  {
    id: "watermark",
    label: "Watermark",
    group: "Add to pages",
    icon: ICON.watermark,
    hint: "Stamp text like DRAFT or CONFIDENTIAL",
    async run(ctx) {
      const v = await openForm({
        title: "Add watermark",
        fields: [
          { kind: "text", key: "text", label: "Text", value: "CONFIDENTIAL", required: true },
          { kind: "row", fields: [
            { kind: "number", key: "size", label: "Font size", value: 60, min: 6, max: 300 },
            { kind: "number", key: "rotation", label: "Angle", value: 45, min: -180, max: 180, unit: "°" },
          ] },
          { kind: "row", fields: [
            { kind: "color", key: "color", label: "Color", value: "#c8402b" },
            { kind: "select", key: "font", label: "Font", value: "Helvetica-Bold", options: FONTS },
          ] },
          { kind: "range", key: "opacity", label: "Opacity", value: 0.25, min: 0.05, max: 1, step: 0.05, format: (n) => `${Math.round(n * 100)}%` },
          { kind: "select", key: "position", label: "Position", value: "center", options: POSITIONS },
          pagesField(ctx, "Apply to pages"),
        ],
        submitLabel: "Add watermark",
        validate: validatePages(ctx),
      });
      if (!v) return;
      const s = stamp({
        text: String(v.text),
        size: Number(v.size),
        rotation: Number(v.rotation),
        color: hexToRgb(String(v.color)),
        opacity: Number(v.opacity),
        position: v.position as StampPosition,
        font: v.font as StampSpec["font"],
        margin: 36,
      });
      if (!(await ctx.edit({ op: "stamp", pages: pagesFrom(v, ctx), stamps: [s], label: "Add watermark" }))) return;
    },
  },

  {
    id: "flatten",
    label: "Flatten markup",
    group: "Add to pages",
    icon: '<path d="M4 8l8-4 8 4-8 4z"/><path d="M4 12l8 4 8-4M4 16l8 4 8-4"/>',
    hint: "Make comments and form fields part of the page",
    async run(ctx) {
      const v = await openForm({
        title: "Flatten",
        description: "Flattened markup and form fields become part of the page: they print and display everywhere, but can no longer be edited or moved until you unflatten them.",
        fields: [
          { kind: "checkbox", key: "annots", label: "Comments and markup", value: true },
          { kind: "checkbox", key: "forms", label: "Form fields", value: false },
          { kind: "checkbox", key: "recoverable", label: "Allow unflatten (keeps a hidden copy in the file)", value: true },
          { kind: "note", text: "With unflatten allowed, anyone who opens the file in ScottPDF can turn the markup back into editable markup. Turn it off before sending a file you want locked." },
        ],
        submitLabel: "Flatten",
        validate: (v) => (v.annots || v.forms ? null : "Choose something to flatten."),
      });
      if (!v) return;
      const info = (await ctx.edit({ op: "flatten", annotations: !!v.annots, forms: !!v.forms, recoverable: !!v.recoverable })) as { count?: number } | null;
      if (!info) return;
      const n = info.count ?? 0;
      ctx.toast(`Flattened ${n} ${n === 1 ? "item" : "items"} into the page. ${v.recoverable ? "Unflatten brings them back, even after saving." : "Undo with Ctrl+Z."}`);
    },
  },

  {
    id: "unflatten",
    label: "Unflatten markup",
    group: "Add to pages",
    icon: '<path d="M4 16l8 4 8-4M4 12l8 4 8-4"/><path d="M12 3v7M9 6l3-3 3 3"/>',
    hint: "Turn markup flattened in ScottPDF back into editable markup",
    async run(ctx) {
      const info = (await ctx.edit({ op: "unflatten" })) as { count?: number } | null;
      if (!info) return;
      const n = info.count ?? 0;
      ctx.toast(`Brought back ${n} ${n === 1 ? "item" : "items"} as editable markup.`);
    },
  },

  {
    id: "sheets",
    label: "Sheets & links",
    group: "Drawings & takeoff",
    icon: '<rect x="4" y="3" width="13" height="17" rx="1.5"/><path d="M11 15h6M14 12v8"/><path d="M8 7h6M8 10h3"/><path d="M17 8l3 0v13H8v-1" stroke-opacity=".5"/>',
    hint: "Name sheets from their title blocks and link sheet references",
    async run(ctx) {
      const info = ctx.info();
      const n = info.pageCount;
      const found = await ctx.busy("Reading title blocks…", () => ctx.engine.call("detect-sheets", {}));
      // Start from labels already set, else what the title blocks say.
      const current = (info.labels ?? []).map((l, i) => (l === String(i + 1) ? "" : l));
      const rows = Array.from({ length: n }, (_, i) => {
        const have = current[i] ?? "";
        if (have) {
          const [num, ...rest] = have.split(" - ");
          return { number: num.trim(), title: rest.join(" - ").trim() };
        }
        return { number: found[i]?.number ?? "", title: found[i]?.title ?? "" };
      });
      const detected = found.filter((f) => f.number).length;
      const v = await openForm({
        title: "Sheets & links",
        description:
          (detected ? `Found sheet numbers on ${detected} of ${n} page${n === 1 ? "" : "s"}. ` : "No sheet numbers were found in title blocks; type them in. ") +
          "Sheet names show under the page thumbnails, you can type a sheet number in the page box to jump to it, and Acrobat and Bluebeam show them too.",
        fields: [
          ...rows.map((r, i): Field => ({ kind: "row", fields: [
            { kind: "text", key: `n${i}`, label: `Page ${i + 1}`, value: r.number, placeholder: "Sheet no." },
            { kind: "text", key: `t${i}`, label: "Title", value: r.title, placeholder: "e.g. Floor plan" },
          ] })),
          { kind: "checkbox", key: "link", label: "Link references to other sheets (like A-201 or 3/A-501) to those sheets", value: true },
        ],
        submitLabel: "Save sheets",
        validate: (vals) => {
          const seen = new Map<string, number>();
          for (let i = 0; i < n; i++) {
            const num = String(vals[`n${i}`] ?? "").trim().toUpperCase();
            if (!num) continue;
            if (seen.has(num)) return `Pages ${seen.get(num)! + 1} and ${i + 1} both use sheet number ${num}.`;
            seen.set(num, i);
          }
          return null;
        },
      });
      if (!v) return;
      const labels = Array.from({ length: n }, (_, i) => {
        const num = String(v[`n${i}`] ?? "").trim();
        const title = String(v[`t${i}`] ?? "").trim();
        return num && title ? `${num} - ${title}` : num || title || null;
      });
      await ctx.edit({ op: "page-labels", labels });
      if (v.link) {
        const sheets = labels.map((_, i) => ({ page: i, number: String(v[`n${i}`] ?? "").trim() })).filter((s) => s.number);
        if (sheets.length > 1) {
          const r = (await ctx.edit({ op: "link-sheets", sheets })) as { count?: number } | null;
          if (r?.count) ctx.toast(`Named ${sheets.length} sheets and linked ${r.count} reference${r.count === 1 ? "" : "s"} between them.`);
        }
      }
    },
  },
  {
    id: "visual-search",
    label: "Visual search",
    group: "Drawings & takeoff",
    icon: '<circle cx="10" cy="10" r="6"/><path d="M14.5 14.5L20 20"/><rect x="7.5" y="7.5" width="5" height="5" rx=".5" fill="currentColor" fill-opacity=".25"/>',
    hint: "Find every copy of a symbol and count it",
    async run(ctx) {
      ctx.visualSearch();
    },
  },
  {
    id: "split-screen",
    label: "Split screen",
    group: "Review & compare",
    icon: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M12 4v16"/><path d="M6 9h3M15 9h3M6 12h3M15 12h3" stroke-opacity=".5"/>',
    hint: "Two views side by side: another page, or another PDF",
    async run(ctx) {
      ctx.split();
    },
  },
  {
    id: "overlay",
    label: "Overlay a revision",
    group: "Review & compare",
    icon: '<rect x="3" y="3" width="13" height="13" rx="1.5" stroke="#dc2626"/><rect x="8" y="8" width="13" height="13" rx="1.5" stroke="#2563eb"/>',
    hint: "See another version over this one: red and blue, aligned",
    async run(ctx) {
      const v = await openForm({
        title: "Overlay a revision",
        description: "Lay another version over this document, right here in the viewer. The other version shows in red and this one in blue; where they match, the lines are black. Nothing in your document changes.",
        fields: [{ kind: "file", key: "file", label: "Other version", accept: "application/pdf,.pdf" }],
        submitLabel: "Overlay",
        validate: (v) => ((v.file as File[]).length ? null : "Choose the PDF to overlay."),
      });
      if (!v) return;
      await ctx.overlay((v.file as File[])[0]);
    },
  },
  {
    id: "slip-sheet",
    label: "Slip sheet",
    group: "Drawings & takeoff",
    icon: '<rect x="4" y="5" width="12" height="15" rx="1.5"/><path d="M9 3h9.5A1.5 1.5 0 0 1 20 4.5V17"/><path d="M7 11l2 2 4-4" stroke-opacity=".6"/>',
    hint: "Swap in a new revision's sheets, keeping your markups",
    async run(ctx) {
      const info = ctx.info();
      const v = await openForm({
        title: "Slip sheet",
        description: "Replace sheets with their new revision. Your markups, measurements, scale and viewports move onto the new sheets; the old drawings are removed. You can undo it in one step.",
        fields: [
          { kind: "file", key: "file", label: "New revision (PDF)", accept: "application/pdf,.pdf" },
          {
            kind: "select",
            key: "match",
            label: "Match pages",
            value: info.labels ? "sheet" : "order",
            options: [
              ["sheet", "By sheet number (from page labels or title blocks)"],
              ["order", "In order: page 1 to page 1, 2 to 2…"],
              ["current", `Only the current page (${ctx.currentPage() + 1}), from a page I choose`],
            ],
          },
          { kind: "number", key: "from", label: "Page in the new revision", value: 1, min: 1 },
        ],
        submitLabel: "Slip sheet",
        onChange: (vals, form) => showField(form, "from", vals.match === "current"),
        validate: (v) => ((v.file as File[]).length ? null : "Choose the new revision."),
      });
      if (!v) return;
      const file = (v.file as File[])[0];
      const data = await file.arrayBuffer();
      // Read the new revision's sheets with a separate engine, then match.
      const other = new EngineClass();
      let pairs: { target: number; source: number }[] = [];
      try {
        const copy = data.slice(0);
        const res = await other.call("open", { data: copy, kind: "pdf" }, [copy]);
        if (res.status !== "ok") return ctx.toast("That PDF is password-protected. Remove the password first.");
        const n = res.info.pageCount;
        if (v.match === "current") {
          const from = Math.min(n, Math.max(1, Number(v.from))) - 1;
          pairs = [{ target: ctx.currentPage(), source: from }];
        } else if (v.match === "order") {
          pairs = Array.from({ length: Math.min(n, info.pageCount) }, (_, i) => ({ target: i, source: i }));
        } else {
          const key = (s: string | null | undefined) => (s ?? "").split(" - ")[0].trim().toUpperCase().replace(/\s+/g, "");
          const mine = info.labels ?? (await ctx.engine.call("detect-sheets", {})).map((d) => d.number ?? "");
          const theirs = res.info.labels ?? (await other.call("detect-sheets", {})).map((d) => d.number ?? "");
          mine.forEach((l, i) => {
            const k = key(l);
            if (!k || /^\d+$/.test(k)) return;
            const j = theirs.findIndex((t) => key(t) === k);
            if (j >= 0) pairs.push({ target: i, source: j });
          });
          if (!pairs.length) return ctx.toast("No sheet numbers matched between the two sets. Try matching in order, or name the sheets first with Sheets & links.");
        }
      } finally {
        other.terminate();
      }
      const r = (await ctx.edit({ op: "slip-sheet", data, pairs })) as { count?: number } | null;
      if (r) ctx.toast(`Slipped in ${pairs.length} new sheet${pairs.length === 1 ? "" : "s"}; your markups moved onto them. Overlay a revision to check what changed.`);
    },
  },
  {
    id: "compare",
    label: "Compare with another version",
    group: "Review & compare",
    icon: '<rect x="3" y="4" width="8" height="16" rx="1"/><rect x="13" y="4" width="8" height="16" rx="1"/><path d="M6 9h2M16 9h2M6 13h2M16 13h2"/>',
    hint: "Cloud every change between two PDFs",
    async run(ctx) {
      const v = await openForm({
        title: "Compare with another version",
        description: "Pick the older (or other) version. Every changed area in this document is marked with a cloud listing the words added and removed. You can undo the marks in one step.",
        fields: [
          { kind: "file", key: "file", label: "Other version", accept: "application/pdf,.pdf" },
          {
            kind: "select",
            key: "mode",
            label: "Show differences as",
            value: "marks",
            options: [
              ["marks", "Clouds on this document (with words added and removed)"],
              ["overlay", "Overlay PDF: other version red, this version blue"],
              ["side-by-side", "Side-by-side PDF: other version left, this one right"],
            ],
          },
          { kind: "color", key: "color", label: "Cloud color", value: "#dc2626" },
        ],
        onChange: (v, form) => showField(form, "color", v.mode === "marks"),
        submitLabel: "Compare",
        validate: (v) => ((v.file as File[]).length ? null : "Choose the PDF to compare with."),
      });
      if (!v) return;
      const file = (v.file as File[])[0];
      const data = await file.arrayBuffer();
      if (v.mode !== "marks") {
        const mode = v.mode as "overlay" | "side-by-side";
        const pdf = await ctx.busy("Comparing…", () => ctx.engine.call("compare-visual", { data, mode }));
        downloadFiles([{ name: `${baseName(ctx.fileName())}-${mode}-compare.pdf`, data: new Uint8Array(pdf), type: "application/pdf" }], "");
        if (mode === "overlay") ctx.toast("Overlay saved: red is only in the other version, blue only in this one, black is unchanged.");
        return;
      }
      const info = (await ctx.edit({ op: "compare", data, color: hexToRgb(String(v.color)) })) as { count?: number; report?: { pagesCompared: number; changedPages: number[]; pagesOnlyHere: number; pagesOnlyThere: number } } | null;
      const r = info?.report;
      if (!r) return;
      const extra = r.pagesOnlyHere ? ` This version has ${r.pagesOnlyHere} more page${r.pagesOnlyHere === 1 ? "" : "s"}.` : r.pagesOnlyThere ? ` The other version has ${r.pagesOnlyThere} more page${r.pagesOnlyThere === 1 ? "" : "s"}.` : "";
      ctx.toast(`${info!.count} change${info!.count === 1 ? "" : "s"} on ${r.changedPages.length} of ${r.pagesCompared} pages.${extra} See them in the Comments tab.`);
    },
  },

  {
    id: "ocr",
    label: "Recognize text (OCR)",
    group: "Text & conversion",
    icon: '<path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2"/><path d="M8 9h8M8 12h8M8 15h5"/>',
    hint: "Make scanned pages searchable and selectable",
    async run(ctx) {
      const v = await openForm({
        title: "Recognize text (OCR)",
        description: "Finds the text in scanned pages and adds it invisibly behind the image, so you can search, select and copy it. Runs entirely on this device; the first run loads the 11 MB English text engine.",
        fields: [
          pagesField(ctx),
          { kind: "checkbox", key: "skip", label: "Skip pages that already have text", value: false },
          { kind: "select", key: "dpi", label: "Quality", value: "300", options: [["200", "Fast (200 dpi)"], ["300", "Accurate (300 dpi)"], ["400", "Small print (400 dpi)"]] },
          { kind: "select", key: "lang", label: "Language", value: "eng", options: OCR_LANGUAGES },
          { kind: "note", text: "English is built in. Other languages download once (2–15 MB) from jsDelivr, a public file server; your document is never sent anywhere." },
        ],
        submitLabel: "Recognize",
        validate: validatePages(ctx),
      });
      if (!v) return;
      let pages = pagesFrom(v, ctx);
      if (v.skip) {
        const has = await ctx.engine.call("page-has-text", { pages });
        pages = pages.filter((_, i) => !has[i]);
        if (!pages.length) {
          ctx.toast("Every chosen page already has text. Untick “Skip pages that already have text” to recognize them anyway.");
          return;
        }
      }
      const { recognizePages, ocrParallelism, Stopped } = await import("./ocr");
      const lang = String(v.lang || "eng");
      const dpi = Number(v.dpi);
      const results: { page: number; words: { text: string; x: number; y: number; width: number; height: number }[] }[] = [];
      const bar = ctx.progress(`Recognizing text in ${pages.length} page${pages.length === 1 ? "" : "s"}`);
      const started = performance.now();
      const lanes = Math.min(ocrParallelism(), pages.length);
      bar.update(0, pages.length, `Starting${lanes > 1 ? ` ${lanes} at a time` : ""}…`);
      let stopped = false;
      try {
        await recognizePages({
          pages,
          dpi,
          lang,
          signal: bar.signal,
          render: async (page) => {
            const [png] = await ctx.engine.call("export-images", { pages: [page], dpi, format: "png", quality: 90, gray: true });
            return new Blob([png], { type: "image/png" });
          },
          onPage: (page, words) => {
            results.push({ page, words });
            const done = results.length;
            const per = (performance.now() - started) / done;
            const left = Math.round((per * (pages.length - done)) / 1000);
            const eta = done < Math.min(3, pages.length) ? "" : left < 60 ? ` · about ${Math.max(5, Math.round(left / 5) * 5)} s left` : ` · about ${Math.round(left / 60)} min left`;
            bar.update(done, pages.length, `${done} of ${pages.length} pages${eta}`);
          },
        });
      } catch (err) {
        if (!(err instanceof Stopped)) {
          bar.close();
          throw err;
        }
        stopped = true;
      }
      bar.close();
      results.sort((a, b) => a.page - b.page);
      const total = results.reduce((n, r) => n + r.words.length, 0);
      if (!total) {
        ctx.toast(stopped ? "Stopped. No pages were changed." : "No text was found on those pages.");
        return;
      }
      const info = (await ctx.edit({ op: "ocr-text", pages: results })) as { count?: number; report?: { alreadyText?: number } } | null;
      if (!info) return;
      // Words already on the page as real text aren't added twice.
      const added = info.count ?? total;
      const already = info.report?.alreadyText ?? 0;
      const withText = results.filter((r) => r.words.length).length;
      ctx.toast(
        stopped
          ? `Stopped. The ${withText} page${withText === 1 ? "" : "s"} already done ${withText === 1 ? "is" : "are"} now searchable; to finish the rest, run OCR again with “Skip pages that already have text” ticked.`
          : !added
            ? already
              ? "This text is already real text (as in graphs and documents saved straight to PDF), so there was nothing to recognize. To change it, choose Edit, then Edit text, and click the words."
              : "That text was already on the page, so nothing was added."
            : `Recognized ${added.toLocaleString()} word${added === 1 ? "" : "s"} on ${withText} page${withText === 1 ? "" : "s"}. They're now searchable, and Edit text can change them.`,
      );
    },
  },

  {
    id: "measure-summary",
    label: "Measurement totals",
    group: "Drawings & takeoff",
    icon: '<path d="M3 17l14-14 4 4L7 21z"/><path d="M7 13l2 2M10 10l2 2"/>',
    hint: "Add up lengths, areas and counts",
    async run(ctx) {
      const items = await ctx.engine.call("measurements", {});
      if (!items.length) {
        ctx.toast("There are no measurements yet. Use the Measure tools on the left.");
        return;
      }
      const groups = new Map<string, { kind: string; unit: string; total: number; count: number }>();
      for (const m of items) {
        const key = `${m.kind}|${m.unit}`;
        const g = groups.get(key) ?? { kind: m.kind, unit: m.unit, total: 0, count: 0 };
        g.total += m.value;
        g.count++;
        groups.set(key, g);
      }
      const names: Record<string, string> = { distance: "Lengths", perimeter: "Perimeters", area: "Areas", count: "Counts", angle: "Angles", radius: "Radii", diameter: "Diameters", arc: "Arcs", volume: "Volumes" };
      const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 2 });
      const lines = [...groups.values()].map((g) => `${names[g.kind] ?? g.kind}: ${g.count} measured, ${g.kind === "angle" ? `average ${fmt(g.total / g.count)}` : `total ${fmt(g.total)}`}${g.unit === "°" ? "" : " "}${g.unit}`);
      const v = await openForm({ title: "Measurement totals", description: lines.join("\n"), fields: [], submitLabel: "Download CSV" });
      if (!v) return;
      const rows = [["Page", "Type", "Value", "Unit", "Label"], ...items.map((m) => [String(m.page + 1), m.kind, String(Math.round(m.value * 1000) / 1000), m.unit, m.label]), [], ...[...groups.values()].map((g) => ["Total", g.kind, String(Math.round(g.total * 1000) / 1000), g.unit, `${g.count} items`])];
      const csv = rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\r\n");
      downloadFiles([{ name: `${baseName(ctx.fileName())}-takeoff.csv`, data: new TextEncoder().encode("\ufeff" + csv), type: "text/csv" }], "");
    },
  },
  {
    id: "comment-summary",
    label: "Comment summary",
    group: "Review & compare",
    icon: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
    hint: "A PDF report of every comment",
    async run(ctx) {
      const all = await ctx.engine.call("all-annots", {});
      const tops = all.filter((a) => a.replyTo === null && a.type !== "Popup" && a.type !== "Widget");
      if (!tops.length) {
        ctx.toast("There are no comments to summarize.");
        return;
      }
      const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
      const names: Record<string, string> = { Text: "Note", FreeText: "Text", Square: "Rectangle", Circle: "Ellipse", StrikeOut: "Strikeout", Ink: "Drawing", PolyLine: "Polyline" };
      let html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
        body{font-family:Helvetica,sans-serif;font-size:10pt;margin:48pt} h1{font-size:18pt;margin:0 0 4pt} .sub{color:#666;margin-bottom:16pt}
        h2{font-size:12pt;border-bottom:1pt solid #ccc;padding-bottom:2pt;margin:14pt 0 6pt} .c{margin:0 0 8pt;padding-left:8pt;border-left:3pt solid #ddd}
        .m{color:#666;font-size:8.5pt} .r{margin:2pt 0 0 10pt;color:#333}</style></head><body>
        <h1>Comment summary</h1><div class="sub">${esc(ctx.fileName())} · ${tops.length} comments · ${new Date().toLocaleString()}</div>`;
      let page = -1;
      for (const a of tops) {
        if (a.page !== page) {
          page = a.page;
          html += `<h2>Page ${page + 1}</h2>`;
        }
        const color = a.color ? `rgb(${a.color.map((c) => Math.round(c * 255)).join(",")})` : "#999";
        html += `<div class="c" style="border-left-color:${color}"><div class="m"><b>${names[a.type] ?? a.type}</b>${a.author ? " · " + esc(a.author) : ""}${a.modified ? " · " + new Date(a.modified).toLocaleDateString() : ""}</div>${a.contents ? `<div>${esc(a.contents).replace(/\n/g, "<br>")}</div>` : ""}`;
        for (const r of all.filter((x) => x.replyTo === a.id && x.type === "Text")) html += `<div class="r">↳ <b>${esc(r.author || "Reply")}:</b> ${esc(r.contents)}</div>`;
        html += `</div>`;
      }
      html += `</body></html>`;
      const pdf = await ctx.busy("Making the summary…", () => ctx.engine.call("html-to-pdf", { html }));
      downloadFiles([{ name: `${baseName(ctx.fileName())}-comments.pdf`, data: new Uint8Array(pdf), type: "application/pdf" }], "");
    },
  },
  {
    id: "check",
    label: "Check PDF/A & accessibility",
    group: "Text & conversion",
    icon: '<circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/>',
    hint: "See what's missing for archiving and screen readers",
    async run(ctx) {
      const r = await ctx.busy("Checking…", () => ctx.engine.call("check", {}));
      const fmt = (list: { ok: boolean; text: string }[]) => list.map((i) => `${i.ok ? "✓" : "⚠"} ${i.text}`).join("\n");
      const needsBasics = r.a11y.some((i) => !i.ok && /language|title|window bar/i.test(i.text));
      const v = await openForm({
        title: "Document check",
        description: `PDF/A (archiving)\n${fmt(r.pdfa)}\n\nAccessibility\n${fmt(r.a11y)}\n\nTools → Save as PDF/A fixes most archiving issues. Tagging the reading order isn't automatic yet.`,
        fields: needsBasics
          ? [
              { kind: "note", text: "Fix the basics now:" },
              { kind: "text", key: "title", label: "Document title", value: ctx.info().metadata.title || baseName(ctx.fileName()) },
              { kind: "select", key: "lang", label: "Language", value: navigator.language || "en-US", options: [[navigator.language || "en-US", navigator.language || "en-US"], ["en-US", "English (US)"], ["en-GB", "English (UK)"], ["es", "Spanish"], ["fr", "French"], ["de", "German"], ["it", "Italian"], ["pt", "Portuguese"], ["nl", "Dutch"], ["ja", "Japanese"], ["zh", "Chinese"]] },
            ]
          : [],
        submitLabel: needsBasics ? "Set title & language" : "OK",
      });
      if (v && needsBasics && (await ctx.edit({ op: "a11y-basics", lang: String(v.lang), title: String(v.title) }))) ctx.toast("Title and language set.");
    },
  },

  // ---- Protect & forms --------------------------------------------------------
  {
    id: "redact-search",
    label: "Redact text & patterns",
    group: "Protect & sign",
    icon: '<rect x="4" y="9" width="16" height="6" fill="currentColor"/><path d="M4 5h16M4 19h10"/>',
    hint: "Find names, emails, phone numbers… to remove",
    async run(ctx) {
      const v = await openForm({
        title: "Find text to redact",
        description: "Matches are marked first so you can review them. Nothing is removed until you choose Apply redactions.",
        fields: [
          { kind: "textarea", key: "terms", label: "Words or phrases (one per line)", rows: 3, placeholder: "e.g. Jane Doe\nProject Falcon" },
          { kind: "checkbox", key: "p_email", label: "Email addresses", value: false },
          { kind: "checkbox", key: "p_phone", label: "Phone numbers", value: false },
          { kind: "checkbox", key: "p_ssn", label: "Social Security numbers", value: false },
          { kind: "checkbox", key: "p_card", label: "Credit card numbers", value: false },
          { kind: "checkbox", key: "p_date", label: "Dates", value: false },
          { kind: "checkbox", key: "p_url", label: "Web addresses", value: false },
          { kind: "text", key: "regex", label: "Custom pattern (regular expression, optional)", placeholder: "e.g. INV-\\d{6}" },
          { kind: "row", fields: [
            { kind: "checkbox", key: "case", label: "Match case", value: false },
            { kind: "checkbox", key: "whole", label: "Whole words", value: true },
          ] },
          pagesField(ctx),
        ],
        submitLabel: "Mark matches",
        validate: (v) => {
          if (v.regex) {
            try {
              new RegExp(String(v.regex));
            } catch {
              return "That custom pattern isn't a valid regular expression.";
            }
          }
          const any = String(v.terms).trim() || String(v.regex).trim() || Object.keys(v).some((k) => k.startsWith("p_") && v[k]);
          return any ? validatePages(ctx)(v) : "Enter something to find or pick a pattern.";
        },
      });
      if (!v) return;
      const patterns = Object.keys(v).filter((k) => k.startsWith("p_") && v[k]).map((k) => k.slice(2));
      const before = ctx.info();
      void before;
      const done = await ctx.edit({
        op: "redact-mark",
        search: {
          terms: String(v.terms).split("\n"),
          patterns,
          regex: String(v.regex).trim() || undefined,
          caseSensitive: !!v.case,
          wholeWord: !!v.whole,
          pages: String(v.pages).trim() ? pagesFrom(v, ctx) : undefined,
        },
      });
      if (!done) return;
      ctx.toast("Matches are outlined in red. Review them, then use Tools → Apply redactions.");
    },
  },
  {
    id: "redact-apply",
    label: "Apply redactions",
    group: "Protect & sign",
    icon: '<rect x="4" y="5" width="16" height="14" fill="currentColor"/>',
    hint: "Permanently remove everything marked",
    async run(ctx) {
      const v = await openForm({
        title: "Apply redactions",
        description: "Text, images and drawings under every redaction mark are permanently removed from the file. This can be undone until you close the document, but not after you save and close it.",
        fields: [{ kind: "checkbox", key: "black", label: "Cover removed areas with black boxes", value: true }],
        submitLabel: "Remove permanently",
      });
      if (!v) return;
      if (!(await ctx.edit({ op: "redact-apply", blackBoxes: !!v.black }))) return;
      ctx.toast("Redactions applied. Save the file to keep them.");
    },
  },
  {
    id: "signatures",
    label: "Signatures",
    group: "Protect & sign",
    icon: '<path d="M3 17c3-1 4-6 6-6s1 5 3 5 2-3 4-3 2 2 5 2"/><path d="M3 21h18"/>',
    hint: "Check digital signatures, or how to sign with a digital ID",
    async run(ctx) {
      const { showSignatures } = await import("./signing");
      await showSignatures(ctx.engine, (p) => ctx.goTo(p));
    },
  },
  {
    id: "sanitize",
    label: "Remove hidden information",
    group: "Protect & sign",
    icon: '<path d="M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7z"/><path d="M9 12l2 2 4-4"/>',
    hint: "Metadata, scripts, attachments…",
    async run(ctx) {
      const v = await openForm({
        title: "Remove hidden information",
        description: "Strip things people often share by accident.",
        fields: [
          { kind: "checkbox", key: "metadata", label: "Metadata (author, title, software, dates) and unflatten copies", value: true },
          { kind: "checkbox", key: "javascript", label: "Scripts and automatic actions", value: true },
          { kind: "checkbox", key: "attachments", label: "Attached files", value: true },
          { kind: "checkbox", key: "thumbnails", label: "Embedded page thumbnails", value: true },
          { kind: "checkbox", key: "comments", label: "Comments and markup", value: false },
          { kind: "checkbox", key: "hiddenLayers", label: "Layer settings (hidden layers become visible)", value: false },
        ],
        submitLabel: "Remove",
      });
      if (!v) return;
      const done = await ctx.edit({
        op: "sanitize",
        options: { metadata: !!v.metadata, javascript: !!v.javascript, attachments: !!v.attachments, comments: !!v.comments, hiddenLayers: !!v.hiddenLayers, thumbnails: !!v.thumbnails },
      });
      if (!done) return;
      ctx.toast("Hidden information removed. Save to keep the change.");
    },
  },
  {
    id: "form-data",
    label: "Form data",
    group: "Forms",
    icon: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
    hint: "Export, import or clear form answers",
    async run(ctx) {
      const v = await openForm({
        title: "Form data",
        fields: [
          {
            kind: "select",
            key: "action",
            label: "What would you like to do?",
            value: "export-csv",
            options: [
              ["export-csv", "Export answers as CSV (spreadsheets)"],
              ["export-json", "Export answers as JSON"],
              ["export-xfdf", "Export answers as XFDF (Acrobat)"],
              ["import", "Import answers from CSV, JSON or XFDF"],
              ["reset", "Clear all answers"],
            ],
          },
          { kind: "file", key: "file", label: "File to import", accept: ".csv,.json,.xfdf,.xml,text/csv,application/json" },
        ],
        submitLabel: "Continue",
        onChange: (v, form) => showField(form, "file", v.action === "import"),
        validate: (v) => (v.action === "import" && !(v.file as File[]).length ? "Choose a file to import." : null),
      });
      if (!v) return;
      const base = baseName(ctx.fileName());
      if (v.action === "reset") {
        if (!(await ctx.edit({ op: "form-reset" }))) return;
        return;
      }
      if (v.action === "import") {
        const file = (v.file as File[])[0];
        const values = parseFormData(await file.text(), file.name);
        if (!(await ctx.edit({ op: "form-fill", values }))) return;
        ctx.toast(`Filled ${Object.keys(values).length} field value${Object.keys(values).length === 1 ? "" : "s"}.`);
        return;
      }
      const data = await ctx.engine.call("form-data", {});
      if (!data.length) {
        ctx.toast("This PDF has no form fields.");
        return;
      }
      if (v.action === "export-json") {
        const obj = Object.fromEntries(data.map((d) => [d.name, d.value]));
        downloadFiles([{ name: `${base}-form.json`, data: new TextEncoder().encode(JSON.stringify(obj, null, 2)), type: "application/json" }], "");
      } else if (v.action === "export-csv") {
        const esc = (x: string) => (/[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x);
        const csv = [data.map((d) => esc(d.name)).join(","), data.map((d) => esc(d.value)).join(",")].join("\r\n");
        downloadFiles([{ name: `${base}-form.csv`, data: new TextEncoder().encode("\ufeff" + csv), type: "text/csv" }], "");
      } else {
        const x = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
        const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">\n<fields>\n${data
          .map((d) => `<field name="${x(d.name)}"><value>${x(d.value)}</value></field>`)
          .join("\n")}\n</fields>\n<f href="${x(ctx.fileName())}"/>\n</xfdf>`;
        downloadFiles([{ name: `${base}-form.xfdf`, data: new TextEncoder().encode(xml), type: "application/vnd.adobe.xfdf" }], "");
      }
    },
  },

  {
    id: "image-watermark",
    label: "Image watermark or logo",
    group: "Add to pages",
    icon: '<rect x="4" y="3" width="16" height="18" rx="2"/><circle cx="10" cy="9" r="2"/><path d="M20 16l-5-5-7 7"/>',
    hint: "Put a logo or picture on pages",
    async run(ctx) {
      const v = await openForm({
        title: "Image watermark or logo",
        fields: [
          { kind: "file", key: "file", label: "Image", accept: "image/*" },
          { kind: "select", key: "position", label: "Position", value: "center", options: POSITIONS },
          { kind: "range", key: "scale", label: "Size (width of page)", value: 0.4, min: 0.05, max: 1, step: 0.05, format: (n) => `${Math.round(n * 100)}%` },
          { kind: "range", key: "opacity", label: "Opacity", value: 0.3, min: 0.05, max: 1, step: 0.05, format: (n) => `${Math.round(n * 100)}%` },
          pagesField(ctx, "Apply to pages"),
        ],
        submitLabel: "Add",
        validate: (v) => ((v.file as File[]).length ? validatePages(ctx)(v) : "Choose an image."),
      });
      if (!v) return;
      const file = (v.file as File[])[0];
      const bmp = await createImageBitmap(file);
      if (!(await ctx.edit({ op: "image-stamp", pages: pagesFrom(v, ctx), data: await file.arrayBuffer(), imgWidth: bmp.width, imgHeight: bmp.height, scale: Number(v.scale), position: v.position as StampPosition, opacity: Number(v.opacity) }))) return;
    },
  },
  {
    id: "detect-fields",
    label: "Detect form fields",
    group: "Forms",
    icon: '<rect x="3" y="7" width="18" height="10" rx="1"/><path d="M7 12h6M17 10v4"/>',
    hint: "Turn fill-in lines and boxes into fields",
    async run(ctx) {
      const v = await openForm({
        title: "Detect form fields",
        description: "Finds blank lines (____), underlines and empty boxes and turns them into fillable fields. Check the result and right-click any field to rename or delete it.",
        fields: [pagesField(ctx)],
        submitLabel: "Detect",
        validate: validatePages(ctx),
      });
      if (!v) return;
      const info = (await ctx.edit({ op: "detect-fields", pages: pagesFrom(v, ctx) })) as { count?: number } | null;
      if (info?.count) ctx.toast(`Added ${info.count} field${info.count === 1 ? "" : "s"}.`);
    },
  },
  {
    id: "attachments",
    label: "Attachments",
    group: "File",
    icon: '<path d="M20 11l-8 8a5 5 0 0 1-7-7l8-8a3.5 3.5 0 0 1 5 5l-8 8a2 2 0 0 1-3-3l7-7"/>',
    hint: "Files embedded in this PDF",
    async run(ctx) {
      for (;;) {
        const files = await ctx.engine.call("attachments", {});
        const v = await openForm({
          title: "Attachments",
          description: files.length ? files.map((f) => `• ${f.name} (${formatBytes(f.size)})`).join("\n") : "This PDF has no attached files.",
          fields: [
            {
              kind: "select",
              key: "action",
              label: "Action",
              value: "add",
              options: [["add", "Attach a file…"], ...files.flatMap((f) => [[`save:${f.name}`, `Download ${f.name}`], [`del:${f.name}`, `Remove ${f.name}`]] as [string, string][])],
            },
            { kind: "file", key: "file", label: "File to attach", accept: "*/*" },
          ],
          submitLabel: "Apply",
          onChange: (v, form) => showField(form, "file", v.action === "add"),
          validate: (v) => (v.action === "add" && !(v.file as File[]).length ? "Choose a file to attach." : null),
        });
        if (!v) return;
        const action = String(v.action);
        if (action === "add") {
          const f = (v.file as File[])[0];
          if (!(await ctx.edit({ op: "attachment-add", name: f.name, mime: f.type, data: await f.arrayBuffer() }))) return;
        } else if (action.startsWith("save:")) {
          const name = action.slice(5);
          const data = await ctx.engine.call("attachment", { name });
          downloadFiles([{ name, data: new Uint8Array(data), type: "application/octet-stream" }], "");
          return;
        } else await ctx.edit({ op: "attachment-delete", name: action.slice(4) });
      }
    },
  },
  {
    id: "layers",
    label: "Layers",
    group: "File",
    icon: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>',
    hint: "Show, hide or flatten layers",
    async run(ctx) {
      const layers = await ctx.engine.call("layer-list", {});
      if (!layers.length) {
        ctx.toast("This PDF has no layers.");
        return;
      }
      const v = await openForm({
        title: "Layers",
        description: "Choose which layers show. This also becomes the default view when the file is opened elsewhere.",
        fields: [
          ...layers.map((l) => ({ kind: "checkbox" as const, key: `l${l.index}`, label: l.name, value: l.visible })),
          { kind: "note" as const, text: "Flattening makes this permanent: content on hidden layers is deleted, and everything shown becomes ordinary page content with no layers. You can undo it until you close the file." },
          { kind: "checkbox" as const, key: "flatten", label: "Flatten layers (make permanent)", value: false },
        ],
        submitLabel: "Apply",
      });
      if (!v) return;
      if (!(await ctx.edit({ op: "layers", visible: Object.fromEntries(layers.map((l) => [l.index, !!v[`l${l.index}`]])) }))) return;
      if (v.flatten) {
        const info = (await ctx.edit({ op: "layers-flatten" })) as { count?: number } | null;
        const removed = info?.count ?? 0;
        return ctx.toast(removed ? `Layers flattened. Removed ${removed} hidden ${removed === 1 ? "layer" : "layers"}.` : "Layers flattened. Everything shown is now ordinary page content.");
      }
      ctx.toast("Layer visibility updated.");
    },
  },
  {
    id: "batch",
    label: "Batch process files",
    group: "File",
    icon: '<rect x="7" y="3" width="13" height="15" rx="1"/><path d="M4 7v13h12"/>',
    hint: "Apply a tool to many PDFs at once",
    available: () => true,
    async run(ctx) {
      const v = await openForm({
        title: "Batch process files",
        description: "Pick any number of PDFs. Each is processed on this device and the results download together as a zip. The open document isn't changed.",
        fields: [
          { kind: "file", key: "files", label: "PDFs", accept: "application/pdf,.pdf", multiple: true },
          {
            kind: "select",
            key: "action",
            label: "Action",
            value: "compress",
            options: [
              ["compress", "Compress (balanced)"],
              ["numbers", "Add page numbers"],
              ["watermark", "Add a text watermark"],
              ["protect", "Password protect"],
              ["sanitize", "Remove hidden information"],
              ["flatten", "Flatten markup and forms"],
              ["pdfa", "Convert to PDF/A"],
              ["rotate", "Rotate all pages right"],
            ],
          },
          { kind: "text", key: "text", label: "Watermark text", value: "CONFIDENTIAL" },
          { kind: "password", key: "password", label: "Password" },
        ],
        submitLabel: "Process",
        onChange: (v, form) => {
          showField(form, "text", v.action === "watermark");
          showField(form, "password", v.action === "protect");
        },
        validate: (v) => (!(v.files as File[]).length ? "Choose some PDFs." : v.action === "protect" && !String(v.password) ? "Enter a password." : null),
      });
      if (!v) return;
      const files = v.files as File[];
      const action = String(v.action);
      const engine = new EngineClass();
      const out: { name: string; data: Uint8Array; type: string }[] = [];
      const failed: string[] = [];
      try {
        for (let i = 0; i < files.length; i++) {
          const f = files[i];
          await ctx.busy(`Processing ${i + 1} of ${files.length}: ${f.name}…`, async () => {
            try {
              const data = await f.arrayBuffer();
              const res = await engine.call("open", { data, kind: "pdf" }, [data]);
              if (res.status !== "ok") throw new Error("password-protected");
              const all = [...Array(res.info.pageCount).keys()];
              let save: SaveOptions = {};
              const op: EditOp | null =
                action === "compress" ? { op: "compress-images", maxDpi: 150, quality: 75 }
                : action === "numbers" ? { op: "stamp", pages: all, label: "n", stamps: [stamp({ text: "Page {n} of {total}" })] }
                : action === "watermark" ? { op: "stamp", pages: all, label: "w", stamps: [stamp({ text: String(v.text), position: "center", size: 60, rotation: 45, opacity: 0.25, color: [0.78, 0.25, 0.17], font: "Helvetica-Bold" })] }
                : action === "sanitize" ? { op: "sanitize", options: { metadata: true, javascript: true, attachments: true, comments: false, hiddenLayers: false, thumbnails: true } }
                : action === "flatten" ? { op: "flatten", annotations: true, forms: true, recoverable: false }
                : action === "pdfa" ? { op: "pdfa" }
                : action === "rotate" ? { op: "rotate", pages: all, degrees: 90 }
                : null;
              if (op) await engine.call("edit", op);
              if (action === "compress") save = { subsetFonts: true };
              if (action === "protect") save = { encryption: { mode: "set", userPassword: String(v.password), ownerPassword: "", permissions: ["print", "print-hq", "copy", "annotate", "form", "edit", "assemble", "accessibility"] } };
              if (action === "pdfa") save = { encryption: { mode: "remove" } };
              const { data: bytes } = await engine.call("save", save);
              out.push({ name: f.name, data: new Uint8Array(bytes), type: "application/pdf" });
            } catch (err) {
              console.error(err);
              failed.push(f.name);
            }
          });
        }
      } finally {
        engine.terminate();
      }
      if (out.length) downloadFiles(out, `batch-${action}.zip`);
      ctx.toast(`Processed ${out.length} file${out.length === 1 ? "" : "s"}${failed.length ? `; couldn't process ${failed.join(", ")}` : ""}.`);
    },
  },

  // ---- File ---------------------------------------------------------------
  {
    id: "compress",
    label: "Compress",
    group: "Text & conversion",
    icon: ICON.compress,
    hint: "Make the file smaller",
    async run(ctx) {
      const v = await openForm({
        title: "Compress PDF",
        description: "Save a smaller copy. Text and vector drawings stay sharp at every level; only photos and scans are reduced.",
        fields: [
          {
            kind: "select",
            key: "level",
            label: "Level",
            value: "balanced",
            options: [
              ["lossless", "Lossless — clean up the file, images untouched"],
              ["high", "High quality — images at 200 dpi"],
              ["balanced", "Balanced — images at 150 dpi (recommended)"],
              ["small", "Smallest — images at 96 dpi"],
            ],
          },
          { kind: "checkbox", key: "subset", label: "Remove unused font characters", value: true },
        ],
        submitLabel: "Compress",
      });
      if (!v) return;
      const levels: Record<string, [number, number] | null> = { lossless: null, high: [200, 85], balanced: [150, 75], small: [96, 60] };
      const lvl = levels[String(v.level)];
      if (lvl) await ctx.edit({ op: "compress-images", maxDpi: lvl[0], quality: lvl[1] });
      const before = ctx.fileSize();
      const size = await ctx.saveCopy({ subsetFonts: !!v.subset }, `${baseName(ctx.fileName())}-compressed.pdf`, false);
      if (size === null) return;
      if (before > 0) {
        const pct = Math.round((1 - size / before) * 100);
        ctx.toast(pct > 0 ? `Saved a copy ${pct}% smaller: ${formatBytes(before)} → ${formatBytes(size)}.` : `This PDF is already compact (${formatBytes(size)}).`);
      } else ctx.toast(`Saved a compressed copy (${formatBytes(size)}).`);
    },
  },
  {
    id: "protect",
    label: "Password protect",
    group: "Protect & sign",
    icon: ICON.lock,
    hint: "Encrypt with a password",
    async run(ctx) {
      const perms: [Permission, string][] = [
        ["print", "Printing"],
        ["copy", "Copying text and images"],
        ["annotate", "Comments and form filling"],
        ["edit", "Editing"],
        ["assemble", "Inserting, deleting and rotating pages"],
      ];
      const v = await openForm({
        title: "Password protect",
        description: "Encrypts the PDF with AES-256. Without the password, the file can't be opened.",
        fields: [
          { kind: "password", key: "user", label: "Password to open", required: true },
          { kind: "password", key: "confirm", label: "Confirm password", required: true },
          { kind: "checkbox", key: "restrict", label: "Also restrict what people can do once it's open", value: false },
          { kind: "password", key: "owner", label: "Permissions password", hint: "Needed to change the restrictions. Must differ from the open password." },
          ...perms.map(([p, label]) => ({ kind: "checkbox", key: `p_${p}`, label: `Allow ${label.toLowerCase()}`, value: p === "print" || p === "accessibility" }) as Field),
          { kind: "note", text: "Write the password down. If it's lost, the file can't be recovered by anyone, including ScottPDF.", tone: "warn" },
        ],
        submitLabel: "Protect & save",
        onChange: (v, form) => {
          showField(form, "owner", !!v.restrict);
          for (const [p] of perms) showField(form, `p_${p}`, !!v.restrict);
        },
        validate: (v) => {
          if (v.user !== v.confirm) return "The passwords don't match.";
          if (v.restrict && !String(v.owner)) return "Enter a permissions password.";
          if (v.restrict && v.owner === v.user) return "Use a different permissions password.";
          return null;
        },
      });
      if (!v) return;
      const all: Permission[] = ["print", "print-hq", "copy", "annotate", "form", "edit", "assemble", "accessibility"];
      const permissions: Permission[] = v.restrict
        ? (["accessibility", ...perms.filter(([p]) => v[`p_${p}`]).map(([p]) => p), ...(v.p_print ? ["print-hq"] : []), ...(v.p_annotate ? ["form"] : [])] as Permission[])
        : all;
      const size = await ctx.saveCopy(
        { encryption: { mode: "set", userPassword: String(v.user), ownerPassword: v.restrict ? String(v.owner) : "", permissions } },
        `${baseName(ctx.fileName())}-protected.pdf`,
        true,
      );
      if (size !== null) ctx.toast("Saved a password-protected copy.");
    },
  },
  {
    id: "unprotect",
    label: "Remove password",
    group: "Protect & sign",
    icon: ICON.unlock,
    hint: "Save an unencrypted copy",
    available: (ctx) => ctx.info().encrypted,
    async run(ctx) {
      const size = await ctx.saveCopy({ encryption: { mode: "remove" } }, `${baseName(ctx.fileName())}-unlocked.pdf`, true);
      if (size !== null) ctx.toast("Saved a copy without a password.");
    },
  },
  {
    id: "properties",
    label: "Document properties",
    group: "File",
    icon: ICON.info,
    hint: "Title, author, subject, keywords",
    async run(ctx) {
      const m = ctx.info().metadata;
      const v = await openForm({
        title: "Document properties",
        description: "These appear in other PDF apps and in search engines.",
        fields: [
          { kind: "text", key: "title", label: "Title", value: m.title },
          { kind: "text", key: "author", label: "Author", value: m.author },
          { kind: "text", key: "subject", label: "Subject", value: m.subject },
          { kind: "text", key: "keywords", label: "Keywords", value: m.keywords, hint: "Separate with commas." },
          { kind: "note", text: `Created with: ${m.creator || "unknown"} · Producer: ${m.producer || "unknown"} · ${ctx.info().pageCount} pages${ctx.fileSize() ? " · " + formatBytes(ctx.fileSize()) : ""}` },
        ],
        submitLabel: "Save properties",
      });
      if (!v) return;
      if (!(await ctx.edit({ op: "metadata", metadata: { title: String(v.title), author: String(v.author), subject: String(v.subject), keywords: String(v.keywords) } }))) return;
      ctx.toast("Properties updated. Save to keep them.");
    },
  },
  {
    id: "convert",
    label: "Convert to Word, Excel…",
    group: "Text & conversion",
    icon: '<path d="M4 4h10l4 4v12H4z"/><path d="M8 13l2 3 2-3M14 4v4h4"/>',
    hint: "Word, Excel, PowerPoint, HTML, Markdown, text",
    async run(ctx) {
      const v = await openForm({
        title: "Convert PDF",
        fields: [
          {
            kind: "select",
            key: "format",
            label: "Convert to",
            value: "docx",
            options: [
              ["docx", "Word document (.docx)"],
              ["xlsx", "Excel workbook (.xlsx)"],
              ["pptx", "PowerPoint (.pptx)"],
              ["html", "Web page (.html)"],
              ["md", "Markdown (.md)"],
              ["txt", "Plain text (.txt)"],
            ],
          },
          pagesField(ctx),
          { kind: "note", text: "" },
        ],
        submitLabel: "Convert",
        onChange: (v, form) => {
          const notes: Record<string, string> = {
            docx: "Keeps paragraphs, headings, bold and italic, colors, simple tables and pictures. Complex layouts (columns, text wrapped around pictures) are simplified.",
            xlsx: "Each page becomes a sheet. Text is placed in rows and columns by position, and numbers become real numbers. Works best on tables.",
            pptx: "Each page becomes a slide showing a picture of the page. It looks exactly like the PDF, but the text isn't editable.",
            html: "One web page with the text of every page.",
            md: "Headings, paragraphs, bold, italic and simple tables.",
            txt: "Just the text.",
          };
          const note = form.querySelector(".form-note");
          if (note) note.textContent = notes[String(v.format)] ?? "";
        },
        validate: validatePages(ctx),
      });
      if (!v) return;
      const pages = pagesFrom(v, ctx);
      const base = baseName(ctx.fileName());
      const fmt = String(v.format);
      const { toDocx, toMarkdown, toPptx, toXlsx } = await import("./convert");
      let blob: Blob;
      if (fmt === "pptx") {
        const sizes = pages.map((p) => ctx.info().pages[p]);
        // Render only the chosen pages, in order.
        const engine = ctx.engine;
        const proxy = { call: (c: "export-images", a: { pages: number[]; dpi: number; format: "png"; quality: number }) => engine.call(c, { ...a, pages: [pages[a.pages[0]]] }) } as unknown as typeof engine;
        blob = await ctx.busy("Making slides…", () => toPptx(proxy, pages.length, sizes, () => {}));
      } else if (fmt === "html" || fmt === "txt") {
        const parts = await ctx.busy("Converting…", () => ctx.engine.call("plain-text", { pages, format: fmt === "html" ? "html" : "text" }));
        blob =
          fmt === "html"
            ? new Blob([`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${base}</title></head><body>${parts.join("\n<hr>\n")}</body></html>`], { type: "text/html" })
            : new Blob([parts.join("\n\f\n")], { type: "text/plain" });
      } else {
        const structure = await ctx.busy("Reading the document…", () => ctx.engine.call("structure", { pages, images: fmt === "docx" }));
        blob = await ctx.busy("Converting…", async () => (fmt === "docx" ? toDocx(structure) : fmt === "xlsx" ? toXlsx(structure) : new Blob([toMarkdown(structure)], { type: "text/markdown" })));
      }
      downloadFiles([{ name: `${base}.${fmt}`, data: new Uint8Array(await blob.arrayBuffer()), type: blob.type }], "");
    },
  },
  {
    id: "pdfa",
    label: "Save as PDF/A",
    group: "Text & conversion",
    icon: '<path d="M6 3h9l4 4v14H6z"/><path d="M9 14l2 2 4-4"/>',
    hint: "Archival PDF for long-term storage",
    async run(ctx) {
      const v = await openForm({
        title: "Save as PDF/A-2b",
        description: "PDF/A is the archiving standard many courts, governments and records offices require. ScottPDF embeds standard fonts, adds a color profile and PDF/A metadata, makes markup printable, and removes scripts, attachments and encryption.",
        fields: [
          { kind: "note", tone: "warn", text: "This is a best-effort conversion. Fonts that aren't embedded and can't be replaced are listed afterwards. If you must prove compliance, check the file with a validator such as veraPDF (free)." },
        ],
        submitLabel: "Convert & save",
      });
      if (!v) return;
      const info = (await ctx.edit({ op: "pdfa" })) as { report?: { fixed: string[]; problems: string[] } } | null;
      if (!info?.report) return;
      const size = await ctx.saveCopy({ encryption: { mode: "remove" } }, `${baseName(ctx.fileName())}-PDFA.pdf`, false);
      if (size === null) return;
      const r = info.report;
      await openForm({
        title: r.problems.length ? "Saved, with issues to check" : "Saved as PDF/A-2b",
        description: [...r.fixed.map((f) => `✓ ${f}`), ...r.problems.map((p) => `⚠ ${p}`)].join("\n"),
        fields: [],
        submitLabel: "OK",
      });
    },
  },
  {
    id: "export-images",
    label: "Export as images",
    group: "Text & conversion",
    icon: ICON.image,
    hint: "Save pages as PNG or JPEG",
    async run(ctx) {
      const v = await openForm({
        title: "Export pages as images",
        fields: [
          { kind: "row", fields: [
            { kind: "select", key: "format", label: "Format", value: "png", options: [["png", "PNG (sharp, larger)"], ["jpeg", "JPEG (smaller)"]] },
            { kind: "select", key: "dpi", label: "Resolution", value: "150", options: [["72", "72 dpi (screen)"], ["150", "150 dpi"], ["300", "300 dpi (print)"], ["600", "600 dpi"]] },
          ] },
          { kind: "range", key: "quality", label: "JPEG quality", value: 85, min: 30, max: 100, step: 5, format: (n) => `${n}` },
          pagesField(ctx),
        ],
        submitLabel: "Export",
        onChange: (v, form) => showField(form, "quality", v.format === "jpeg"),
        validate: validatePages(ctx),
      });
      if (!v) return;
      const pages = pagesFrom(v, ctx);
      const format = v.format as "png" | "jpeg";
      const base = baseName(ctx.fileName());
      const ext = format === "png" ? "png" : "jpg";
      const files: { name: string; data: Uint8Array; type: string }[] = [];
      await ctx.busy(`Exporting ${pages.length} page${pages.length === 1 ? "" : "s"}…`, async () => {
        // A few pages at a time keeps memory in check on big documents.
        for (let i = 0; i < pages.length; i += 8) {
          const chunk = pages.slice(i, i + 8);
          const out = await ctx.engine.call("export-images", { pages: chunk, dpi: Number(v.dpi), format, quality: Number(v.quality) });
          out.forEach((buf, k) => files.push({ name: `${base}-page-${String(chunk[k] + 1).padStart(String(ctx.info().pageCount).length, "0")}.${ext}`, data: new Uint8Array(buf), type: `image/${format}` }));
        }
      });
      downloadFiles(files, `${base}-images.zip`);
    },
  },
];

export async function extractPages(ctx: ToolContext, pages: number[]): Promise<void> {
  const [data] = await ctx.busy("Extracting pages…", () => ctx.engine.call("extract", { groups: [pages] }));
  downloadFiles([{ name: `${baseName(ctx.fileName())} (pages ${formatRanges(pages)}).pdf`, data: new Uint8Array(data), type: "application/pdf" }], "pages.zip");
}

/** Fill the Tools menu. */
/** Run a tool by its id (e.g. from the Organize right-click menu). */
export async function runTool(id: string, ctx: ToolContext): Promise<void> {
  const tool = TOOLS.find((t) => t.id === id);
  if (tool && (!tool.available || tool.available(ctx))) await tool.run(ctx);
}

export interface Progress {
  /** Aborted when the person clicks Stop. */
  signal: AbortSignal;
  update(done: number, total: number, detail?: string): void;
  close(): void;
}

/** The order groups appear in the Pages & file menu, each with its icon (its colour is in styles.css). */
const GROUPS: [name: string, slug: string, icon: string][] = [
  ["Pages", "pages", '<path d="M6 3h9l4 4v14H6zM15 3v4h4"/>'],
  ["Add to pages", "add", '<path d="M6 3h9l4 4v14H6zM9 16h7M9 12h4"/>'],
  ["Drawings & takeoff", "drawings", '<path d="M3 21h18M5 21V8l7-5 7 5v13M9 21v-6h6v6"/>'],
  ["Review & compare", "review", '<path d="M3 5h8v14H3zM13 5h8v14h-8z"/>'],
  ["Text & conversion", "text", '<path d="M4 7V4h16v3M12 4v16M9 20h6"/>'],
  ["Forms", "forms", '<path d="M4 5h16v14H4zM7 9h10M7 13h6"/>'],
  ["Protect & sign", "protect", '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>'],
  ["File", "file", '<path d="M3 6h6l2 2h10v11H3z"/>'],
];

const RECENT_KEY = "scottpdf.recentTools";

function recentTools(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function rememberTool(id: string): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recentTools().filter((x) => x !== id)].slice(0, 3)));
  } catch {
    /* storage unavailable */
  }
}

/**
 * Fill the Pages & file menu: one wide box with every tool in view, in coloured
 * group cards (names only; hover for what each does), with a filter and the
 * tools used last along the top.
 */
export function buildToolsMenu(menu: HTMLElement, ctx: ToolContext, onPick: (tool: Tool) => void): void {
  menu.replaceChildren();
  const pick = (tool: Tool) => {
    rememberTool(tool.id);
    onPick(tool);
  };
  const tools = TOOLS.filter((t) => !t.available || t.available(ctx));
  const item = (tool: Tool, cls: string) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `menu-item ${cls}`;
    b.setAttribute("role", "menuitem");
    b.title = tool.hint;
    b.textContent = tool.label;
    b.setAttribute("aria-description", tool.hint);
    b.addEventListener("click", () => pick(tool));
    return b;
  };

  // Top: the filter, then the tools used last.
  const top = document.createElement("div");
  top.className = "tools-top";
  const find = document.createElement("input");
  find.type = "search";
  find.className = "menu-find";
  find.placeholder = "Find a tool…";
  find.setAttribute("aria-label", "Find a tool");
  find.autocomplete = "off";
  const recent = document.createElement("div");
  recent.className = "tools-recent";
  const used = recentTools()
    .map((id) => tools.find((t) => t.id === id))
    .filter((t): t is Tool => !!t);
  if (used.length) {
    const label = document.createElement("span");
    label.textContent = "Recent";
    recent.append(label, ...used.map((t) => item(t, "recent-chip")));
  }
  top.append(find, recent);
  menu.append(top);

  // The groups, as cards.
  const grid = document.createElement("div");
  grid.className = "tools-grid";
  const sections: { card: HTMLElement; items: { el: HTMLElement; text: string }[] }[] = [];
  const known = new Set(GROUPS.map(([name]) => name));
  const groups = [...GROUPS, ...[...new Set(tools.map((t) => t.group))].filter((g) => !known.has(g)).map((g): [string, string, string] => [g, "file", ""])];
  for (const [name, slug, icon] of groups) {
    const list = tools.filter((t) => t.group === name);
    if (!list.length) continue;
    const card = document.createElement("section");
    card.className = "tools-group";
    card.dataset.group = slug;
    card.setAttribute("aria-label", name);
    const head = document.createElement("div");
    head.className = "menu-heading";
    head.innerHTML = `<span class="tools-group-icon"><svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg></span><span></span>`;
    head.lastElementChild!.textContent = name;
    card.append(head);
    const items = list.map((t) => {
      const el = item(t, "tools-item");
      card.append(el);
      return { el, text: `${t.label} ${t.hint} ${t.group}`.toLowerCase() };
    });
    grid.append(card);
    sections.push({ card, items });
  }
  menu.append(grid);
  const empty = document.createElement("p");
  empty.className = "menu-empty";
  empty.textContent = "No tool matches that.";
  empty.hidden = true;
  menu.append(empty);

  find.addEventListener("input", () => {
    const words = find.value.toLowerCase().split(/\s+/).filter(Boolean);
    recent.hidden = words.length > 0;
    let any = false;
    for (const s of sections) {
      let shown = 0;
      for (const it of s.items) {
        const ok = words.every((w) => it.text.includes(w));
        it.el.hidden = !ok;
        if (ok) shown++;
      }
      s.card.hidden = !shown;
      any ||= shown > 0;
    }
    empty.hidden = any;
  });
  find.addEventListener("keydown", (e) => {
    const first = menu.querySelector<HTMLElement>(".tools-grid .menu-item:not([hidden])");
    if (e.key === "Enter" && first) {
      e.preventDefault();
      first.click();
    } else if (e.key === "ArrowDown" && first) {
      e.preventDefault();
      e.stopPropagation();
      first.focus();
    }
  });
}

/** Read form answers from JSON ({name: value}), CSV (header row + value row) or XFDF. */
function parseFormData(text: string, name: string): Record<string, string> {
  const t = text.replace(/^\ufeff/, "").trim();
  if (/\.json$/i.test(name) || t.startsWith("{")) {
    const obj = JSON.parse(t) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, typeof v === "boolean" ? (v ? "Yes" : "Off") : String(v ?? "")]));
  }
  if (/\.(xfdf|xml)$/i.test(name) || t.startsWith("<")) {
    const doc = new DOMParser().parseFromString(t, "application/xml");
    const out: Record<string, string> = {};
    const walk = (el: Element, prefix: string) => {
      for (const f of Array.from(el.children).filter((c) => c.localName === "field")) {
        const full = prefix + (f.getAttribute("name") ?? "");
        const value = Array.from(f.children).find((c) => c.localName === "value");
        if (value) out[full] = value.textContent ?? "";
        walk(f, full + ".");
      }
    };
    const fields = doc.getElementsByTagName("fields")[0];
    if (fields) walk(fields, "");
    return out;
  }
  const rows = parseCsv(t);
  if (rows.length < 2) throw new Error("The CSV needs a header row of field names and a row of values.");
  return Object.fromEntries(rows[0].map((h, i) => [h, rows[1][i] ?? ""]));
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [[]];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      rows[rows.length - 1].push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      rows[rows.length - 1].push(cell);
      cell = "";
      rows.push([]);
    } else cell += c;
  }
  rows[rows.length - 1].push(cell);
  return rows.filter((r) => r.some((c) => c !== ""));
}
