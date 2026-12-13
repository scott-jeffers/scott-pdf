// Measurement label options: what a label shows and how its numbers are written, per
// measurement and as each tool's defaults (remembered between sessions).

import { openForm, showField, type Field, type FormValues } from "./dialog";
import { DEFAULT_FORMAT, areaUnitName, type LabelFormat } from "./engine/measurefmt";
import { LABEL_CHOICES, buildTemplate, parseTemplate } from "./engine/measurelabel";

const KEY = "scottpdf.measureLabels";

export interface LabelSettings {
  template: string;
  format: LabelFormat;
}

/** Kinds of measurement with labels, and what to call them in a sentence. */
export const KIND_NAMES: Record<string, string> = {
  distance: "distance",
  perimeter: "perimeter",
  area: "area",
  volume: "volume",
  angle: "angle",
  radius: "radius",
  diameter: "diameter",
  arc: "arc length",
};

/** The kind of measurement a tool makes, if it makes one with a label. */
export function kindOfTool(tool: string): string | null {
  if (tool === "m-fill") return "area";
  const k = tool.startsWith("m-") ? tool.slice(2) : "";
  return k in KIND_NAMES ? k : null;
}

function readAll(): Record<string, Partial<LabelSettings>> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, Partial<LabelSettings>>;
  } catch {
    return {};
  }
}

/** The settings new measurements of this kind get. */
export function labelDefaults(kind: string): LabelSettings {
  const saved = readAll()[kind] ?? {};
  return { template: saved.template ?? "{value}", format: { ...DEFAULT_FORMAT, ...saved.format } };
}

export function saveLabelDefaults(kind: string, s: LabelSettings): void {
  const all = readAll();
  all[kind] = s;
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* storage unavailable */
  }
}

const SIZES = [6, 7, 8, 9, 10, 12, 14, 18, 24];

/** The units a label can be written in (one list: the unit and, for feet and inches, the style). */
export const UNITS: [string, string, { unit?: string; lengths: LabelFormat["lengths"] }][] = [
  ["ft-in", `Feet and inches (5' 8 1/2")`, { unit: "ft", lengths: "ft-in" }],
  ["ft", "Decimal feet (5.71')", { unit: "ft", lengths: "decimal" }],
  ["in-frac", `Inches and fractions (8 1/2")`, { unit: "in", lengths: "ft-in" }],
  ["in", `Decimal inches (8.50")`, { unit: "in", lengths: "decimal" }],
  ["yd", "Yards (1.90 yd)", { unit: "yd", lengths: "decimal" }],
  ["m", "Metres (1.74 m)", { unit: "m", lengths: "decimal" }],
  ["cm", "Centimetres (174 cm)", { unit: "cm", lengths: "decimal" }],
  ["mm", "Millimetres (1,740 mm)", { unit: "mm", lengths: "decimal" }],
];

/** What "Same as the scale" writes, for a scale in this unit. */
const SAME_AS: Record<string, string> = { ft: "feet and inches", in: "inches and fractions", yd: "yards", m: "metres", cm: "centimetres", mm: "millimetres", km: "kilometres", mi: "miles" };

/** The Units list's choice for a format on a scale in `unit`. */
function unitsChoice(f: LabelFormat, unit: string): string {
  const u = f.unit || unit;
  const imperial = u === "ft" || u === "in";
  if (!f.unit || f.unit === unit) return imperial && f.lengths === "decimal" ? u : "";
  if (imperial) return f.lengths === "ft-in" ? (u === "ft" ? "ft-in" : "in-frac") : u;
  return UNITS.some(([id]) => id === u) ? u : "";
}

/** A Units choice as the format's unit and length style. */
export function unitsOf(choice: string): { unit?: string; lengths: LabelFormat["lengths"] } {
  return UNITS.find(([id]) => id === choice)?.[2] ?? { unit: undefined, lengths: "ft-in" };
}

export const EXTRA_AREAS: [LabelFormat["areaUnit"], string][] = [["sqyd", "sq yd"], ["ac", "Acres (ac)"], ["ha", "Hectares (ha)"]];

/**
 * The label options dialog. `preview` writes the label for the settings being chosen.
 * With `defaultsFor` unset it's for one measurement and offers to make its settings the
 * tool's defaults; with it, it sets those defaults.
 */
