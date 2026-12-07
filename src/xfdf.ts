// XFDF: the standard XML format for exchanging PDF comments with Acrobat,
// Bluebeam and other PDF apps.

import type { RGB, XfdfAnnot } from "./engine/protocol";

const TAG: Record<string, string> = {
  Text: "text", FreeText: "freetext", Line: "line", Square: "square", Circle: "circle", Polygon: "polygon",
  PolyLine: "polyline", Highlight: "highlight", Underline: "underline", Squiggly: "squiggly", StrikeOut: "strikeout",
  Ink: "ink", Stamp: "stamp",
};
const TYPE = Object.fromEntries(Object.entries(TAG).map(([k, v]) => [v, k]));

const hex = (c: RGB) => "#" + c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
const fromHex = (h: string | null): RGB | undefined => {
  if (!h || !/^#[0-9a-f]{6}$/i.test(h)) return undefined;
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};
const num = (n: number) => String(Math.round(n * 1000) / 1000);
const pairs = (v: number[]) => v.reduce<string[]>((acc, x, i) => (i % 2 ? (acc[acc.length - 1] += "," + num(x), acc) : (acc.push(num(x)), acc)), []).join(";");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function toXfdf(items: XfdfAnnot[], fileName: string): string {
  const out = ['<?xml version="1.0" encoding="UTF-8"?>', '<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">', "<annots>"];
  for (const a of items) {
    const tag = TAG[a.type];
    if (!tag) continue;
    const attrs: [string, string][] = [["page", String(a.page)], ["rect", a.rect.map(num).join(",")]];
    if (a.color) attrs.push(["color", hex(a.color)]);
    if (a.interior) attrs.push(["interior-color", hex(a.interior)]);
    if (a.opacity !== undefined && a.opacity < 1) attrs.push(["opacity", num(a.opacity)]);
    if (a.width !== undefined) attrs.push(["width", num(a.width)]);
    if (a.author) attrs.push(["title", a.author]);
    if (a.date) attrs.push(["date", a.date]);
    if (a.quads) attrs.push(["coords", a.quads.map(num).join(",")]);
    if (a.line && a.line.length === 4) attrs.push(["start", `${num(a.line[0])},${num(a.line[1])}`], ["end", `${num(a.line[2])},${num(a.line[3])}`]);
    if (a.lineEnds) attrs.push(["head", a.lineEnds[0]], ["tail", a.lineEnds[1]]);
    if (a.icon) attrs.push(["icon", a.icon]);
    if (a.cloudy) attrs.push(["style", "cloudy"], ["intensity", "1"]);
    let inner = "";
    if (a.contents) inner += `<contents>${esc(a.contents)}</contents>`;
    if (a.vertices) inner += `<vertices>${pairs(a.vertices)}</vertices>`;
    if (a.ink) inner += `<inklist>${a.ink.map((g) => `<gesture>${pairs(g)}</gesture>`).join("")}</inklist>`;
    if (a.type === "FreeText" && a.fontSize) inner += `<defaultappearance>/Helv ${num(a.fontSize)} Tf</defaultappearance>`;
    out.push(`<${tag} ${attrs.map(([k, v]) => `${k}="${esc(v)}"`).join(" ")}>${inner}</${tag}>`);
  }
  out.push("</annots>", `<f href="${esc(fileName)}"/>`, "</xfdf>");
  return out.join("\n");
}

export function parseXfdf(text: string): XfdfAnnot[] {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("That isn't a valid XFDF file.");
  const annots = doc.getElementsByTagName("annots")[0];
  if (!annots) return [];
  const list = (s: string | null) => (s ?? "").split(/[,;\s]+/).filter(Boolean).map(Number);
  const out: XfdfAnnot[] = [];
  for (const el of Array.from(annots.children)) {
    const type = TYPE[el.localName.toLowerCase()];
    if (!type) continue;
    const rect = list(el.getAttribute("rect"));
    if (rect.length !== 4) continue;
    const a: XfdfAnnot = { page: Number(el.getAttribute("page") ?? 0), type, rect };
    a.color = fromHex(el.getAttribute("color"));
    a.interior = fromHex(el.getAttribute("interior-color"));
    if (el.hasAttribute("opacity")) a.opacity = Number(el.getAttribute("opacity"));
    if (el.hasAttribute("width")) a.width = Number(el.getAttribute("width"));
    a.author = el.getAttribute("title") ?? undefined;
    a.date = el.getAttribute("date") ?? undefined;
    if (el.hasAttribute("coords")) a.quads = list(el.getAttribute("coords"));
    if (el.hasAttribute("start") && el.hasAttribute("end")) a.line = [...list(el.getAttribute("start")), ...list(el.getAttribute("end"))];
    if (el.hasAttribute("head") || el.hasAttribute("tail")) a.lineEnds = [el.getAttribute("head") ?? "None", el.getAttribute("tail") ?? "None"];
    if (el.hasAttribute("icon")) a.icon = el.getAttribute("icon")!;
    if (el.getAttribute("style") === "cloudy") a.cloudy = true;
    for (const child of Array.from(el.children)) {
      const name = child.localName.toLowerCase();
      if (name === "contents") a.contents = child.textContent ?? "";
      else if (name === "contents-richtext" && !a.contents) a.contents = child.textContent?.trim() ?? "";
      else if (name === "vertices") a.vertices = list(child.textContent);
      else if (name === "inklist") a.ink = Array.from(child.children).map((g) => list(g.textContent));
      else if (name === "defaultappearance") {
        const m = /([\d.]+)\s+Tf/.exec(child.textContent ?? "");
        if (m) a.fontSize = Number(m[1]);
      }
    }
    out.push(a);
  }
  return out;
}

/** Comments as a spreadsheet-friendly CSV. */
export function toCsv(rows: { page: number; type: string; author: string; modified: string; contents: string; status: string; replyTo: string }[]): string {
  const cell = (v: string | number) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ["Page", "Type", "Author", "Date", "Status", "Reply to", "Comment"];
  return [head.join(","), ...rows.map((r) => [r.page, r.type, r.author, r.modified, r.status, r.replyTo, r.contents].map(cell).join(","))].join("\r\n");
}
