// Measurement maths and labels, shared by the page and the engine (which
// recalculates labels when a scale changes).

import type { PageScale, Pt } from "./protocol";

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

/**
 * How a measurement's numbers are written. Stored with each measurement (so a label
 * recalculates the same way) and remembered per tool for new ones.
 */
export interface LabelFormat {
  /** Lengths in feet (and inches): feet-inches (5' 8 1/2") or decimals (5.71'). */
  lengths: "ft-in" | "decimal";
  /** Feet-inches round to 1/n of an inch: 1, 2, 4, 8 or 16. */
  frac: number;
  /** Decimal places for decimal lengths, areas, volumes and angles. */
  decimals: number;
  /** How areas are written: in the length unit squared as "sq" (sq ft), "abbr" (SF) or "sup" (ft²); or in square yards, acres or hectares. */
  areaUnit: "sq" | "abbr" | "sup" | "sqyd" | "ac" | "ha";
  /** The units to write it in ("" or missing: the scale's own), e.g. m on a drawing scaled in feet. */
  unit?: string;
  /** Text size of the label on the page, in points. */
  size: number;
  /** Shrink an area's label so it fits inside the shape. */
  fit: boolean;
}

export const DEFAULT_FORMAT: LabelFormat = { lengths: "ft-in", frac: 8, decimals: 2, areaUnit: "sq", size: 10, fit: true };

/** A stored format, filled in from the defaults (null if there is none: an older measurement). */
export function readFormat(json: string | null | undefined): LabelFormat | null {
  if (!json) return null;
  try {
    const f = JSON.parse(json) as Partial<LabelFormat>;
    return { ...DEFAULT_FORMAT, ...f };
  } catch {
    return null;
  }
}

const fixed = (v: number, d: number) => v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

/**
 * A number to `d` decimal places, but never so few that a small value loses its meaning:
 * under 10 it keeps two significant digits (1.49 with no decimals is 1.5, not 1).
 */
export function readable(v: number, d: number): string {
  const a = Math.abs(v);
  const need = a > 0 && a < 10 ? Math.min(3, 1 - Math.floor(Math.log10(a))) : 0;
  return fixed(v, Math.max(d, need));
}

/** The scale as the format writes it: in the format's units, if it names some. */
export function shownScale(scale: PageScale, fmt?: LabelFormat | null): PageScale {
  const to = fmt?.unit;
  if (!to || to === scale.unit || !(to in UNIT_FEET) || !(scale.unit in UNIT_FEET)) return scale;
  return { ...scale, unit: to, unitsPerPoint: (scale.unitsPerPoint * UNIT_FEET[scale.unit]) / UNIT_FEET[to] };
}

/** Inches to the nearest 1/den, written as 8 1/2". */
function feetInches(feetValue: number, den: number, withFeet: boolean): string {
  let total = Math.round(feetValue * 12 * den);
  const feet = withFeet ? Math.floor(total / (12 * den)) : 0;
  total -= feet * 12 * den;
  const inches = Math.floor(total / den);
  let frac = total % den;
  let d = den;
  while (frac && frac % 2 === 0) {
    frac /= 2;
    d /= 2;
  }
  const inch = `${inches}${frac ? ` ${frac}/${d}` : ""}"`;
  return feet ? `${feet}' ${inch}` : inch;
}

export function formatLength(points: number, pageScale: PageScale, fmt?: LabelFormat | null): string {
  const scale = shownScale(pageScale, fmt);
  const v = points * scale.unitsPerPoint;
  if (!fmt) {
    // How measurements made before label options were written.
    if (scale.unit === "ft") return feetInches(v, 8, true);
    if (scale.unit === "in") return `${v.toFixed(2)}"`;
    return `${v.toFixed(v < 10 ? 3 : 2)} ${scale.unit}`;
  }
  if (scale.unit === "ft") return fmt.lengths === "ft-in" ? feetInches(v, fmt.frac, true) : `${readable(v, fmt.decimals)}'`;
  if (scale.unit === "in") return fmt.lengths === "ft-in" ? feetInches(v / 12, fmt.frac, false) : `${readable(v, fmt.decimals)}"`;
  return `${readable(v, fmt.decimals)} ${scale.unit}`;
}

/** The unit an area is written in: sq ft, SF or ft². */
/** Areas in their own units, in square feet. */
const AREA_SQFT: Record<string, number> = { sqyd: 9, ac: 43560, ha: 10000 / (0.3048 * 0.3048) };
const AREA_NAMES: Record<string, string> = { sqyd: "sq yd", ac: "ac", ha: "ha" };

export function areaUnitName(unit: string, style: LabelFormat["areaUnit"] = "sq"): string {
  if (style in AREA_NAMES) return AREA_NAMES[style];
  if (style === "sup") return `${unit}²`;
  if (style === "abbr" && (unit === "ft" || unit === "yd")) return unit === "ft" ? "SF" : "SY";
  return unit === "ft" || unit === "in" || unit === "yd" ? `sq ${unit}` : `${unit}²`;
}

