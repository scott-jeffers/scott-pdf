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


/** The calculated label for a measurement's shape: a length, or an area with its perimeter. */
export function measureText(kind: string, pts: Pt[], scale: PageScale): string {
  if (kind === "area") return `${formatArea(area(pts), scale)} (perimeter ${formatLength(length(pts, true), scale)})`;
  return formatLength(length(pts), scale);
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

function volumeText(cubic: number, unit: string): string {
  const n = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: v < 100 ? 2 : 1 });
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

/** Value, unit and label for a measurement's shape on a page with this scale. */
export function measureOf(kind: MeasureKind, pts: Pt[], scale: PageScale, x: MeasureExtras = {}): { value: number; unit: string; text: string } {
  const slope = x.slope && x.slope > 1 ? x.slope : 1;
  const slopeNote = slope > 1 ? ` @ ${x.slopeText ?? `×${slope.toFixed(3)}`}` : "";
  const u = scale.unitsPerPoint;
  switch (kind) {
    case "count":
      return { value: 1, unit: "items", text: "" };
    case "angle": {
      const deg = pts.length >= 3 ? angleAt(pts[0], pts[1], pts[2]) : 0;
      return { value: deg, unit: "°", text: `${deg.toFixed(1)}°` };
    }
    case "radius":
    case "diameter": {
      const r = pts.length >= 2 ? Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]) : 0;
      const len = kind === "radius" ? r : r * 2;
      return { value: len * u, unit: scale.unit, text: `${kind === "radius" ? "R" : "Ø"} ${formatLength(len, scale)}` };
    }
    case "area":
    case "volume": {
      const net = Math.max(0, area(pts) - (x.holes ?? []).reduce((s, h) => s + area(h), 0)) * slope;
      const perim = `perimeter ${formatLength(length(pts, true) * slope, scale)}`;
      if (kind === "volume" && x.depth) {
        const cubic = net * u * u * x.depth;
        const depthText = formatLength(x.depth / u, scale);
        return { value: scale.unit === "ft" ? cubic / 27 : cubic, unit: scale.unit === "ft" ? "cu yd" : `cu ${scale.unit}`, text: `${volumeText(cubic, scale.unit)} · ${formatArea(net, scale)} × ${depthText}${slopeNote}` };
      }
      return { value: net * u * u, unit: unitOf("area", scale), text: `${formatArea(net, scale)} (${perim})${slopeNote}` };
    }
    default: {
      // distance, perimeter, arc
      const len = length(pts) * slope;
      return { value: len * u, unit: scale.unit, text: `${formatLength(len, scale)}${slopeNote}` };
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
