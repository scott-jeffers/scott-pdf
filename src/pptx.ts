// Read a PowerPoint file (.pptx) into a simple slide model: where every shape,
// picture and text box sits, with its colours and text styles. Styles that a slide
// inherits from its layout, master and theme are resolved here. The engine then
// draws the model as PDF pages (engine/slides.ts).

import type JSZip from "jszip";
import type { RGB, Slide, SlideDeck, SlidePara, SlideRun, SlideShape, SlideText } from "./engine/protocol";
import { engineImage } from "./util";
import { chartShapes } from "./pptxchart";

const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const EMU = 12700; // per point

// ---- Small XML helpers -------------------------------------------------------------

/** Child elements with this local name (any namespace). */
function kids(el: Element | null | undefined, name?: string): Element[] {
  if (!el) return [];
  return Array.from(el.children).filter((c) => !name || c.localName === name);
}
function kid(el: Element | null | undefined, name: string): Element | null {
  return kids(el, name)[0] ?? null;
}
/** Follow a path of child names. */
function at(el: Element | null | undefined, ...path: string[]): Element | null {
  let cur: Element | null = el ?? null;
  for (const p of path) cur = kid(cur, p);
  return cur;
}
function num(el: Element | null | undefined, attr: string): number | undefined {
  const v = el?.getAttribute(attr);
  return v == null || v === "" ? undefined : Number(v);
}
function rel(el: Element | null | undefined, attr: string): string | null {
  return el?.getAttributeNS(NS_R, attr) ?? el?.getAttribute(`r:${attr}`) ?? null;
}

async function xmlAt(zip: JSZip, path: string): Promise<Document | null> {
  const f = zip.file(path);
  if (!f) return null;
  return new DOMParser().parseFromString(await f.async("string"), "application/xml");
}

/** Relationships of a part: id → absolute path in the zip. */
async function relsOf(zip: JSZip, part: string): Promise<Map<string, { target: string; type: string; external: boolean }>> {
  const dir = part.slice(0, part.lastIndexOf("/"));
  const name = part.slice(part.lastIndexOf("/") + 1);
  const doc = await xmlAt(zip, `${dir}/_rels/${name}.rels`);
  const map = new Map<string, { target: string; type: string; external: boolean }>();
  if (!doc) return map;
  for (const r of Array.from(doc.documentElement.children)) {
    const external = r.getAttribute("TargetMode") === "External";
    const target = r.getAttribute("Target") ?? "";
    map.set(r.getAttribute("Id") ?? "", { target: external ? target : resolvePath(dir, target), type: r.getAttribute("Type") ?? "", external });
  }
  return map;
}