export function formatArea(points2: number, pageScale: PageScale, fmt?: LabelFormat | null): string {
  const scale = shownScale(pageScale, fmt);
  const v = points2 * scale.unitsPerPoint * scale.unitsPerPoint;
  if (!fmt) {
    const unit = scale.unit === "ft" ? "sq ft" : scale.unit === "in" ? "sq in" : `${scale.unit}²`;
    return `${v.toLocaleString(undefined, { maximumFractionDigits: v < 100 ? 2 : 1 })} ${unit}`;
  }
  if (fmt.areaUnit in AREA_SQFT && scale.unit in UNIT_FEET) {
    const sqft = v * UNIT_FEET[scale.unit] * UNIT_FEET[scale.unit];
    return `${readable(sqft / AREA_SQFT[fmt.areaUnit], fmt.decimals)} ${AREA_NAMES[fmt.areaUnit]}`;
  }
  return `${readable(v, fmt.decimals)} ${areaUnitName(scale.unit, fmt.areaUnit)}`;
}

/** The raw value in real units (square units for areas). */
export function measureValue(kind: string, pts: Pt[], scale: PageScale): number {
  const u = scale.unitsPerPoint;
  return kind === "area" ? area(pts) * u * u : length(pts) * u;
}

export const unitOf = (kind: string, scale: PageScale) => (kind === "area" ? (scale.unit === "ft" ? "sq ft" : scale.unit === "in" ? "sq in" : `sq ${scale.unit}`) : scale.unit);

// ---- Every kind of measurement ------------------------------------------------------

export type MeasureKind = "distance" | "perimeter" | "area" | "volume" | "count" | "angle" | "radius" | "diameter" | "arc";

export interface MeasureExtras {
  /** Depth in the scale's units (makes an area a volume). */
  depth?: number;
  /** Slope factor ≥ 1 (lengths and areas along a pitched surface), and how it was written ("6:12"). */
  slope?: number;
  slopeText?: string;
  /** Holes cut out of an area, in the same space as the points. */
  holes?: Pt[][];
}

/** Length units in feet, for converting depths and typed lengths. */
export const UNIT_FEET: Record<string, number> = { in: 1 / 12, ft: 1, yd: 3, mi: 5280, mm: 1 / 304.8, cm: 1 / 30.48, m: 1 / 0.3048, km: 1000 / 0.3048 };

function volumeText(cubic: number, unit: string, fmt?: LabelFormat | null): string {
  const n = (v: number) => (fmt ? readable(v, fmt.decimals) : v.toLocaleString(undefined, { maximumFractionDigits: v < 100 ? 2 : 1 }));
  // Imperial volumes read best in cubic yards (concrete, earthwork) with cubic feet alongside.
  if (unit === "ft") return `${n(cubic / 27)} cu yd (${n(cubic)} cu ft)`;
  if (unit === "in") return `${n(cubic)} cu in`;
  if (unit === "yd") return `${n(cubic)} cu yd`;
  return `${n(cubic)} ${unit}³`;
}

function angleAt(a: Pt, v: Pt, c: Pt): number {
  const a1 = Math.atan2(a[1] - v[1], a[0] - v[0]);
  const a2 = Math.atan2(c[1] - v[1], c[0] - v[0]);
  let d = Math.abs(((a2 - a1) * 180) / Math.PI) % 360;
  if (d > 180) d = 360 - d;
  return d;
}

/** What a label can show besides its main value: {perimeter}, {area} and {depth}. */
export type LabelParts = Record<string, string>;

/**
 * Value, unit and label for a measurement's shape on a page with this scale. With a format,
 * `text` is just the main value (an area without its perimeter) and `parts` has the rest;
 * without one, it's the label older measurements had.
 */
