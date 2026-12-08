// Measurement: drawing scales, and lengths and areas in real-world units.

import type { PageScale, Pt } from "./engine/protocol";
import { openForm, showField } from "./dialog";

/** Scale presets: [label, real units per paper inch, unit]. */
const PRESETS: [string, number, string][] = [
  ['1/16" = 1\'-0"', 16, "ft"],
  ['1/8" = 1\'-0"', 8, "ft"],
  ['3/16" = 1\'-0"', 16 / 3, "ft"],
  ['1/4" = 1\'-0"', 4, "ft"],
  ['3/8" = 1\'-0"', 8 / 3, "ft"],
  ['1/2" = 1\'-0"', 2, "ft"],
  ['3/4" = 1\'-0"', 4 / 3, "ft"],
  ['1" = 1\'-0"', 1, "ft"],
  ['3" = 1\'-0"', 1 / 3, "ft"],
  ['1" = 10\'', 10, "ft"],
  ['1" = 20\'', 20, "ft"],
  ['1" = 30\'', 30, "ft"],
  ['1" = 40\'', 40, "ft"],
  ['1" = 50\'', 50, "ft"],
  ['1" = 100\'', 100, "ft"],
  ["1:1 (full size, inches)", 1, "in"],
  ["1:20", 20 * 0.0254, "m"],
  ["1:50", 50 * 0.0254, "m"],
  ["1:100", 100 * 0.0254, "m"],
  ["1:200", 200 * 0.0254, "m"],
  ["1:500", 500 * 0.0254, "m"],
  ["1:1000", 1000 * 0.0254, "m"],
];

const UNIT_LABEL: Record<string, string> = { ft: "feet", in: "inches", yd: "yards", mi: "miles", m: "metres", cm: "centimetres", mm: "millimetres", km: "kilometres" };

/** Points per paper unit. */
const PAPER: Record<string, number> = { in: 72, mm: 72 / 25.4, cm: 72 / 2.54, pt: 1 };
const PAPER_LABEL: Record<string, string> = { in: "inches", mm: "millimetres", cm: "centimetres", pt: "points" };

const trim = (n: number) => String(Number(n.toFixed(6)));

/** A readable label for a custom scale, e.g. 1" = 20' or 1:75. */
function customLabel(paper: number, paperUnit: string, real: number, realUnit: string): string {
  // Same kind of unit on both sides: show as a ratio.
  const metric: Record<string, number> = { mm: 1, cm: 10, m: 1000, km: 1e6 };
  if (paperUnit in metric && realUnit in metric) return `1:${trim((real * metric[realUnit]) / (paper * metric[paperUnit]))}`;
  const p = paperUnit === "in" ? `${trim(paper)}"` : `${trim(paper)} ${paperUnit}`;
  const r = realUnit === "ft" ? `${trim(real)}'` : realUnit === "in" ? `${trim(real)}"` : `${trim(real)} ${realUnit}`;
  return `${p} = ${r}`;
}

/** Paper with no scale set measures in inches at full size. */
export const DEFAULT_SCALE: PageScale = { unitsPerPoint: 1 / 72, unit: "in", label: "Full size (no scale set)" };

export function length(pts: Pt[], closed = false): number {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  if (closed && pts.length > 2) d += Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]);
  return d;
}