function resolvePath(dir: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = dir.split("/").filter(Boolean);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

// ---- Colours -----------------------------------------------------------------------

interface Theme {
  colors: Record<string, RGB>;
  major: string;
  minor: string;
}

const hexRgb = (h: string): RGB => [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];

const PRESET: Record<string, string> = {
  black: "000000", white: "FFFFFF", red: "FF0000", green: "008000", blue: "0000FF", yellow: "FFFF00", gray: "808080", grey: "808080",
  darkGray: "A9A9A9", lightGray: "D3D3D3", orange: "FFA500", navy: "000080", silver: "C0C0C0",
};

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

function rgbToHsl([r, g, b]: RGB): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
function hslToRgb([h, s, l]: [number, number, number]): RGB {
  if (!s) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}

interface ColorCtx {
  theme: Theme;
  /** Scheme name mapping (bg1 → lt1, tx1 → dk1…). */
  map: Record<string, string>;
  /** Placeholder colour (phClr) from a style reference. */
  ph?: { color: RGB; alpha: number };
}

/** The colour in a fill-like element (solidFill, or one of its colour children). */
function colorIn(el: Element | null, ctx: ColorCtx): { color: RGB; alpha: number } | null {
  if (!el) return null;
  const c = ["srgbClr", "schemeClr", "sysClr", "prstClr", "scrgbClr", "hslClr"].includes(el.localName) ? el : kids(el).find((k) => ["srgbClr", "schemeClr", "sysClr", "prstClr", "scrgbClr", "hslClr"].includes(k.localName));
  if (!c) return null;
  let rgb: RGB = [0, 0, 0];
  let alpha = 1;
  switch (c.localName) {
    case "srgbClr":
      rgb = hexRgb(c.getAttribute("val") ?? "000000");
      break;
    case "sysClr":
      rgb = hexRgb(c.getAttribute("lastClr") ?? (c.getAttribute("val") === "window" ? "FFFFFF" : "000000"));
      break;
    case "prstClr":
      rgb = hexRgb(PRESET[c.getAttribute("val") ?? ""] ?? "000000");
      break;
    case "scrgbClr":
      rgb = [(num(c, "r") ?? 0) / 100000, (num(c, "g") ?? 0) / 100000, (num(c, "b") ?? 0) / 100000];
      break;
    case "hslClr":
      rgb = hslToRgb([(num(c, "hue") ?? 0) / 21600000, (num(c, "sat") ?? 0) / 100000, (num(c, "lum") ?? 0) / 100000]);
      break;
    case "schemeClr": {
      const val = c.getAttribute("val") ?? "tx1";
      if (val === "phClr" && ctx.ph) {
        rgb = ctx.ph.color;
        alpha = ctx.ph.alpha;
      } else {
        const name = ctx.map[val] ?? val;
        rgb = ctx.theme.colors[name] ?? [0, 0, 0];
      }
      break;
    }
  }
  // Modifiers, in document order.
  for (const m of kids(c)) {
    const v = (num(m, "val") ?? 100000) / 100000;
    switch (m.localName) {
      case "alpha":
        alpha *= v;
        break;
      case "lumMod": {
        const hsl = rgbToHsl(rgb);
        hsl[2] = Math.min(1, hsl[2] * v);
        rgb = hslToRgb(hsl);
        break;
      }
      case "lumOff": {
        const hsl = rgbToHsl(rgb);
        hsl[2] = Math.max(0, Math.min(1, hsl[2] + v));
        rgb = hslToRgb(hsl);
        break;
      }
      case "tint":
        // PowerPoint mixes in linear light, so tints are lighter than a plain blend.
        rgb = rgb.map((x) => toSrgb(toLinear(x) * v + (1 - v))) as RGB;
        break;
      case "shade":
        rgb = rgb.map((x) => toSrgb(toLinear(x) * v)) as RGB;
        break;
    }
  }
  return { color: rgb, alpha };
}

/** A shape's fill from its properties: solid, gradient (middle colour), or none. */
function fillOf(spPr: Element | null, ctx: ColorCtx): { color: RGB; alpha: number } | null | undefined {
  if (!spPr) return undefined;
  if (kid(spPr, "noFill")) return null;
  const solid = kid(spPr, "solidFill");
  if (solid) return colorIn(solid, ctx);
  const grad = kid(spPr, "gradFill");
  if (grad) {
    const stops = kids(at(grad, "gsLst"), "gs");
    const mid = stops[Math.floor(stops.length / 2)] ?? stops[0];
    return mid ? colorIn(mid, ctx) : undefined;
  }
  return undefined;
}

// ---- Fonts -------------------------------------------------------------------------

function familyOf(typeface: string, theme: Theme): { family: SlideRun["family"]; squeeze: number } {
  let face = typeface;
  if (face === "+mj-lt") face = theme.major;
  else if (face === "+mn-lt") face = theme.minor;
  const f = face.toLowerCase();
  if (/mono|courier|consolas|menlo|code/.test(f)) return { family: "mono", squeeze: 1 };
  if (/times|georgia|cambria|garamond|serif|book|palatino|baskerville|constantia/.test(f) && !/sans/.test(f)) return { family: "serif", squeeze: /cambria|georgia/.test(f) ? 1 : 0.98 };
  // Helvetica stands in for sans fonts; narrower ones are squeezed so lines break where they did.
  if (/calibri|candara|corbel|segoe|aptos narrow|arial narrow|franklin|tahoma|trebuchet|gill/.test(f)) return { family: "sans", squeeze: 0.88 };
  if (/aptos|open sans|lato|roboto|source sans|century gothic/.test(f)) return { family: "sans", squeeze: 0.95 };
  return { family: "sans", squeeze: 1 };
}

// ---- Text styles: what a paragraph level inherits ------------------------------------

/** Paragraph-level properties (lvlNpPr) from several sources, lowest priority first. */
function levelProps(sources: (Element | null)[], level: number): Element[] {
  const name = `lvl${level + 1}pPr`;
  return sources.map((s) => (s ? kid(s, name) : null)).filter((e): e is Element => !!e);
}


function mergeAttrs(els: Element[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of els) for (const a of Array.from(e.attributes)) out[a.name] = a.value;
  return out;
}

/** The last (highest-priority) child with one of these names among the property elements. */
function lastKid(props: Element[], ...names: string[]): Element | null {
  for (let i = props.length - 1; i >= 0; i--) {
    const k = kids(props[i]).find((c) => names.includes(c.localName));
    if (k) return k;
  }
  return null;
}

function spacing(el: Element | null, size: number): number {
  if (!el) return 0;
  const pts = at(el, "spcPts");
  if (pts) return (num(pts, "val") ?? 0) / 100;
  const pct = at(el, "spcPct");
  if (pct) return ((num(pct, "val") ?? 0) / 100000) * size * 1.2;
  return 0;
}

// ---- Reading a deck ------------------------------------------------------------------

interface Part {
  path: string;
  doc: Document;
  rels: Map<string, { target: string; type: string; external: boolean }>;
}

async function part(zip: JSZip, path: string): Promise<Part | null> {
  const doc = await xmlAt(zip, path);
  if (!doc) return null;
  return { path, doc, rels: await relsOf(zip, path) };
}

function relTarget(p: Part, type: string): string | null {
  for (const r of p.rels.values()) if (r.type.endsWith(`/${type}`)) return r.target;
  return null;
}

interface PhInfo {
  type: string;
  idx: string | null;
}
function phOf(sp: Element): PhInfo | null {
  const ph = at(sp, "nvSpPr", "nvPr", "ph") ?? at(sp, "nvPicPr", "nvPr", "ph") ?? at(sp, "nvGraphicFramePr", "nvPr", "ph");
  if (!ph) return null;
  return { type: ph.getAttribute("type") ?? "obj", idx: ph.getAttribute("idx") };
}
const phGroup = (t: string) => (t === "title" || t === "ctrTitle" ? "title" : t === "dt" || t === "ftr" || t === "sldNum" ? t : "body");

function findPh(tree: Element | null, ph: PhInfo): Element | null {
  if (!tree) return null;
  const shapes = Array.from(tree.getElementsByTagNameNS(NS_P, "sp"));
  if (ph.idx != null) {
    const byIdx = shapes.find((s) => phOf(s)?.idx === ph.idx);
    if (byIdx) return byIdx;
  }
  return shapes.find((s) => {
    const o = phOf(s);
    return o && (o.type === ph.type || phGroup(o.type) === phGroup(ph.type));
  }) ?? null;
}

interface Ctx {
  zip: JSZip;
  theme: Theme;
  colors: ColorCtx;
  master: Part;
  layout: Part;
  slide: Part;
  images: ArrayBuffer[];
  imageIndex: Map<string, number>;
  slideNumber: number;
  defaultText: Element | null;
  warnings: Set<string>;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  flipH: boolean;
  flipV: boolean;
}

function boxOf(xfrm: Element | null): Box | null {
  if (!xfrm) return null;
  const off = kid(xfrm, "off");
  const ext = kid(xfrm, "ext");
  if (!off || !ext) return null;
  return {
    x: (num(off, "x") ?? 0) / EMU,
    y: (num(off, "y") ?? 0) / EMU,
    w: (num(ext, "cx") ?? 0) / EMU,
    h: (num(ext, "cy") ?? 0) / EMU,
    rot: (num(xfrm, "rot") ?? 0) / 60000,
    flipH: xfrm.getAttribute("flipH") === "1",
    flipV: xfrm.getAttribute("flipV") === "1",
  };
}

/** Group transform: child coordinates → slide coordinates. */
type Map2 = (b: Box) => Box;
const identity: Map2 = (b) => b;

async function imageFor(ctx: Ctx, owner: Part, id: string | null): Promise<number | null> {
  if (!id) return null;
  const r = owner.rels.get(id);
  if (!r || r.external) return null;
  const key = r.target;
  const known = ctx.imageIndex.get(key);
  if (known !== undefined) return known;
  const f = ctx.zip.file(key);
  if (!f) return null;
  if (/\.(emf|wmf)$/i.test(key)) {
    ctx.warnings.add("Some pictures are in a Windows-only format (EMF/WMF) and were left out.");
    return null;
  }
  try {
    const blob = new Blob([await f.async("arraybuffer")], { type: /\.svg$/i.test(key) ? "image/svg+xml" : "" });
    const data = await engineImage(blob, key);
    ctx.images.push(data);
    ctx.imageIndex.set(key, ctx.images.length - 1);
    return ctx.images.length - 1;
  } catch {
    ctx.warnings.add("Some pictures couldn't be read and were left out.");
    return null;
  }
}

const GEOMS = new Set(["rect", "roundRect", "ellipse", "line", "triangle", "rtTriangle", "diamond", "chevron", "rightArrow", "leftArrow", "homePlate", "straightConnector1"]);

function geomOf(spPr: Element | null): SlideShape["geom"] {
  const prst = at(spPr, "prstGeom")?.getAttribute("prst");
  if (!prst) return at(spPr, "custGeom") ? "rect" : "rect";
  if (prst === "straightConnector1" || prst.startsWith("bentConnector") || prst.startsWith("curvedConnector")) return "line";
  if (prst === "flowChartProcess" || prst === "snip1Rect" || prst === "plaque" || prst === "frame") return "rect";
  if (prst === "flowChartAlternateProcess" || prst === "round2SameRect" || prst === "round1Rect") return "roundRect";
  if (prst === "flowChartConnector") return "ellipse";
  if (prst === "pentagon") return "homePlate";
  return GEOMS.has(prst) ? (prst as SlideShape["geom"]) : "rect";
}

function lineOf(spPr: Element | null, styleLn: { color: RGB; alpha: number } | null, ctx: ColorCtx, geom: SlideShape["geom"]): SlideShape["line"] | undefined {
  const ln = kid(spPr, "ln");
  if (ln && kid(ln, "noFill")) return null;
  let color = ln ? colorIn(kid(ln, "solidFill"), ctx) : null;
  if (!color && ln && kid(ln, "gradFill")) color = colorIn(kids(at(ln, "gradFill", "gsLst"), "gs")[0] ?? null, ctx);
  if (!color) color = styleLn;
  if (!color) return geom === "line" ? { color: [0, 0, 0], alpha: 1, width: 1, dash: false, headEnd: false, tailEnd: false } : undefined;
  const w = num(ln, "w");
  const dash = at(ln, "prstDash")?.getAttribute("val");
  const end = (n: string) => {
    const t = at(ln, n)?.getAttribute("type");
    return !!t && t !== "none";
  };
  return { ...color, width: w != null ? w / EMU : 0.75, dash: !!dash && dash !== "solid", headEnd: end("headEnd"), tailEnd: end("tailEnd") };
}

/** Theme style reference (p:style fillRef / lnRef / fontRef) colour. */
function styleRef(sp: Element, name: string, ctx: ColorCtx): { color: RGB; alpha: number } | null {
  const ref = at(sp, "style", name);
  if (!ref || (name !== "fontRef" && (num(ref, "idx") ?? 0) === 0)) return null;
  return colorIn(ref, ctx);
}

// ---- Text ----------------------------------------------------------------------------

function readText(sp: Element, ctx: Ctx, phSources: { layout: Element | null; master: Element | null }, kind: "title" | "body" | "other"): SlideText | null {
  const txBody = kid(sp, "txBody");
  if (!txBody) return null;
  const paraEls = kids(txBody, "p");
  if (!paraEls.some((p) => (p.textContent ?? "").trim() || kids(p).some((k) => k.localName === "fld"))) return null;

  const txStyles = at(ctx.master.doc.documentElement, "txStyles");
  const baseStyle = kind === "title" ? kid(txStyles, "titleStyle") : kind === "body" ? kid(txStyles, "bodyStyle") : kid(txStyles, "otherStyle");
  const lstSources = [
    kind === "other" ? ctx.defaultText : null,
    baseStyle,
    phSources.master ? at(phSources.master, "txBody", "lstStyle") : null,
    phSources.layout ? at(phSources.layout, "txBody", "lstStyle") : null,
    kid(txBody, "lstStyle"),
  ];
  const fontColor = styleRef(sp, "fontRef", ctx.colors);

  // Body properties: master → layout → slide.
  const bodies = [phSources.master ? at(phSources.master, "txBody", "bodyPr") : null, phSources.layout ? at(phSources.layout, "txBody", "bodyPr") : null, kid(txBody, "bodyPr")].filter((e): e is Element => !!e);
  const body = mergeAttrs(bodies);
  const bodyEl = kid(txBody, "bodyPr");
  const autofit = at(bodyEl, "normAutofit");
  const ins = (k: string, d: number) => (body[k] != null ? Number(body[k]) / EMU : d);
  const vert = body.vert === "vert" || body.vert === "eaVert" ? 90 : body.vert === "vert270" ? 270 : 0;

  const paras: SlidePara[] = [];
  let autoNum = 0;
  for (const p of paraEls) {
    const pPr = kid(p, "pPr");
    const level = Math.min(8, num(pPr, "lvl") ?? 0);
    const props = [...levelProps(lstSources, level), ...(pPr ? [pPr] : [])];
    const attrs = mergeAttrs(props);
    const defRPrs = props.map((e) => kid(e, "defRPr")).filter((e): e is Element => !!e);
    // The shape's own list style and paragraph settings outrank its theme font colour;
    // the master's and presentation's defaults don't.
    const ownProps = [...levelProps([kid(txBody, "lstStyle")], level), ...(pPr ? [pPr] : [])];
    const ownDefRPrs = ownProps.map((e) => kid(e, "defRPr")).filter((e): e is Element => !!e);

    const runs: SlideRun[] = [];
    const runOf = (r: Element, text: string) => {
      const rPr = kid(r, "rPr");
      const all = [...defRPrs, ...(rPr ? [rPr] : [])];
      const a = mergeAttrs(all);
      const size = (a.sz ? Number(a.sz) / 100 : 18) * (autofit ? (num(autofit, "fontScale") ?? 100000) / 100000 : 1);
      let color: { color: RGB; alpha: number } | null = null;
      const own = [...ownDefRPrs, ...(rPr ? [rPr] : [])];
      for (let i = own.length - 1; i >= 0 && !color; i--) color = colorIn(kid(own[i], "solidFill"), ctx.colors);
      color ??= fontColor;
      for (let i = all.length - 1; i >= 0 && !color; i--) color = colorIn(kid(all[i], "solidFill"), ctx.colors);
      color ??= { color: ctx.theme.colors[ctx.colors.map.tx1 ?? "dk1"] ?? [0, 0, 0], alpha: 1 };
      let face = "+mn-lt";
      for (let i = all.length - 1; i >= 0; i--) {
        const lat = kid(all[i], "latin")?.getAttribute("typeface");
        if (lat) {
          face = lat;
          break;
        }
      }
      if (face === "+mn-lt" && kind === "title") face = "+mj-lt";
      const fam = familyOf(face, ctx.theme);
      const base = a.baseline ? Number(a.baseline) / 100000 : 0;
      runs.push({
        text,
        size: base ? size * 0.7 : size,
        bold: a.b === "1" || a.b === "true",
        italic: a.i === "1" || a.i === "true",
        underline: !!a.u && a.u !== "none",
        strike: !!a.strike && a.strike !== "noStrike",
        color: color.color,
        alpha: color.alpha,
        family: fam.family,
        squeeze: fam.squeeze,
        baseline: base,
      });
    };
    for (const r of kids(p)) {
      if (r.localName === "r") runOf(r, kid(r, "t")?.textContent ?? "");
      else if (r.localName === "br") runOf(r, "\n");
      else if (r.localName === "fld") {
        const type = r.getAttribute("type") ?? "";
        runOf(r, type === "slidenum" ? String(ctx.slideNumber) : (kid(r, "t")?.textContent ?? ""));
      }
    }
    const endSize = (() => {
      const e = kid(p, "endParaRPr");
      const sz = num(e, "sz") ?? num(defRPrs[defRPrs.length - 1], "sz");
      return (sz ? sz / 100 : 18) * (autofit ? (num(autofit, "fontScale") ?? 100000) / 100000 : 1);
    })();
    const firstSize = runs.find((r) => r.text.trim())?.size ?? endSize;

    // Bullets
    let bullet: SlidePara["bullet"] = null;
    const bu = lastKid(props, "buNone", "buChar", "buAutoNum", "buBlip");
    const hasText = runs.some((r) => r.text.trim());
    if (bu && bu.localName !== "buNone" && hasText) {
      const buClr = lastKid(props, "buClr", "buClrTx");
      const color = buClr?.localName === "buClr" ? colorIn(buClr, ctx.colors)?.color : undefined;
      const szPct = lastKid(props, "buSzPct", "buSzTx", "buSzPts");
      const scale = szPct?.localName === "buSzPct" ? (num(szPct, "val") ?? 100000) / 100000 : 1;
      const buFont = lastKid(props, "buFont", "buFontTx")?.getAttribute("typeface") ?? "";
      let text = "•";
      if (bu.localName === "buChar") {
        const ch = bu.getAttribute("char") ?? "•";
        // Wingdings and Symbol bullets map to their usual look.
        text = /wingdings/i.test(buFont) ? ({ "§": "▪", "Ø": "➢", "ü": "✓", "q": "❑", "v": "❖", "n": "■", "l": "●" } as Record<string, string>)[ch] ?? "•" : /symbol/i.test(buFont) && ch === "·" ? "•" : ch;
      } else if (bu.localName === "buAutoNum") {
        autoNum = autoNum || (num(bu, "startAt") ?? 1);
        const scheme = bu.getAttribute("type") ?? "arabicPeriod";
        const n = autoNum++;
        const roman = (k: number) => ["", "i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii"][k] ?? String(k);
        const body = scheme.startsWith("alphaLc") ? String.fromCharCode(96 + n) : scheme.startsWith("alphaUc") ? String.fromCharCode(64 + n) : scheme.startsWith("romanLc") ? roman(n) : scheme.startsWith("romanUc") ? roman(n).toUpperCase() : String(n);
        text = scheme.endsWith("ParenR") ? `${body})` : scheme.endsWith("ParenBoth") ? `(${body})` : `${body}.`;
      }
      const first = runs.find((r) => r.text.trim());
      bullet = { text, color: color ?? first?.color ?? [0, 0, 0], scale, family: first?.family ?? "sans" };
    } else if (!bu || bu.localName === "buNone") autoNum = 0;

    const lnSpc = lastKid(props, "lnSpc");
    const pct = at(lnSpc, "spcPct");
    const pts = at(lnSpc, "spcPts");
    const reduction = autofit ? (num(autofit, "lnSpcReduction") ?? 0) / 100000 : 0;
    paras.push({
      runs,
      align: (attrs.algn as SlidePara["align"]) ?? "l",
      marL: (Number(attrs.marL ?? 0) || 0) / EMU,
      indent: (Number(attrs.indent ?? 0) || 0) / EMU,
      bullet,
      spaceBefore: spacing(lastKid(props, "spcBef"), firstSize),
      spaceAfter: spacing(lastKid(props, "spcAft"), firstSize),
      line: pts ? (num(pts, "val") ?? 0) / 100 : (pct ? (num(pct, "val") ?? 100000) / 100000 : 1) * (1 - reduction) * 1.2,
      lineFixed: !!pts,
      emptySize: endSize,
    });
  }
  return {
    paras,
    anchor: (body.anchor as SlideText["anchor"]) ?? (kind === "title" ? "ctr" : "t"),
    insets: [ins("lIns", 7.2), ins("tIns", 3.6), ins("rIns", 7.2), ins("bIns", 3.6)],
    wrap: body.wrap !== "none",
    shrink: !!autofit,
    fontScale: 1,
    lineReduction: 0,
    vert,
  };
}

// ---- Shapes ----------------------------------------------------------------------------

async function readTree(tree: Element | null, ctx: Ctx, owner: Part, map: Map2, out: SlideShape[], opts: { skipPlaceholders: boolean }): Promise<void> {
  if (!tree) return;
  for (const el of kids(tree)) {
    const name = el.localName;
    if (name === "AlternateContent") {
      // Use the fallback (older, simpler) version of new content.
      const choice = kid(el, "Fallback") ?? kid(el, "Choice");
      if (choice) await readTree(choice, ctx, owner, map, out, opts);
      continue;
    }
    if (name === "grpSp") {
      const x = at(el, "grpSpPr", "xfrm");
      const b = boxOf(x);
      const chOff = kid(x, "chOff");
      const chExt = kid(x, "chExt");
      if (b && chOff && chExt) {
        const cx = (num(chOff, "x") ?? 0) / EMU;
        const cy = (num(chOff, "y") ?? 0) / EMU;
        const sx = (num(chExt, "cx") ?? 1) / EMU || 1;
        const sy = (num(chExt, "cy") ?? 1) / EMU || 1;
        const kx = b.w / sx;
        const ky = b.h / sy;
        const inner: Map2 = (c) => map({ ...c, x: b.x + (c.x - cx) * kx, y: b.y + (c.y - cy) * ky, w: c.w * kx, h: c.h * ky, rot: c.rot + b.rot });
        await readTree(el, ctx, owner, inner, out, opts);
      } else await readTree(el, ctx, owner, map, out, opts);
      continue;
    }
    try {
      if (name === "sp" || name === "cxnSp") await readShape(el, ctx, owner, map, out, opts);
      else if (name === "pic") await readPicture(el, ctx, owner, map, out, opts);
      else if (name === "graphicFrame") await readFrame(el, ctx, owner, map, out);
    } catch (err) {
      // One unusual shape shouldn't stop the whole slide.
      console.warn("[pptx] shape skipped", err);
      ctx.warnings.add("A few unusual shapes were left out.");
    }
  }
}

async function readShape(sp: Element, ctx: Ctx, owner: Part, map: Map2, out: SlideShape[], opts: { skipPlaceholders: boolean }): Promise<void> {
  const ph = phOf(sp);
  if (ph && opts.skipPlaceholders) return;
  const spPr = kid(sp, "spPr");
  const layoutPh = ph && owner === ctx.slide ? findPh(at(ctx.layout.doc.documentElement, "cSld", "spTree"), ph) : null;
  const masterPh = ph ? findPh(at(ctx.master.doc.documentElement, "cSld", "spTree"), ph) : null;
  let box = boxOf(kid(spPr, "xfrm")) ?? (layoutPh ? boxOf(at(layoutPh, "spPr", "xfrm")) : null) ?? (masterPh ? boxOf(at(masterPh, "spPr", "xfrm")) : null);
  if (!box) return;
  box = map(box);
  const kind = ph ? (phGroup(ph.type) === "title" ? "title" : "body") : "other";
  const text = readText(sp, ctx, { layout: layoutPh, master: masterPh }, kind === "body" && ph && ["dt", "ftr", "sldNum"].includes(ph.type) ? "other" : kind);
  // Footer, date and slide-number placeholders only show when the slide has them.
  const geom = geomOf(spPr);
  const fillDirect = fillOf(spPr, ctx.colors);
  const fill = fillDirect === undefined ? (styleRef(sp, "fillRef", ctx.colors) ?? (layoutPh ? fillOf(at(layoutPh, "spPr"), ctx.colors) ?? null : null)) : fillDirect;
  const line = lineOf(spPr, styleRef(sp, "lnRef", ctx.colors), ctx.colors, geom) ?? null;
  const blip = at(spPr, "blipFill", "blip");
  const imageIdx = blip ? await imageFor(ctx, owner, rel(blip, "embed")) : null;
  if (!text && !fill && !line && imageIdx === null) return;
  const adj = at(spPr, "prstGeom", "avLst", "gd");
  const radius = geom === "roundRect" ? Math.min(0.5, (Number((adj?.getAttribute("fmla") ?? "val 16667").split(" ")[1]) || 16667) / 100000) : 0;
  out.push({
    ...box,
    geom: geom === "line" ? "line" : geom,
    radius,
    fill: imageIdx !== null ? null : fill ?? null,
    line,
    image: imageIdx !== null ? { index: imageIdx, crop: [0, 0, 0, 0] } : null,
    text,
  });
}

async function readPicture(pic: Element, ctx: Ctx, owner: Part, map: Map2, out: SlideShape[], opts: { skipPlaceholders: boolean }): Promise<void> {
  if (phOf(pic) && opts.skipPlaceholders) return;
  const b = boxOf(at(pic, "spPr", "xfrm"));
  if (!b) return;
  const blipFill = kid(pic, "blipFill");
  const index = await imageFor(ctx, owner, rel(kid(blipFill, "blip"), "embed"));
  if (index === null) return;
  const src = kid(blipFill, "srcRect");
  const crop: [number, number, number, number] = [(num(src, "l") ?? 0) / 100000, (num(src, "t") ?? 0) / 100000, (num(src, "r") ?? 0) / 100000, (num(src, "b") ?? 0) / 100000];
  const spPr = kid(pic, "spPr");
  out.push({ ...map(b), geom: geomOf(spPr) === "ellipse" ? "ellipse" : "rect", radius: 0, fill: null, line: lineOf(spPr, null, ctx.colors, "rect") ?? null, image: { index, crop }, text: null });
}

async function readFrame(frame: Element, ctx: Ctx, owner: Part, map: Map2, out: SlideShape[]): Promise<void> {
  const b = boxOf(kid(frame, "xfrm"));
  if (!b) return;
  const box = map(b);
  const data = at(frame, "graphic", "graphicData");
  const tbl = kid(data, "tbl");
  if (tbl) return readTable(tbl, box, ctx, out);
  const uri = data?.getAttribute("uri") ?? "";
  // Charts: drawn from the data cached in the chart part.
  if (/chart/.test(uri)) {
    const chartRel = kids(data).find((k) => k.localName === "chart");
    const target = chartRel ? owner.rels.get(rel(chartRel, "id") ?? "")?.target : null;
    const chartDoc = target ? await xmlAt(ctx.zip, target) : null;
    if (chartDoc) {
      const accents = [1, 2, 3, 4, 5, 6].map((i) => ctx.theme.colors[`accent${i}`]).filter(Boolean) as RGB[];
      const ink = ctx.theme.colors[ctx.colors.map.tx1 ?? "dk1"] ?? [0, 0, 0];
      const shapes = chartShapes(chartDoc, box, accents, ink, familyOf(ctx.theme.minor, ctx.theme).family, (el) => colorIn(el, ctx.colors));
      if (shapes) {
        out.push(...shapes);
        return;
      }
    }
  }
  // SmartArt: PowerPoint keeps a ready-drawn copy of each diagram.
  if (/diagram/.test(uri)) {
    const ids = kids(data).find((k) => k.localName === "relIds");
    const dataPath = ids ? owner.rels.get(rel(ids, "dm") ?? "")?.target : null;
    const dataDoc = dataPath ? await xmlAt(ctx.zip, dataPath) : null;
    const ext = dataDoc ? Array.from(dataDoc.getElementsByTagName("*")).find((e) => e.localName === "dataModelExt") : null;
    const drawingPath = ext ? owner.rels.get(ext.getAttribute("relId") ?? "")?.target : null;
    const drawing = drawingPath ? await part(ctx.zip, drawingPath) : null;
    const tree = drawing ? Array.from(drawing.doc.getElementsByTagName("*")).find((e) => e.localName === "spTree") ?? null : null;
    if (drawing && tree) {
      await readTree(tree, ctx, drawing, (c) => map({ ...c, x: c.x + b.x, y: c.y + b.y }), out, { skipPlaceholders: false });
      return;
    }
  }
  const what = /chart/.test(uri) ? "Chart" : /diagram/.test(uri) ? "Diagram (SmartArt)" : "Embedded object";
  // Some embedded objects carry a picture of themselves.
  const pic = data?.getElementsByTagNameNS(NS_P, "pic")[0];
  if (pic) {
    const blip = pic.getElementsByTagNameNS(NS_A, "blip")[0];
    const index = await imageFor(ctx, owner, rel(blip, "embed"));
    if (index !== null) {
      out.push({ ...box, geom: "rect", radius: 0, fill: null, line: null, image: { index, crop: [0, 0, 0, 0] }, text: null });
      return;
    }
  }
  ctx.warnings.add(`${what}s aren't converted yet; a labelled box marks where they were.`);
  const run: SlideRun = { text: what, size: 12, bold: false, italic: true, underline: false, strike: false, color: [0.45, 0.45, 0.45], alpha: 1, family: "sans", squeeze: 1, baseline: 0 };
  out.push({
    ...box,
    geom: "rect",
    radius: 0,
    fill: { color: [0.95, 0.95, 0.95], alpha: 1 },
    line: { color: [0.75, 0.75, 0.75], alpha: 1, width: 0.75, dash: true, headEnd: false, tailEnd: false },
    image: null,
    text: { paras: [{ runs: [run], align: "ctr", marL: 0, indent: 0, bullet: null, spaceBefore: 0, spaceAfter: 0, line: 1.2, lineFixed: false, emptySize: 12 }], anchor: "ctr", insets: [4, 4, 4, 4], wrap: true, shrink: false, fontScale: 1, lineReduction: 0, vert: 0 },
  });
}

function readTable(tbl: Element, box: Box, ctx: Ctx, out: SlideShape[]): void {
  const cols = kids(at(tbl, "tblGrid"), "gridCol").map((c) => (num(c, "w") ?? 0) / EMU);
  const rows = kids(tbl, "tr");
  const tblPr = kid(tbl, "tblPr");
  const firstRow = tblPr?.getAttribute("firstRow") === "1";
  const bandRow = tblPr?.getAttribute("bandRow") === "1";
  const accent = ctx.theme.colors.accent1 ?? [0.27, 0.45, 0.77];
  const tint = (c: RGB, t: number): RGB => c.map((x) => x + (1 - x) * (1 - t)) as RGB;
  let y = box.y;
  const covered = new Set<string>();
  rows.forEach((tr, r) => {
    const h = (num(tr, "h") ?? 0) / EMU;
    let x = box.x;
    kids(tr, "tc").forEach((tc, c) => {
      const w = cols[c] ?? 0;
      if (tc.getAttribute("hMerge") === "1" || tc.getAttribute("vMerge") === "1" || covered.has(`${r}:${c}`)) {
        x += w;
        return;
      }
      const span = num(tc, "gridSpan") ?? 1;
      const rowSpan = num(tc, "rowSpan") ?? 1;
      for (let i = 0; i < rowSpan; i++) for (let j = 0; j < span; j++) if (i || j) covered.add(`${r + i}:${c + j}`);
      const cw = cols.slice(c, c + span).reduce((a, b) => a + b, 0);
      const ch = rows.slice(r, r + rowSpan).reduce((a, t) => a + (num(t, "h") ?? 0) / EMU, 0);
      const tcPr = kid(tc, "tcPr");
      const direct = fillOf(tcPr, ctx.colors);
      const header = firstRow && r === 0;
      // Without its own fill a cell follows the default table style: accent header, banded rows.
      const fill = direct !== undefined ? direct : header ? { color: accent, alpha: 1 } : bandRow ? { color: tint(accent, (r - (firstRow ? 1 : 0)) % 2 === 0 ? 0.3 : 0.15), alpha: 1 } : null;
      const text = readText(tc, ctx, { layout: null, master: null }, "other");
      if (text) {
        if (header && direct === undefined) for (const p of text.paras) for (const run of p.runs) {
          run.bold = true;
          run.color = [1, 1, 1];
        }
        const m = (k: string, d: number) => (num(tcPr, k) ?? d * EMU) / EMU;
        text.insets = [m("marL", 7.2), m("marT", 3.6), m("marR", 7.2), m("marB", 3.6)];
        text.anchor = (tcPr?.getAttribute("anchor") as SlideText["anchor"]) ?? "t";
      }
      out.push({ x, y, w: cw, h: ch, rot: 0, flipH: false, flipV: false, geom: "rect", radius: 0, fill, line: { color: [1, 1, 1], alpha: 1, width: 1, dash: false, headEnd: false, tailEnd: false }, image: null, text });
      x += w;
    });
    y += h;
  });
}

function backgroundOf(p: Part): { el: Element; owner: Part } | null {
  const bg = at(p.doc.documentElement, "cSld", "bg");
  return bg ? { el: bg, owner: p } : null;
}

async function readBackground(ctx: Ctx): Promise<Slide["background"]> {
  const found = backgroundOf(ctx.slide) ?? backgroundOf(ctx.layout) ?? backgroundOf(ctx.master);
  if (!found) return null;
  const bgPr = kid(found.el, "bgPr");
  if (bgPr) {
    const blip = at(bgPr, "blipFill", "blip");
    if (blip) {
      const index = await imageFor(ctx, found.owner, rel(blip, "embed"));
      if (index !== null) return { image: index };
    }
    const f = fillOf(bgPr, ctx.colors);
    return f ? { color: f.color } : null;
  }
  const ref = kid(found.el, "bgRef");
  const c = ref ? colorIn(ref, ctx.colors) : null;
  return c ? { color: c.color } : null;
}

function readTheme(doc: Document | null): Theme {
  const theme: Theme = { colors: {}, major: "Calibri Light", minor: "Calibri" };
  if (!doc) return theme;
  const scheme = doc.getElementsByTagNameNS(NS_A, "clrScheme")[0];
  for (const c of kids(scheme)) {
    const v = kids(c)[0];
    if (!v) continue;
    theme.colors[c.localName] = v.localName === "sysClr" ? hexRgb(v.getAttribute("lastClr") ?? "000000") : hexRgb(v.getAttribute("val") ?? "000000");
  }
  theme.major = doc.getElementsByTagNameNS(NS_A, "majorFont")[0]?.getElementsByTagNameNS(NS_A, "latin")[0]?.getAttribute("typeface") ?? theme.major;
  theme.minor = doc.getElementsByTagNameNS(NS_A, "minorFont")[0]?.getElementsByTagNameNS(NS_A, "latin")[0]?.getAttribute("typeface") ?? theme.minor;
  return theme;
}

function clrMapOf(el: Element | null): Record<string, string> {
  const map: Record<string, string> = { bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2" };
  if (el) for (const a of Array.from(el.attributes)) map[a.name] = a.value;
  return map;
}

/** Read a .pptx into slides, pictures and notes about anything left out. */
export async function readPptx(data: ArrayBuffer): Promise<{ deck: SlideDeck; images: ArrayBuffer[]; warnings: string[] }> {
  const JSZipCtor = (await import("jszip")).default;
  const zip = await JSZipCtor.loadAsync(data);
  const pres = await part(zip, "ppt/presentation.xml");
  if (!pres) throw new Error("This doesn't look like a PowerPoint file.");
  const root = pres.doc.documentElement;
  const size = kid(root, "sldSz");
  const width = (num(size, "cx") ?? 9144000) / EMU;
  const height = (num(size, "cy") ?? 6858000) / EMU;
  const ids = kids(kid(root, "sldIdLst"), "sldId").map((s) => rel(s, "id"));
  const images: ArrayBuffer[] = [];
  const imageIndex = new Map<string, number>();
  const warnings = new Set<string>();
  const cache = new Map<string, Promise<Part | null>>();
  const load = (path: string) => {
    let p = cache.get(path);
    if (!p) {
      p = part(zip, path);
      cache.set(path, p);
    }
    return p;
  };
  const slides: Slide[] = [];
  for (const [i, id] of ids.entries()) {
    const target = id ? pres.rels.get(id)?.target : null;
    if (!target) continue;
    const slide = await load(target);
    if (!slide) continue;
    if (slide.doc.documentElement.getAttribute("show") === "0") continue; // hidden slide
    const layoutPath = relTarget(slide, "slideLayout");
    const layout = layoutPath ? await load(layoutPath) : null;
    const masterPath = layout ? relTarget(layout, "slideMaster") : null;
    const master = masterPath ? await load(masterPath) : null;
    if (!layout || !master) continue;
    const themePath = relTarget(master, "theme");
    const theme = readTheme(themePath ? (await load(themePath))?.doc ?? null : null);
    let map = clrMapOf(kid(master.doc.documentElement, "clrMap"));
    const override = at(slide.doc.documentElement, "clrMapOvr", "overrideClrMapping");
    if (override) map = clrMapOf(override);
    const ctx: Ctx = {
      zip,
      theme,
      colors: { theme, map },
      master,
      layout,
      slide,
      images,
      imageIndex,
      slideNumber: i + 1,
      defaultText: kid(root, "defaultTextStyle"),
      warnings,
    };
    const shapes: SlideShape[] = [];
    // Behind the slide's own content: the master's and layout's decorations (logos, bars),
    // but not their placeholder prompts.
    const showMaster = (p: Part) => p.doc.documentElement.getAttribute("showMasterSp") !== "0";
    if (showMaster(slide) && showMaster(layout)) await readTree(at(master.doc.documentElement, "cSld", "spTree"), { ...ctx, slide: master }, master, identity, shapes, { skipPlaceholders: true });
    if (showMaster(slide)) await readTree(at(layout.doc.documentElement, "cSld", "spTree"), { ...ctx, slide: layout }, layout, identity, shapes, { skipPlaceholders: true });
    await readTree(at(slide.doc.documentElement, "cSld", "spTree"), ctx, slide, identity, shapes, { skipPlaceholders: false });
    slides.push({ background: await readBackground(ctx), shapes });
  }
  if (!slides.length) throw new Error("There are no slides in this presentation.");
  return { deck: { width, height, slides }, images, warnings: [...warnings] };
}