export function measureOf(kind: MeasureKind, pts: Pt[], scale: PageScale, x: MeasureExtras = {}, fmt?: LabelFormat | null): { value: number; unit: string; text: string; parts: LabelParts } {
  const slope = x.slope && x.slope > 1 ? x.slope : 1;
  const slopeNote = slope > 1 ? ` @ ${x.slopeText ?? `×${slope.toFixed(3)}`}` : "";
  const u = scale.unitsPerPoint;
  switch (kind) {
    case "count":
      return { value: 1, unit: "items", text: "", parts: {} };
    case "angle": {
      const deg = pts.length >= 3 ? angleAt(pts[0], pts[1], pts[2]) : 0;
      return { value: deg, unit: "°", text: `${fmt ? fixed(deg, Math.min(fmt.decimals, 1)) : deg.toFixed(1)}°`, parts: {} };
    }
    case "radius":
    case "diameter": {
      const r = pts.length >= 2 ? Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]) : 0;
      const len = kind === "radius" ? r : r * 2;
      return { value: len * u, unit: scale.unit, text: `${kind === "radius" ? "R" : "Ø"} ${formatLength(len, scale, fmt)}`, parts: {} };
    }
    case "area":
    case "volume": {
      const net = Math.max(0, area(pts) - (x.holes ?? []).reduce((s, h) => s + area(h), 0)) * slope;
      const perimeter = formatLength(length(pts, true) * slope, scale, fmt);
      const areaText = formatArea(net, scale, fmt);
      if (kind === "volume" && x.depth) {
        const cubic = net * u * u * x.depth;
        const depthText = formatLength(x.depth / u, scale, fmt);
        const value = scale.unit === "ft" ? cubic / 27 : cubic;
        const unit = scale.unit === "ft" ? "cu yd" : `cu ${scale.unit}`;
        const parts = { perimeter, area: areaText, depth: depthText };
        if (!fmt) return { value, unit, text: `${volumeText(cubic, scale.unit)} · ${areaText} × ${depthText}${slopeNote}`, parts };
        // In the label's units; cubic yards on their own for feet (how concrete and earthwork are ordered).
        const shown = shownScale(scale, fmt);
        const k = shown.unitsPerPoint / u;
        const cubicShown = cubic * k * k * k;
        const text = shown.unit === "ft" ? `${readable(cubicShown / 27, fmt.decimals)} cu yd` : volumeText(cubicShown, shown.unit, fmt);
        return { value, unit, text: `${text}${slopeNote}`, parts };
      }
      const parts = { perimeter, area: areaText, depth: "" };
      return { value: net * u * u, unit: unitOf("area", scale), text: fmt ? `${areaText}${slopeNote}` : `${areaText} (perimeter ${perimeter})${slopeNote}`, parts };
    }
    default: {
      // distance, perimeter, arc
      const len = length(pts) * slope;
      return { value: len * u, unit: scale.unit, text: `${formatLength(len, scale, fmt)}${slopeNote}`, parts: {} };
    }
  }
}

/**
 * A length typed while drawing, in points on the page: "25", "25'", "25' 6\"", "6\"",
 * "3.5 m", "1200 mm". Plain numbers use the page's units.
 */
export function parseLength(text: string, scale: PageScale): number | null {
  const t = text.trim().toLowerCase().replace(/[’′]/g, "'").replace(/[”″]/g, '"');
  if (!t) return null;
  const ftIn = t.match(/^(-?\d+(?:\.\d+)?)\s*'\s*(?:-?\s*(\d+(?:\.\d+)?)(?:\s+(\d+)\/(\d+))?\s*"?)?$/);
  let feet: number | null = null;
  if (ftIn) feet = Number(ftIn[1]) + (ftIn[2] ? Number(ftIn[2]) / 12 : 0) + (ftIn[3] ? Number(ftIn[3]) / Number(ftIn[4]) / 12 : 0);
  else {
    const inch = t.match(/^(\d+(?:\.\d+)?)(?:\s+(\d+)\/(\d+))?\s*(?:"|in)$/);
    if (inch) feet = (Number(inch[1]) + (inch[2] ? Number(inch[2]) / Number(inch[3]) : 0)) / 12;
    else {
      const m = t.match(/^(\d+(?:\.\d+)?)\s*(ft|yd|mi|mm|cm|m|km)?$/);
      if (!m) return null;
      feet = Number(m[1]) * UNIT_FEET[m[2] ?? scale.unit];
    }
  }
  if (feet === null || !isFinite(feet) || feet <= 0) return null;
  const inUnits = feet / UNIT_FEET[scale.unit];
  return inUnits / scale.unitsPerPoint;
}

/**
 * A slope typed as rise:run ("6:12"), a percentage ("8%") or an angle ("30°").
 * Returns the factor a flat (plan) length is multiplied by to get the true length.
 */
export function parseSlope(text: string): { factor: number; text: string } | null {
  const t = text.trim().replace(/\s+/g, "");
  if (!t) return null;
  let ratio: number | null = null;
  const rr = t.match(/^(\d+(?:\.\d+)?)[:/](\d+(?:\.\d+)?)$/);
  const pc = t.match(/^(\d+(?:\.\d+)?)%$/);
  const dg = t.match(/^(\d+(?:\.\d+)?)(?:°|deg|d)$/i);
  if (rr && Number(rr[2]) > 0) ratio = Number(rr[1]) / Number(rr[2]);
  else if (pc) ratio = Number(pc[1]) / 100;
  else if (dg && Number(dg[1]) < 89) ratio = Math.tan((Number(dg[1]) * Math.PI) / 180);
  if (ratio === null || !isFinite(ratio) || ratio < 0) return null;
  return { factor: Math.sqrt(1 + ratio * ratio), text: rr ? `${rr[1]}:${rr[2]}` : pc ? `${pc[1]}%` : `${dg![1]}°` };
}

/** The scale at a point: the viewport it falls in, else the page's own. */
export function scaleAt<S>(pageScale: S, viewports: { rect: { x: number; y: number; width: number; height: number }; scale: S }[] | undefined, pt: Pt | undefined): S {
  if (!pt || !viewports) return pageScale;
  for (let i = viewports.length - 1; i >= 0; i--) {
    const r = viewports[i].rect;
    if (pt[0] >= r.x && pt[0] <= r.x + r.width && pt[1] >= r.y && pt[1] <= r.y + r.height) return viewports[i].scale;
  }
  return pageScale;
}