export function area(pts: Pt[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

export function formatLength(points: number, scale: PageScale): string {
  const v = points * scale.unitsPerPoint;
  if (scale.unit === "ft") {
    // Feet and inches to the nearest 1/8".
    let totalEighths = Math.round(v * 12 * 8);
    const feet = Math.floor(totalEighths / 96);
    totalEighths -= feet * 96;
    const inches = Math.floor(totalEighths / 8);
    let frac = totalEighths % 8;
    let den = 8;
    while (frac && frac % 2 === 0) {
      frac /= 2;
      den /= 2;
    }
    const inch = `${inches}${frac ? ` ${frac}/${den}` : ""}"`;
    return feet ? `${feet}' ${inch}` : inch;
  }
  if (scale.unit === "in") return `${v.toFixed(2)}"`;
  return `${v.toFixed(v < 10 ? 3 : 2)} ${scale.unit}`;
}

export function formatArea(points2: number, scale: PageScale): string {
  const v = points2 * scale.unitsPerPoint * scale.unitsPerPoint;
  const unit = scale.unit === "ft" ? "sq ft" : scale.unit === "in" ? "sq in" : `${scale.unit}²`;
  return `${v.toLocaleString(undefined, { maximumFractionDigits: v < 100 ? 2 : 1 })} ${unit}`;
}

/** Choose a scale from presets or by a known length. Returns null if cancelled. */
export async function chooseScale(
  current: PageScale | null,
  measuredPoints: number | null,
): Promise<{ scale: PageScale | null; allPages: boolean } | null> {
  const known = measuredPoints !== null;
  const v = await openForm({
    title: known ? "Calibrate from a known length" : "Set drawing scale",
    description: known
      ? "Enter the real length of the line you drew. Measurements on these pages will use it."
      : `Current: ${current?.label ?? "none (measures in inches at full size)"}. Tip: for drawings without a printed scale, choose “Calibrate” in the Markup tools and draw over a known dimension.`,
    fields: known
      ? [
          { kind: "row", fields: [
            { kind: "number", key: "len", label: "Real length", value: 10, min: 0.0001, step: 0.01 },
            { kind: "select", key: "unit", label: "Units", value: "ft", options: Object.entries(UNIT_LABEL) },
          ] },
          { kind: "checkbox", key: "all", label: "Use for all pages", value: true },
        ]
      : [
          { kind: "select", key: "preset", label: "Scale", value: current ? "keep" : "1/4\" = 1'-0\"", options: [...(current ? [["keep", current.label] as [string, string]] : []), ["custom", "Custom scale…"], ...PRESETS.map(([l]) => [l, l] as [string, string]), ["none", "No scale (full size)"]] },
          { kind: "note", text: "Custom: how much real distance one length on the paper stands for, e.g. 1 in = 20 ft, or 1 mm = 75 mm for 1:75." },
          { kind: "row", fields: [
            { kind: "number", key: "paper", label: "On paper", value: 1, min: 0.0001, step: 0.01 },
            { kind: "select", key: "paperUnit", label: "Paper units", value: "in", options: Object.entries(PAPER_LABEL) },
          ] },
          { kind: "row", fields: [
            { kind: "number", key: "real", label: "Equals in reality", value: 20, min: 0.0001, step: 0.01 },
            { kind: "select", key: "realUnit", label: "Real units", value: "ft", options: Object.entries(UNIT_LABEL) },
          ] },
          { kind: "checkbox", key: "all", label: "Use for all pages", value: true },
        ],
    submitLabel: "Set scale",
    onChange: (v, form) => {
      if (known) return showField(form, "unit", true);
      const custom = v.preset === "custom";
      for (const k of ["paper", "paperUnit", "real", "realUnit"]) showField(form, k, custom);
      form.querySelector<HTMLElement>(".form-note")!.hidden = !custom;
    },
    validate: (v) => (!known && v.preset === "custom" && !(Number(v.paper) > 0 && Number(v.real) > 0) ? "Enter lengths greater than zero." : null),
  });
  if (!v) return null;
  if (known) {
    const unit = String(v.unit);
    const len = Number(v.len);
    const scale: PageScale = { unitsPerPoint: len / measuredPoints!, unit, label: `Calibrated: ${measuredPoints!.toFixed(1)} pt = ${len} ${unit}` };
    return { scale, allPages: !!v.all };
  }
  if (v.preset === "keep") return { scale: current, allPages: !!v.all };
  if (v.preset === "custom") {
    const paper = Number(v.paper);
    const real = Number(v.real);
    const pu = String(v.paperUnit);
    const ru = String(v.realUnit);
    return { scale: { unitsPerPoint: real / (paper * PAPER[pu]), unit: ru, label: customLabel(paper, pu, real, ru) }, allPages: !!v.all };
  }
  if (v.preset === "none") return { scale: null, allPages: !!v.all };
  const p = PRESETS.find(([l]) => l === v.preset)!;
  return { scale: { unitsPerPoint: p[1] / 72, unit: p[2], label: p[0] }, allPages: !!v.all };
}
