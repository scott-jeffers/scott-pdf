// Draw a PowerPoint chart from its own data (the chart part keeps a cached copy of
// every value): column, bar, line, area, pie and doughnut charts, with title, axes,
// gridlines, category labels and legend. The result is ordinary slide shapes.

import type { RGB, SlideRun, SlideShape } from "./engine/protocol";

const NS_C = "http://schemas.openxmlformats.org/drawingml/2006/chart";

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Series {
  name: string;
  cats: string[];
  vals: number[];
  color: RGB | null;
  pointColors: Map<number, RGB>;
}

type ColorOf = (el: Element | null) => { color: RGB; alpha: number } | null;

const kids = (el: Element | null | undefined, name?: string) => (el ? Array.from(el.children).filter((c) => !name || c.localName === name) : []);
const kid = (el: Element | null | undefined, name: string) => kids(el, name)[0] ?? null;
const at = (el: Element | null | undefined, ...path: string[]) => path.reduce<Element | null>((cur, p) => kid(cur, p), el ?? null);

function cache(ref: Element | null): { idx: number; v: string }[] {
  if (!ref) return [];
  const c = ref.getElementsByTagNameNS(NS_C, "strCache")[0] ?? ref.getElementsByTagNameNS(NS_C, "numCache")[0] ?? at(ref, "strLit") ?? at(ref, "numLit");
  return kids(c, "pt").map((pt) => ({ idx: Number(pt.getAttribute("idx") ?? 0), v: kid(pt, "v")?.textContent ?? "" }));
}

function richText(el: Element | null): string {
  if (!el) return "";
  return Array.from(el.getElementsByTagNameNS("http://schemas.openxmlformats.org/drawingml/2006/main", "p"))
    .map((p) => Array.from(p.getElementsByTagNameNS("http://schemas.openxmlformats.org/drawingml/2006/main", "t")).map((t) => t.textContent ?? "").join(""))
    .join(" ");
}

/** Round numbers for an axis: about five steps from zero (or the minimum) to the maximum. */
function niceScale(min: number, max: number): { lo: number; hi: number; step: number } {
  if (max === min) max = min + 1;
  const raw = (max - min) / 5;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  return { lo: Math.floor(min / step) * step, hi: Math.ceil(max / step) * step, step };
}

function fmt(n: number, percent: boolean): string {
  if (percent) return `${Math.round(n * 100)}%`;
  const abs = Math.abs(n);
  if (abs >= 1e6) return `${+(n / 1e6).toFixed(1)}M`;
  if (abs >= 1e4) return `${+(n / 1e3).toFixed(0)}K`;
  return String(+n.toFixed(abs < 1 ? 2 : abs < 10 ? 1 : 0));
}