export async function labelDialog(opts: {
  kind: string;
  /** The page's (or viewport's) unit, e.g. ft. */
  unit: string;
  settings: LabelSettings;
  title: string;
  description?: string;
  preview: (s: LabelSettings) => string;
  forDefaults: boolean;
  submitLabel?: string;
}): Promise<(LabelSettings & { makeDefault: boolean }) | null> {
  const { kind, unit } = opts;
  const f = opts.settings.format;
  const parsed = parseTemplate(kind, opts.settings.template);
  const choices = LABEL_CHOICES[kind] ?? LABEL_CHOICES.distance;
  const isArea = kind === "area" || kind === "volume";
  const usesLengths = kind !== "angle";
  const fields: Field[] = [
    { kind: "select", key: "show", label: "Show", value: parsed.show, options: [...choices.map(([id, name]) => [id, name] as [string, string]), ["custom", "Custom text…"]] },
    { kind: "text", key: "name", label: "Name above it (optional)", value: parsed.name, placeholder: isArea ? "e.g. Kitchen" : "e.g. North wall" },
    {
      kind: "textarea",
      key: "custom",
      label: "Label text",
      value: opts.settings.template,
      rows: 3,
      hint: isArea
        ? "Use {value} for the " + (kind === "volume" ? "volume" : "area") + ", {perimeter}" + (kind === "volume" ? ", {area} and {depth}" : "") + ". New lines stack. They stay up to date."
        : "Use {value} for the measurement. New lines stack. It stays up to date.",
    },
    {
      kind: "row",
      fields: [
        ...(usesLengths ? [{ kind: "select", key: "units", label: "Units", value: unitsChoice(f, unit), options: [["", `Same as the scale (${SAME_AS[unit] ?? unit})`], ...UNITS.map(([id, name]) => [id, name] as [string, string])] } as Field] : []),
        ...(usesLengths ? [{ kind: "select", key: "frac", label: "Round to", value: String(f.frac), options: [["1", '1"'], ["2", '1/2"'], ["4", '1/4"'], ["8", '1/8"'], ["16", '1/16"']] } as Field] : []),
      ],
    },
    {
      kind: "row",
      fields: [
        {
          kind: "select",
          key: "decimals",
          label: "Decimal places",
          value: String(f.decimals),
          options: kind === "angle" ? [["0", "None (90°)"], ["1", "1 place (90.0°)"]] : [["0", "None (1,235)"], ["1", "1 place (1,234.6)"], ["2", "2 places (1,234.57)"], ["3", "3 places (1,234.568)"]],
          hint: kind === "angle" ? undefined : "Values under 10 keep two digits, so 1.49 shows as 1.5, not 1.",
        },
        ...(isArea ? [{ kind: "select", key: "areaUnit", label: "Area units", value: f.areaUnit, options: [...(["sq", "abbr", "sup"] as const).map((s) => [s, areaUnitName(unit, s)] as [string, string]), ...EXTRA_AREAS] } as Field] : []),
      ],
    },
    ...(kind === "distance"
      ? []
      : ([
          {
            kind: "row",
            fields: [
              { kind: "select", key: "size", label: "Text size", value: String(f.size), options: (SIZES.includes(f.size) ? SIZES : [...SIZES, f.size].sort((a, b) => a - b)).map((s) => [String(s), `${s} pt`]) },
              ...(isArea ? [{ kind: "checkbox", key: "fit", label: "Shrink to fit inside the shape", value: f.fit } as Field] : []),
            ],
          },
        ] as Field[])),
    { kind: "note", text: "" },
    ...(opts.forDefaults ? [] : [{ kind: "checkbox", key: "makeDefault", label: `Use these settings for new ${KIND_NAMES[kind] ?? kind} measurements`, value: false } as Field]),
  ];
  const settingsOf = (v: FormValues): LabelSettings => ({
    template: buildTemplate(kind, String(v.show), String(v.name ?? ""), String(v.custom ?? "")),
    format: {
      ...(v.units !== undefined ? unitsOf(String(v.units)) : { unit: f.unit, lengths: f.lengths }),
      frac: v.frac !== undefined ? Number(v.frac) : f.frac,
      decimals: Number(v.decimals),
      areaUnit: (v.areaUnit as LabelFormat["areaUnit"]) ?? f.areaUnit,
      size: v.size !== undefined ? Number(v.size) : f.size,
      fit: v.fit !== undefined ? !!v.fit : f.fit,
    },
  });
  let lastShow = parsed.show;
  const v = await openForm({
    title: opts.title,
    description: opts.description,
    fields,
    submitLabel: opts.submitLabel ?? "Save",
    onChange: (v, form) => {
      const custom = v.show === "custom";
      // Switching to custom text starts from what the label shows now.
      if (custom && lastShow !== "custom") {
        const ta = form.querySelector<HTMLTextAreaElement>('[data-key="custom"]');
        if (ta) ta.value = buildTemplate(kind, lastShow, String(v.name ?? ""), "");
        v.custom = ta?.value ?? "";
      }
      lastShow = String(v.show);
      showField(form, "name", !custom);
      showField(form, "custom", custom);
      // What the choices say follows the units the label is written in.
      const chosen = v.units !== undefined ? unitsOf(String(v.units)) : { unit: f.unit, lengths: f.lengths };
      const shown = chosen.unit || unit;
      const fractions = (shown === "ft" || shown === "in") && chosen.lengths === "ft-in";
      const areaUnits = form.querySelector<HTMLSelectElement>('[data-key="areaUnit"]');
      if (areaUnits) {
        const names = [...areaUnits.options].map((o) => (o.value in { sq: 1, abbr: 1, sup: 1 } ? areaUnitName(shown, o.value as LabelFormat["areaUnit"]) : o.textContent ?? ""));
        [...areaUnits.options].forEach((o, i) => {
          o.textContent = names[i];
          // The same name twice (m² and m², or sq yd on a drawing in yards): offer it once.
          o.hidden = names.indexOf(names[i]) !== i;
        });
        if (areaUnits.selectedOptions[0]?.hidden) areaUnits.value = "sq";
      }
      showField(form, "frac", usesLengths && fractions);
      // Decimal places matter for areas, angles and decimal lengths.
      showField(form, "decimals", isArea || kind === "angle" || !fractions);
      const note = form.querySelector<HTMLElement>(".form-note");
      if (note) {
        note.style.whiteSpace = "pre-line";
        note.textContent = `Label: ${opts.preview(settingsOf(v))}`;
      }
    },
    validate: (v) => (v.show === "custom" && !String(v.custom).trim() ? "Type the label text, or pick what it shows." : null),
  });
  if (!v) return null;
  return { ...settingsOf(v), makeDefault: !!v.makeDefault };
}
