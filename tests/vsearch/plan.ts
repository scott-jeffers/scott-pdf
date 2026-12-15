// Synthetic floor plans with known symbol positions, for measuring visual search.
// Each sheet has walls, rooms, text, hatching, dimension lines and furniture, with
// symbols placed the way they are on real drawings: receptacles sitting on the wall
// line, copies turned and mirrored, lines running through some of them, and
// look-alike symbols (a plain circle next to a circle with an X) that must not match.

import * as mupdf from "mupdf";

export type Rect = { x: number; y: number; width: number; height: number };
export interface Truth {
  kind: string;
  page: number;
  rect: Rect;
  /** Turned by something other than a quarter turn. */
  odd?: boolean;
  mirrored?: boolean;
  /** Something else is drawn through or touching it. */
  crossed?: boolean;
  /** The copy in the sheet's symbol legend: neither right nor wrong to find. */
  legend?: boolean;
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const K = 0.5523;
const f = (n: number) => (Math.round(n * 1000) / 1000).toString();
function circle(r: number, cx = 0, cy = 0): string {
  const k = r * K;
  return [
    `${f(cx + r)} ${f(cy)} m`,
    `${f(cx + r)} ${f(cy + k)} ${f(cx + k)} ${f(cy + r)} ${f(cx)} ${f(cy + r)} c`,
    `${f(cx - k)} ${f(cy + r)} ${f(cx - r)} ${f(cy + k)} ${f(cx - r)} ${f(cy)} c`,
    `${f(cx - r)} ${f(cy - k)} ${f(cx - k)} ${f(cy - r)} ${f(cx)} ${f(cy - r)} c`,
    `${f(cx + k)} ${f(cy - r)} ${f(cx + r)} ${f(cy - k)} ${f(cx + r)} ${f(cy)} c S`,
  ].join("\n");
}
const line = (x0: number, y0: number, x1: number, y1: number) => `${f(x0)} ${f(y0)} m ${f(x1)} ${f(y1)} l S`;
// Text in the page's top-down space (flip it back upright).
const text = (s: string, x: number, y: number, size: number) => `BT /F1 ${size} Tf 1 0 0 -1 ${f(x)} ${f(y)} Tm (${s}) Tj ET`;

interface Sym {
  /** Drawing around (0,0), in a top-down space. */
  draw: string;
  /** Local box of the ink. */
  box: [number, number, number, number];
}

// Symbols, drawn about their insertion point. Wall-mounted ones have the wall at y = 0
// and stick out into the room (positive y).
export const SYMBOLS: Record<string, Sym> = {
  // Duplex receptacle: circle with two short lines through it, stem to the wall.
  duplex: { draw: [circle(4.5, 0, 7), line(-2, 2.5, -2, 11.5), line(2, 2.5, 2, 11.5), line(0, 0, 0, 2.5)].join("\n"), box: [-4.5, 0, 4.5, 11.5] },
  // Quad receptacle: same circle, four lines. A look-alike of the duplex.
  quad: { draw: [circle(4.5, 0, 7), line(-3, 3.5, -3, 10.5), line(-1, 2.5, -1, 11.5), line(1, 2.5, 1, 11.5), line(3, 3.5, 3, 10.5), line(0, 0, 0, 2.5)].join("\n"), box: [-4.5, 0, 4.5, 11.5] },
  // Ceiling light: circle with an X.
  light: { draw: [circle(6), line(-4.24, -4.24, 4.24, 4.24), line(-4.24, 4.24, 4.24, -4.24)].join("\n"), box: [-6, -6, 6, 6] },
  // Recessed can: a plain circle. Its ink is all inside the light's.
  can: { draw: circle(6), box: [-6, -6, 6, 6] },
  // Smoke detector: circle with SD.
  smoke: { draw: [circle(6), text("SD", -4.4, 2.2, 6)].join("\n"), box: [-6, -6, 6, 6] },
  // Switch: S with a short stem to the wall.
  switch: { draw: [text("S", -2.6, 9.6, 9), line(0, 0, 0, 2.5)].join("\n"), box: [-2.8, 0, 2.8, 9.8] },
  // Three-way switch: S3, whose S is the switch's.
  switch3: { draw: [text("S", -2.6, 9.6, 9), text("3", 3.2, 9.6, 6), line(0, 0, 0, 2.5)].join("\n"), box: [-2.8, 0, 6.6, 9.8] },
  // Data outlet: triangle on a stem.
  data: { draw: [`-4.5 9.5 m 4.5 9.5 l 0 2.5 l h S`, line(0, 0, 0, 2.5)].join("\n"), box: [-4.5, 0, 4.5, 9.5] },
  // Door: leaf and quarter swing, hinge at (0,0), opening 30 along +x, swinging into +y.
  door: { draw: [line(0, 0, 0, 30), `30 0 m 30 ${f(30 * K)} ${f(30 * K)} 30 0 30 c S`].join("\n"), box: [0, 0, 30, 30] },
  // Window tags: hexagons with a type letter. Different letters are different symbols.
  tagA: { draw: [`-6 0 m -3 -5.2 l 3 -5.2 l 6 0 l 3 5.2 l -3 5.2 l h S`, text("A", -2.3, 2.6, 7)].join("\n"), box: [-6, -5.2, 6, 5.2] },
  tagB: { draw: [`-6 0 m -3 -5.2 l 3 -5.2 l 6 0 l 3 5.2 l -3 5.2 l h S`, text("B", -2.3, 2.6, 7)].join("\n"), box: [-6, -5.2, 6, 5.2] },
};

function place(sym: Sym, x: number, y: number, deg: number, mirror: boolean): { ops: string; rect: Rect } {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const m = mirror ? -1 : 1;
  // local (u,v) → (x + c*m*u - s*v, y + s*m*u + c*v)
  const M = [c * m, s * m, -s, c, x, y];
  const [u0, v0, u1, v1] = sym.box;
  const pts = [[u0, v0], [u1, v0], [u0, v1], [u1, v1]].map(([u, v]) => [M[0] * u + M[2] * v + M[4], M[1] * u + M[3] * v + M[5]]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const rect = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  return { ops: `q ${M.map(f).join(" ")} cm\n${sym.draw}\nQ`, rect };
}

export interface Sheet {
  width: number;
  height: number;
  ops: string[];
  truth: Truth[];
}

/** One plan sheet: a grid of rooms with symbols. */
export function makeSheet(seed: number, page: number, opts: { odd?: boolean; small?: boolean } = {}): Sheet {
  const R = rng(seed);
  // ARCH D (36" x 24"), or 17" x 11" for quick tests.
  const W = opts.small ? 1224 : 2592;
  const H = opts.small ? 792 : 1728;
  const ops: string[] = [];
  const truth: Truth[] = [];
  const clash = (r: Rect) => truth.some((t) => t.rect.x < r.x + r.width + 4 && r.x < t.rect.x + t.rect.width + 4 && t.rect.y < r.y + r.height + 4 && r.y < t.rect.y + t.rect.height + 4);
  const add = (kind: string, x: number, y: number, deg: number, mirror = false, extra: Partial<Truth> = {}) => {
    const p = place(SYMBOLS[kind], x, y, deg, mirror);
    // Keep copies apart, so each one can be judged on its own.
    if (clash(p.rect)) return null;
    ops.push(p.ops);
    truth.push({ kind, page, rect: p.rect, mirrored: mirror || undefined, ...extra });
    return p.rect;
  };
  const jitter = () => (R() - 0.5) * 0.9; // off the pixel grid
  ops.push("0 G 0.6 w 1 J 1 j");
  // Sheet border and title block.
  ops.push(`0.8 w 24 24 ${W - 48} ${H - 48} re S`);
  ops.push(line(W - 300, 24, W - 300, H - 24));
  for (let i = 0; i < 6; i++) ops.push(line(W - 300, 200 + i * 120, W - 24, 200 + i * 120));
  ops.push(text("FIRST FLOOR ELECTRICAL PLAN", W - 290, H - 60, 14));
  ops.push(text("SCALE: 1/4\" = 1'-0\"", W - 290, H - 40, 9));
  for (let i = 0; i < 18; i++) ops.push(text(`${i + 1}. GENERAL NOTE TEXT FOR ITEM ${i + 1} SEE SPEC`, W - 290, 60 + i * 9, 6));
  // Symbol legend in the title block, the way real sheets show every symbol once.
  const legendKinds = ["duplex", "quad", "light", "can", "smoke", "switch", "switch3", "data", "tagA", "tagB"];
  legendKinds.forEach((k, i) => {
    const y = 250 + i * 24;
    add(k, W - 270, y - 6, 0, false, { legend: true });
    ops.push(text(k.toUpperCase() + " SYMBOL DESCRIPTION", W - 250, y + 3, 6));
  });
  ops.push("0.6 w");

  // Rooms: a 4 x 3 grid inside the drawing area, double-line walls 6 apart.
  const x0 = 60;
  const y0 = 60;
  const cols = opts.small ? 3 : 6;
  const rows = opts.small ? 2 : 3;
  const rw = (W - 300 - x0 - 40) / cols;
  const rh = (H - y0 - 60) / rows;
  const T = 6;
  ops.push("0.9 w");
  for (let i = 0; i <= cols; i++) {
    const x = x0 + i * rw;
    ops.push(line(x - T / 2, y0 - T / 2, x - T / 2, y0 + rows * rh + T / 2), line(x + T / 2, y0 - T / 2, x + T / 2, y0 + rows * rh + T / 2));
  }
  for (let j = 0; j <= rows; j++) {
    const y = y0 + j * rh;
    ops.push(line(x0 - T / 2, y - T / 2, x0 + cols * rw + T / 2, y - T / 2), line(x0 - T / 2, y + T / 2, x0 + cols * rw + T / 2, y + T / 2));
  }
  ops.push("0.5 w");

  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const L = x0 + i * rw + T / 2; // inside faces
      const Tp = y0 + j * rh + T / 2;
      const Rr = x0 + (i + 1) * rw - T / 2;
      const B = y0 + (j + 1) * rh - T / 2;
      const room = j * cols + i;
      ops.push(text(`ROOM ${100 + room}`, (L + Rr) / 2 - 22, (Tp + B) / 2 + 30, 9));
      ops.push(text(`${Math.round((Rr - L) / 4)}'-0" x ${Math.round((B - Tp) / 4)}'-0"`, (L + Rr) / 2 - 22, (Tp + B) / 2 + 40, 6));
      // Wall-mounted devices: stem on the wall face, pointing into the room.
      const onWall = (kind: string, n: number) => {
        for (let k = 0; k < n; k++) {
          const side = Math.floor(R() * 4);
          const t = 0.15 + R() * 0.7;
          const mir = false;
          void R();
          let r: Rect | null;
          if (side === 0) r = add(kind, L + t * (Rr - L) + jitter(), Tp + jitter() * 0.1, 0, mir);
          else if (side === 1) r = add(kind, Rr + jitter() * 0.1, Tp + t * (B - Tp) + jitter(), 90, mir);
          else if (side === 2) r = add(kind, L + t * (Rr - L) + jitter(), B + jitter() * 0.1, 180, mir);
          else r = add(kind, L + jitter() * 0.1, Tp + t * (B - Tp) + jitter(), 270, mir);
          // Circuit numbers beside receptacles, a little way off, the way they're drawn.
          if (r && (kind === "duplex" || kind === "quad") && R() < 0.5) {
            const n = String(1 + Math.floor(R() * 24));
            const labelX = side === 1 ? r.x - 3 - 2.8 * n.length : side === 3 ? r.x + r.width + 3 : r.x + r.width + 3;
            const labelY = side === 0 ? r.y + r.height + 5 : side === 2 ? r.y - 3 : r.y + r.height / 2 + 2;
            ops.push(text(n, labelX, labelY, 5));
          }
        }
      };
      onWall("duplex", 3 + Math.floor(R() * 3));
      if (R() < 0.6) onWall("quad", 1);
      onWall(R() < 0.5 ? "switch" : "switch3", 1);
      if (R() < 0.5) onWall("switch", 1);
      if (R() < 0.7) onWall("data", 1 + Math.floor(R() * 2));
      // Ceiling devices in a loose grid.
      const ceil = R() < 0.5 ? "light" : "can";
      for (let a = 1; a <= 2; a++)
        for (let b = 1; b <= 2; b++) {
          const cx = L + (a * (Rr - L)) / 3 + jitter() * 6;
          const cy = Tp + (b * (B - Tp)) / 3 + jitter() * 6;
          add(R() < 0.75 ? ceil : ceil === "light" ? "can" : "light", cx, cy, 0);
        }
      if (R() < 0.5) add("smoke", (L + Rr) / 2 + jitter() * 20, Tp + 40 + jitter(), 0);
      // A door in a corner, any of four turns, sometimes mirrored.
      const dk = Math.floor(R() * 4);
      // Mirrored doors hinge on the other side, so they still open into the room.
      const mir = R() < 0.5;
      const d = mir ? 40 : 10;
      const corners = [[L + d, Tp], [Rr, Tp + d], [Rr - d, B], [L, B - d]];
      add("door", corners[dk][0] + jitter(), corners[dk][1] + jitter(), dk * 90, mir);
      // Window tags near the outside walls.
      add(R() < 0.6 ? "tagA" : "tagB", (L + Rr) / 2 + 40 + jitter() * 10, Tp + 20 + jitter(), 0);
      // Furniture and casework: rectangles, some with symbols on them.
      if (R() < 0.5) ops.push(`${f(L + 30)} ${f(B - 60)} 80 36 re S`);
      // Hatched area (a tile floor) in some rooms.
      if (R() < 0.35) {
        const hx = L + (Rr - L) * 0.55;
        const hy = Tp + (B - Tp) * 0.55;
        const hw = 90;
        const hh = 70;
        ops.push(`q 0.3 w ${f(hx)} ${f(hy)} ${hw} ${hh} re W n`);
        for (let d = -hh; d < hw; d += 5) ops.push(line(hx + d, hy + hh, hx + d + hh, hy));
        ops.push(`Q ${f(hx)} ${f(hy)} ${hw} ${hh} re S`);
      }
      // Odd angles: a device on a diagonal wall.
      if (opts.odd && R() < 0.4) {
        const deg = [30, 45, 60][Math.floor(R() * 3)];
        const a = (deg * Math.PI) / 180;
        const cx = L + 60;
        const cy = B - 90;
        ops.push(`0.9 w ${line(cx - 40 * Math.cos(a), cy - 40 * Math.sin(a), cx + 40 * Math.cos(a), cy + 40 * Math.sin(a))} 0.5 w`);
        add("duplex", cx, cy, deg + 180, false, { odd: true });
      }
    }

  // Dimension strings and long leader lines that run across symbols.
  ops.push("0.3 w");
  const dims: number[] = [];
  for (let j = 0; j < rows; j++) {
    const y = y0 + j * rh + rh * (0.3 + R() * 0.4);
    dims.push(y);
    ops.push(line(x0, y, x0 + cols * rw, y));
    for (let i = 0; i <= cols; i++) ops.push(line(x0 + i * rw - 3, y + 3, x0 + i * rw + 3, y - 3));
  }
  ops.push("0.5 w");
  for (const t of truth) if (dims.some((y) => y > t.rect.y - 0.5 && y < t.rect.y + t.rect.height + 0.5) && t.rect.x < x0 + cols * rw) t.crossed = true;
  return { width: W, height: H, ops, truth };
}

export function buildPdf(sheets: Sheet[]): { doc: mupdf.PDFDocument; truth: Truth[] } {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font("Helvetica"));
  const truth: Truth[] = [];
  for (const sh of sheets) {
    const res = doc.addObject({ Font: { F1: font } });
    const contents = `1 0 0 -1 0 ${sh.height} cm\n${sh.ops.join("\n")}`;
    const page = doc.addPage([0, 0, sh.width, sh.height], 0, res, contents);
    doc.insertPage(-1, page);
    truth.push(...sh.truth);
  }
  return { doc, truth };
}

