// A measurement's label: what it says (from its template) and where it sits and how big it
// is. Shared by the engine, which writes the label into the PDF, and the page, which shows the
// same label while the measurement is drawn, so the preview and the result always match.

import type { Pt } from "./protocol";
import type { LabelFormat } from "./measurefmt";

/** Shown with a measurement whose page has no scale set (it is measuring at full size). */
export const NO_SCALE_NOTE = "(no scale set)";

/** What a label can show, per kind of measurement: [id, name, template]. */
export const LABEL_CHOICES: Record<string, [string, string, string][]> = {
  area: [
    ["value", "Area", "{value}"],
    ["both", "Area and perimeter (two lines)", "{value}\nPerimeter {perimeter}"],
    ["perimeter", "Perimeter", "Perimeter {perimeter}"],
  ],
  volume: [
    ["value", "Volume", "{value}"],
    ["both", "Volume, with area × depth below", "{value}\n{area} × {depth}"],
    ["area", "Area", "{area}"],
  ],
  distance: [["value", "Length", "{value}"]],
  perimeter: [["value", "Length", "{value}"]],
  arc: [["value", "Arc length", "{value}"]],
  angle: [["value", "Angle", "{value}"]],
  radius: [["value", "Radius", "{value}"]],
  diameter: [["value", "Diameter", "{value}"]],
};

/** A template split into the dialog's choices: an optional name line above one of the kind's choices, or custom text. */
export function parseTemplate(kind: string, template: string): { show: string; name: string } {
  const choices = LABEL_CHOICES[kind] ?? LABEL_CHOICES.distance;
  for (const [id, , body] of choices) {
    if (template === body) return { show: id, name: "" };
    if (template.endsWith(`\n${body}`)) {
      const name = template.slice(0, -body.length - 1);
      if (!name.includes("\n") && !name.includes("{")) return { show: id, name };
    }
  }
  return { show: "custom", name: "" };
}

/** The template for a choice and name. */
export function buildTemplate(kind: string, show: string, name: string, custom: string): string {
  if (show === "custom") return custom;
  const body = (LABEL_CHOICES[kind] ?? LABEL_CHOICES.distance).find(([id]) => id === show)?.[2] ?? "{value}";
  const n = name.trim().replace(/\s*\n\s*/g, " ");
  return n ? `${n}\n${body}` : body;
}

/** The label's text: the template with its values filled in, flagged when no scale is set. */
export function labelText(template: string, value: string, parts: Record<string, string>, noScale: boolean, oneLine = false): string {
  let text = template.replaceAll("{value}", value);
  for (const [k, v] of Object.entries(parts)) text = text.replaceAll(`{${k}}`, v);
  if (noScale) text += oneLine ? ` ${NO_SCALE_NOTE}` : `\n${NO_SCALE_NOTE}`;
  return text;
}

// ---- Size ---------------------------------------------------------------------------

/** Helvetica's widths (per 1000 units of the font size) for printable ASCII, as MuPDF draws it. */
const HELV =
  "278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556," +
  "1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556," +
  "333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584";
const ASCII = HELV.split(",").map(Number);
const EXTRA: Record<string, number> = { "²": 333, "³": 333, "°": 400, "×": 584, "·": 278, Ø: 778, "½": 834, "¼": 834, "¾": 834, "’": 222, "”": 333 };

/** The width of a line of Helvetica text at this size. */
export function textWidth(text: string, size: number): number {
  let w = 0;
  for (const ch of text) {
    const c = ch.charCodeAt(0);
    w += c >= 32 && c < 127 ? ASCII[c - 32] : EXTRA[ch] ?? 556;
  }
  return (w * size) / 1000;
}

/** Labels never shrink below this, however small the shape. */
export const MIN_LABEL_SIZE = 4;
/** Room around the text inside its box, so MuPDF never wraps it. */
const PAD = 6;

export interface LabelLayout {
  lines: string[];
  size: number;
  /** The centre of the label's box. */
  center: Pt;
  /** The label's box, as the PDF stores it (page space, y down). */
  rect: { x: number; y: number; width: number; height: number };
  /** Each line's baseline, where MuPDF draws it. */
  baselines: number[];
}

/** The box a label of this text and size takes, centred on `center`. MuPDF draws a 10 pt line's baseline 8 pt below the top and spaces lines 1.2 × the size. */
export function boxAround(text: string, size: number, center: Pt): LabelLayout {
  const lines = text.split("\n");
  const width = Math.max(...lines.map((l) => textWidth(l, size))) + PAD;
  const height = lines.length * size * 1.2 + 2;
  const top = center[1] - height / 2;
  return {
    lines,
    size,
    center,
    rect: { x: center[0] - width / 2, y: top, width, height },
    baselines: lines.map((_, i) => top + size * 0.8 + i * size * 1.2),
  };
}