export function chartShapes(doc: Document, frame: Box, accents: RGB[], ink: RGB, family: SlideRun["family"], colorOf: ColorOf): SlideShape[] | null {
  const chart = doc.getElementsByTagNameNS(NS_C, "chart")[0];
  const plot = at(chart, "plotArea");
  if (!chart || !plot) return null;
  const group = kids(plot).find((k) => /^(bar|bar3D|line|line3D|area|area3D|pie|pie3D|doughnut)Chart$/.test(k.localName));
  if (!group) return null;
  const type = group.localName.replace("3D", "").replace("Chart", "") as "bar" | "line" | "area" | "pie" | "doughnut";
  const series: Series[] = kids(group, "ser").map((ser, i) => {
    const cats = cache(at(ser, "cat")?.firstElementChild ?? null);
    const vals = cache(at(ser, "val")?.firstElementChild ?? null);
    const n = Math.max(cats.length, vals.length);
    const catArr = Array.from({ length: n }, (_, k) => cats.find((c) => c.idx === k)?.v ?? String(k + 1));
    const valArr = Array.from({ length: n }, (_, k) => Number(vals.find((c) => c.idx === k)?.v ?? 0) || 0);
    const sp = kid(ser, "spPr");
    const own = colorOf(kid(sp, "solidFill")) ?? colorOf(at(sp, "ln", "solidFill"));
    const pointColors = new Map<number, RGB>();
    for (const dPt of kids(ser, "dPt")) {
      const c = colorOf(at(dPt, "spPr", "solidFill"));
      if (c) pointColors.set(Number(at(dPt, "idx")?.getAttribute("val") ?? 0), c.color);
    }
    return { name: cache(at(ser, "tx", "strRef")).map((c) => c.v).join(" ") || richText(at(ser, "tx")) || `Series ${i + 1}`, cats: catArr, vals: valArr, color: own?.color ?? null, pointColors };
  });
  if (!series.length) return null;
  const colorFor = (i: number) => series[i]?.color ?? accents[i % accents.length] ?? [0.3, 0.45, 0.75];
  const sizeAttr = Number(doc.getElementsByTagNameNS("http://schemas.openxmlformats.org/drawingml/2006/main", "defRPr")[0]?.getAttribute("sz") ?? 0);
  const fs = sizeAttr ? Math.min(28, sizeAttr / 100) : 10;
  const out: SlideShape[] = [];
  const label = (x: number, y: number, w: number, h: number, text: string, size: number, align: "l" | "ctr" | "r", bold = false, anchor: "t" | "ctr" | "b" = "ctr") =>
    out.push({
      x, y, w, h, rot: 0, flipH: false, flipV: false, geom: "rect", radius: 0, fill: null, line: null, image: null,
      text: {
        paras: [{ runs: [{ text, size, bold, italic: false, underline: false, strike: false, color: ink, alpha: 1, family, squeeze: 0.95, baseline: 0 }], align, marL: 0, indent: 0, bullet: null, spaceBefore: 0, spaceAfter: 0, line: 1.15, lineFixed: false, emptySize: size }],
        anchor, insets: [0, 0, 0, 0], wrap: false, shrink: false, fontScale: 1, lineReduction: 0, vert: 0,
      },
    });
  const rect = (x: number, y: number, w: number, h: number, color: RGB) =>
    out.push({ x, y, w, h, rot: 0, flipH: false, flipV: false, geom: "rect", radius: 0, fill: { color, alpha: 1 }, line: null, image: null, text: null });
  const line = (pts: [number, number][], color: RGB, width: number, closedFill?: RGB) => {
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs);
    const y0 = Math.min(...ys);
    out.push({
      x: x0, y: y0, w: Math.max(0.01, Math.max(...xs) - x0), h: Math.max(0.01, Math.max(...ys) - y0), rot: 0, flipH: false, flipV: false,
      geom: "path", path: { points: pts.map(([x, y]) => [x - x0, y - y0]), closed: !!closedFill }, radius: 0,
      fill: closedFill ? { color: closedFill, alpha: 1 } : null, line: width ? { color, alpha: 1, width, dash: false, headEnd: false, tailEnd: false } : null, image: null, text: null,
    });
  };

  let area = { ...frame };
  // Title: written, or the series name for a single-series chart (as PowerPoint shows it).
  const deleted = at(chart, "autoTitleDeleted")?.getAttribute("val") === "1";
  const title = richText(at(chart, "title", "tx")) || (!deleted && at(chart, "title") ? series[0].name : !deleted && series.length === 1 ? series[0].name : "");
  if (title) {
    label(area.x, area.y + 4, area.w, fs * 1.8, title, fs * 1.4, "ctr", true);
    area = { ...area, y: area.y + fs * 2.4, h: area.h - fs * 2.4 };
  }
  // Legend
  const legendPos = at(chart, "legend", "legendPos")?.getAttribute("val") ?? (at(chart, "legend") ? "r" : null);
  const pie = type === "pie" || type === "doughnut";
  const legendItems = pie ? series[0].cats.map((c, i) => ({ name: c, color: series[0].pointColors.get(i) ?? accents[i % accents.length] })) : series.map((s, i) => ({ name: s.name, color: colorFor(i) }));
  if (legendPos && legendItems.length) {
    const sw = fs * 0.8;
    if (legendPos === "b" || legendPos === "t") {
      // Each item as wide as its name, centred as a row.
      const widths = legendItems.map((it) => sw + 4 + it.name.length * fs * 0.55 + fs);
      const total = widths.reduce((a, b) => a + b, 0);
      const ly = legendPos === "b" ? area.y + area.h - fs * 1.6 : area.y;
      let lx = area.x + Math.max(0, (area.w - total) / 2);
      legendItems.forEach((it, i) => {
        rect(lx, ly + fs * 0.4, sw, sw, it.color);
        label(lx + sw + 4, ly, widths[i] - sw - 4, fs * 1.6, it.name, fs, "l");
        lx += widths[i];
      });
      area = legendPos === "b" ? { ...area, h: area.h - fs * 2 } : { ...area, y: area.y + fs * 2, h: area.h - fs * 2 };
    } else {
      const lw = Math.min(area.w * 0.3, 140);
      const lx = legendPos === "l" ? area.x : area.x + area.w - lw;
      const top = area.y + (area.h - legendItems.length * fs * 1.6) / 2;
      legendItems.forEach((it, i) => {
        rect(lx + 4, top + i * fs * 1.6 + fs * 0.4, sw, sw, it.color);
        label(lx + 8 + sw, top + i * fs * 1.6, lw - sw - 12, fs * 1.6, it.name, fs, "l");
      });
      area = legendPos === "l" ? { ...area, x: area.x + lw, w: area.w - lw } : { ...area, w: area.w - lw };
    }
  }

  if (pie) {
    const vals = series[0].vals.map((v) => Math.max(0, v));
    const total = vals.reduce((a, b) => a + b, 0) || 1;
    const r = Math.min(area.w, area.h) / 2 - 6;
    const cx = area.x + area.w / 2;
    const cy = area.y + area.h / 2;
    const hole = type === "doughnut" ? r * (Number(at(group, "holeSize")?.getAttribute("val") ?? 50) / 100) : 0;
    let a0 = -Math.PI / 2 + ((Number(at(group, "firstSliceAng")?.getAttribute("val") ?? 0) * Math.PI) / 180);
    vals.forEach((v, i) => {
      const a1 = a0 + (v / total) * Math.PI * 2;
      const pts: [number, number][] = [];
      const steps = Math.max(2, Math.ceil(((a1 - a0) / (Math.PI * 2)) * 72));
      for (let k = 0; k <= steps; k++) {
        const a = a0 + ((a1 - a0) * k) / steps;
        pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
      }
      if (hole) for (let k = steps; k >= 0; k--) {
        const a = a0 + ((a1 - a0) * k) / steps;
        pts.push([cx + hole * Math.cos(a), cy + hole * Math.sin(a)]);
      }
      else pts.push([cx, cy]);
      const color = series[0].pointColors.get(i) ?? accents[i % accents.length];
      line(pts, [1, 1, 1], 1, color);
      a0 = a1;
    });
    return out;
  }

  // Axis charts
  const barDir = at(group, "barDir")?.getAttribute("val") ?? "col";
  const horizontal = type === "bar" && barDir === "bar";
  const grouping = at(group, "grouping")?.getAttribute("val") ?? "clustered";
  const stacked = grouping === "stacked" || grouping === "percentStacked";
  const percent = grouping === "percentStacked";
  const cats = series[0].cats;
  const n = cats.length;
  const sums = cats.map((_, k) => series.reduce((a, s) => a + (s.vals[k] ?? 0), 0));
  let lo = Math.min(0, ...series.flatMap((s) => s.vals));
  let hi = stacked ? Math.max(...sums) : Math.max(...series.flatMap((s) => s.vals));
  if (percent) {
    lo = 0;
    hi = 1;
  }
  const scaleV = percent ? { lo: 0, hi: 1, step: 0.25 } : niceScale(lo, hi);
  // Room for value labels and category labels.
  const valueLabelW = horizontal ? 0 : Math.max(...[scaleV.lo, scaleV.hi].map((v) => fmt(v, percent).length)) * fs * 0.6 + 8;
  const catLabelH = fs * 1.8;
  const longestCat = Math.max(...cats.map((c) => c.length));
  const plotBox = horizontal
    ? { x: area.x + Math.min(area.w * 0.35, longestCat * fs * 0.55 + 8), y: area.y + 4, w: 0, h: area.h - catLabelH - 8 }
    : { x: area.x + valueLabelW, y: area.y + 4, w: area.w - valueLabelW - 8, h: area.h - catLabelH - 8 };
  if (horizontal) plotBox.w = area.x + area.w - 8 - plotBox.x;
  const grid: RGB = [0.85, 0.85, 0.85];
  const valPos = (v: number) => (horizontal ? plotBox.x + ((v - scaleV.lo) / (scaleV.hi - scaleV.lo)) * plotBox.w : plotBox.y + plotBox.h - ((v - scaleV.lo) / (scaleV.hi - scaleV.lo)) * plotBox.h);
  for (let v = scaleV.lo; v <= scaleV.hi + 1e-9; v += scaleV.step) {
    const p = valPos(v);
    if (horizontal) {
      line([[p, plotBox.y], [p, plotBox.y + plotBox.h]], grid, 0.75);
      label(p - 30, plotBox.y + plotBox.h + 2, 60, catLabelH, fmt(v, percent), fs * 0.9, "ctr", false, "t");
    } else {
      line([[plotBox.x, p], [plotBox.x + plotBox.w, p]], grid, 0.75);
      label(area.x, p - fs, valueLabelW - 6, fs * 2, fmt(v, percent), fs * 0.9, "r");
    }
  }
  const band = (horizontal ? plotBox.h : plotBox.w) / Math.max(1, n);
  // Bar charts list the first category at the bottom, as PowerPoint does.
  const slot = (k: number) => (horizontal ? n - 1 - k : k);
  cats.forEach((c, k) => {
    if (horizontal) label(area.x, plotBox.y + band * slot(k), plotBox.x - area.x - 6, band, c, fs * 0.9, "r");
    else label(plotBox.x + band * k, plotBox.y + plotBox.h + 2, band, catLabelH, c, fs * 0.9, "ctr", false, "t");
  });
  // Axis line along zero.
  const zero = valPos(Math.max(scaleV.lo, 0));
  if (horizontal) line([[zero, plotBox.y], [zero, plotBox.y + plotBox.h]], [0.6, 0.6, 0.6], 0.75);
  else line([[plotBox.x, zero], [plotBox.x + plotBox.w, zero]], [0.6, 0.6, 0.6], 0.75);

  if (type === "bar") {
    const gap = Number(at(group, "gapWidth")?.getAttribute("val") ?? 150) / 100;
    const groupW = band / (1 + gap);
    const barW = stacked ? groupW : groupW / series.length;
    const base = new Array(n).fill(0);
    series.forEach((s, i) => {
      s.vals.forEach((raw, k) => {
        const v = percent ? raw / (sums[k] || 1) : raw;
        const from = stacked ? base[k] : 0;
        const to = from + v;
        if (stacked) base[k] = to;
        const a = valPos(from);
        const b = valPos(to);
        const offset = band * slot(k) + (band - groupW) / 2 + (stacked ? 0 : horizontal ? (series.length - 1 - i) * barW : i * barW);
        const color = s.pointColors.get(k) ?? colorFor(i);
        if (horizontal) rect(Math.min(a, b), plotBox.y + offset, Math.abs(b - a), barW, color);
        else rect(plotBox.x + offset, Math.min(a, b), barW, Math.abs(b - a), color);
      });
    });
  } else {
    const base = new Array(n).fill(0);
    const markers = type === "line" && at(group, "marker")?.getAttribute("val") !== "0";
    const drawn: (() => void)[] = [];
    series.forEach((s, i) => {
      const pts: [number, number][] = s.vals.map((raw, k) => {
        const v = (percent ? raw / (sums[k] || 1) : raw) + (stacked ? base[k] : 0);
        return [plotBox.x + band * k + band / 2, valPos(v)];
      });
      if (type === "area") {
        const floor: [number, number][] = s.vals.map((_, k) => [plotBox.x + band * k + band / 2, valPos(stacked ? base[k] : 0)]);
        drawn.push(() => line([...pts, ...floor.reverse()], colorFor(i), 0, colorFor(i)));
      } else
        drawn.push(() => {
          line(pts, colorFor(i), 2.25);
          if (markers) {
            const showMarker = at(kids(group, "ser")[i], "marker", "symbol")?.getAttribute("val") !== "none";
            if (showMarker) for (const [px, py] of pts) rect(px - fs * 0.22, py - fs * 0.22, fs * 0.44, fs * 0.44, colorFor(i));
          }
        });
      if (stacked) s.vals.forEach((raw, k) => (base[k] += percent ? raw / (sums[k] || 1) : raw));
    });
    // Overlapping areas: the first series sits in front.
    (type === "area" && !stacked ? drawn.reverse() : drawn).forEach((d) => d());
  }
  return out;
}