// A scanned copy: each sheet at 200 dpi in grey, slightly blurred, with speckle and
// uneven toner, embedded as an image so there's no vector line work left.
export function scanned(src: mupdf.PDFDocument): mupdf.PDFDocument {
  const d = new mupdf.PDFDocument();
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < src.countPages(); i++) {
    const p = src.loadPage(i);
    const [, , pw, ph] = p.getBounds();
    const z = 200 / 72;
    const pix = p.toPixmap(mupdf.Matrix.scale(z, z), mupdf.ColorSpace.DeviceGray, false, true);
    const w = pix.getWidth();
    const h = pix.getHeight();
    const px = pix.getPixels();
    const g = new Float32Array(w * h);
    for (let k = 0; k < g.length; k++) g[k] = px[k];
    // 3x3 blur
    const b = new Uint8ClampedArray(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let s = 0;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            const yy = y + dy;
            if (xx >= 0 && yy >= 0 && xx < w && yy < h) {
              s += g[yy * w + xx] * (dx || dy ? 1 : 4);
              n += dx || dy ? 1 : 4;
            }
          }
        let v = s / n;
        v = 235 - (255 - v) * (0.75 + 0.2 * Math.sin(x / 300 + y / 500)) + (rnd() - 0.5) * 30;
        if (rnd() < 0.0004) v = 40;
        b[y * w + x] = v;
      }
    const pm = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, w, h], false);
    const dst = pm.getPixels();
    dst.set(b);
    const im = d.addImage(new mupdf.Image(pm));
    const res = d.addObject({ XObject: { Im0: im } });
    const page = d.addPage([0, 0, pw, ph], 0, res, `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`);
    d.insertPage(-1, page);
  }
  return d;
}