/** Where a measurement's label goes when it's made: an area's in its middle, others just above the shape. */
export function labelSpot(kind: string, pts: Pt[]): Pt {
  if (kind === "area" || kind === "volume") return middleOf(pts);
  if (kind === "angle") return [pts[1][0], pts[1][1] - 17];
  if (kind === "radius" || kind === "diameter") return [pts[0][0], pts[0][1] - 15];
  const mid = pts[Math.floor(pts.length / 2)];
  return [mid[0], mid[1] - 13];
}

/** Where a horizontal (or vertical) line through `at` enters and leaves the shape, around `at`. */
function span(pts: Pt[], at: Pt, axis: 0 | 1): [number, number] | null {
  const o = 1 - axis;
  const xs: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if ((a[o] <= at[o] && b[o] > at[o]) || (b[o] <= at[o] && a[o] > at[o])) xs.push(a[axis] + ((at[o] - a[o]) / (b[o] - a[o])) * (b[axis] - a[axis]));
  }
  xs.sort((p, q) => p - q);
  for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i] <= at[axis] && at[axis] <= xs[i + 1]) return [xs[i], xs[i + 1]];
  return null;
}

const inside = (pts: Pt[], p: Pt) => span(pts, p, 0) !== null;

/**
 * A point well inside a shape to centre its label on: its centroid, moved to the middle
 * of the shape across and down from there. For an L-shaped room whose centroid falls
 * outside, the middle of its widest strip.
 */
export function middleOf(pts: Pt[]): Pt {
  if (pts.length < 3) return pts[0] ?? [0, 0];
  let cx = 0;
  let cy = 0;
  let a2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    const c = x1 * y2 - x2 * y1;
    a2 += c;
    cx += (x1 + x2) * c;
    cy += (y1 + y2) * c;
  }
  let p: Pt = Math.abs(a2) > 1e-6 ? [cx / (3 * a2), cy / (3 * a2)] : [pts.reduce((s, q) => s + q[0], 0) / pts.length, pts.reduce((s, q) => s + q[1], 0) / pts.length];
  if (!inside(pts, p)) {
    // The widest horizontal strip among a few heights through the shape.
    const ys = pts.map((q) => q[1]);
    const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
    let best = -1;
    for (let k = 1; k < 16; k++) {
      const y = y0 + ((y1 - y0) * k) / 16;
      const xs: number[] = [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        if ((a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y)) xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
      }
      xs.sort((m, n) => m - n);
      for (let i = 0; i + 1 < xs.length; i += 2)
        if (xs[i + 1] - xs[i] > best) {
          best = xs[i + 1] - xs[i];
          p = [(xs[i] + xs[i + 1]) / 2, y];
        }
    }
    if (best < 0) return p;
  }
  // Centre across, then down, in the room at that point.
  const h = span(pts, p, 0);
  if (h) p = [(h[0] + h[1]) / 2, p[1]];
  const v = span(pts, p, 1);
  if (v) p = [p[0], (v[0] + v[1]) / 2];
  return p;
}

/** How wide the shape is, at most, around a point (twice the distance to the nearer side). */
function roomAcross(pts: Pt[], at: Pt): number {
  const s = span(pts, at, 0);
  return s ? 2 * Math.min(at[0] - s[0], s[1] - at[0]) : 0;
}

function roomDown(pts: Pt[], at: Pt): number {
  const s = span(pts, at, 1);
  return s ? 2 * Math.min(at[1] - s[0], s[1] - at[1]) : 0;
}

/**
 * The label's layout: centred on `center` at the format's size, shrunk (for areas with
 * "fit" on) until it sits inside the shape with a little room to spare.
 */
export function layoutLabel(kind: string, text: string, pts: Pt[], fmt: LabelFormat, center: Pt): LabelLayout {
  let size = fmt.size;
  if (fmt.fit && (kind === "area" || kind === "volume") && pts.length > 2 && text.trim()) {
    for (let i = 0; i < 3; i++) {
      const box = boxAround(text, size, center);
      const textW = box.rect.width - PAD;
      const textH = box.lines.length * size * 1.2;
      const { y, height } = box.rect;
      const across = Math.min(roomAcross(pts, center), roomAcross(pts, [center[0], y + 1]), roomAcross(pts, [center[0], y + height - 1]));
      const down = roomDown(pts, center);
      const k = Math.min(1, (0.9 * across) / Math.max(textW, 1e-6), (0.9 * down) / Math.max(textH, 1e-6));
      if (k >= 0.999) break;
      size = Math.max(MIN_LABEL_SIZE, Math.floor(size * k * 10) / 10);
      if (size === MIN_LABEL_SIZE) break;
    }
  }
  return boxAround(text, size, center);
}
