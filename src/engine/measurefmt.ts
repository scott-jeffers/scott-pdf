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
