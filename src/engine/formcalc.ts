// Form calculations, number formats and validation, compatible with the
// standard Acrobat form scripts (AFSimple_Calculate, AFNumber_Format,
// AFRange_Validate, simplified field notation…). We never run a PDF's own
// JavaScript: we recognise these standard calls and do the same work here.
// Shared by the engine (recalculating) and the page (formatting, checking).

export type CalcOp = "SUM" | "PRD" | "AVG" | "MIN" | "MAX";

export type CalcSpec = { kind: "simple"; op: CalcOp; fields: string[] } | { kind: "formula"; expr: string };

export type FormatSpec =
  | { kind: "number"; decimals: number; separator: 0 | 1 | 2 | 3 | 4; currency: string; currencyFirst: boolean; negative: 0 | 1 | 2 | 3 }
  | { kind: "percent"; decimals: number; separator: 0 | 1 | 2 | 3 | 4 }
  | { kind: "date"; pattern: string }
  | { kind: "special"; which: 0 | 1 | 2 | 3 };

export interface ValidateSpec {
  min?: number;
  max?: number;
}

export type ButtonAction = { kind: "print" } | { kind: "reset" } | { kind: "url"; url: string } | { kind: "page"; page: number } | { kind: "none" };

const SPECIAL_NAMES = ["ZIP code", "ZIP+4", "Phone number", "Social Security number"];
export const specialName = (n: number): string => SPECIAL_NAMES[n] ?? "Special";

// ---- Reading the standard scripts --------------------------------------------

function args(src: string): string[] {
  // Split a call's arguments on top-level commas, keeping quoted strings whole.
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  let quote = "";
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      cur += c;
      if (c === "\\") cur += src[++i] ?? "";
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === "(" || c === "[") {
      depth++;
      cur += c;
    } else if (c === ")" || c === "]") {
      depth--;
      cur += c;
    } else if (c === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function unquote(s: string): string {
  const m = /^(["'])([\s\S]*)\1$/.exec(s.trim());
  return m ? m[2].replace(/\\(.)/g, "$1") : s.trim();
}

function call(js: string, name: string): string[] | null {
  const i = js.indexOf(name + "(");
  if (i < 0) return null;
  let depth = 0;
  let quote = "";
  const start = i + name.length + 1;
  for (let j = start; j < js.length; j++) {
    const c = js[j];
    if (quote) {
      if (c === "\\") j++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "(") depth++;
    else if (c === ")") {
      if (depth === 0) return args(js.slice(start, j));
      depth--;
    }
  }
  return null;
}

const bool = (s: string | undefined) => s?.trim() === "true";
const num = (s: string | undefined, d = 0) => {
  const n = Number(s);
  return Number.isFinite(n) ? n : d;
};

export function parseCalc(js: string | undefined): CalcSpec | null {
  if (!js) return null;
  const sfn = /BVCALC([\s\S]*?)EVCALC/.exec(js);
  if (sfn) return { kind: "formula", expr: sfn[1].trim() };
  const a = call(js, "AFSimple_Calculate");
  if (a && a.length >= 2) {
    const op = unquote(a[0]).toUpperCase() as CalcOp;
    if (!["SUM", "PRD", "AVG", "MIN", "MAX"].includes(op)) return null;
    let list = a[1].replace(/^new\s+Array\s*\(|^\[|\)$|\]$/g, "");
    if (/^\s*["']/.test(list)) return { kind: "simple", op, fields: args(list).map(unquote).filter(Boolean) };
    // A single string with comma-separated names.
    list = unquote(a[1]);
    return { kind: "simple", op, fields: list.split(",").map((s) => s.trim()).filter(Boolean) };
  }
  return null;
}

export function parseFormat(js: string | undefined): FormatSpec | null {
  if (!js) return null;
  let a = call(js, "AFNumber_Format");
  if (a)
    return {
      kind: "number",
      decimals: num(a[0], 2),
      separator: num(a[1]) as 0,
      negative: num(a[2]) as 0,
      currency: unquote(a[4] ?? '""'),
      currencyFirst: a[5] === undefined ? true : bool(a[5]),
    };
  a = call(js, "AFPercent_Format");
  if (a) return { kind: "percent", decimals: num(a[0], 0), separator: num(a[1]) as 0 };
  a = call(js, "AFDate_FormatEx") ?? call(js, "AFDate_Format");
  if (a) return { kind: "date", pattern: /^\d+$/.test(a[0]) ? "mm/dd/yyyy" : unquote(a[0]) };
  a = call(js, "AFSpecial_Format");
  if (a) return { kind: "special", which: num(a[0]) as 0 };
  return null;
}

export function parseValidate(js: string | undefined): ValidateSpec | null {
  if (!js) return null;
  const a = call(js, "AFRange_Validate");
  if (!a) return null;
  const v: ValidateSpec = {};
  if (bool(a[0])) v.min = num(a[1]);
  if (bool(a[2])) v.max = num(a[3]);
  return v.min === undefined && v.max === undefined ? null : v;
}

// ---- Writing them -------------------------------------------------------------

const q = (s: string) => JSON.stringify(s);

export function calcScript(c: CalcSpec): string {
  if (c.kind === "simple") return `AFSimple_Calculate(${q(c.op)}, new Array (${c.fields.map(q).join(", ")}));`;
  // Simplified field notation, the form Acrobat itself writes and shows for editing.
  const names = formulaFields(c.expr);
  const js = c.expr.replace(/((?:[A-Za-z_]|\\.)(?:[A-Za-z0-9_.]|\\.)*)/g, (m) => {
    const name = m.replace(/\\(.)/g, "$1");
    return names.includes(name) ? `AFMakeNumber(getField(${q(name)}).value)` : m;
  });
  return `/** BVCALC ${c.expr} EVCALC **/ event.value = ${js};`;
}

export function formatScripts(f: FormatSpec): { F: string; K: string } {
  switch (f.kind) {
    case "number":
      return {
        F: `AFNumber_Format(${f.decimals}, ${f.separator}, ${f.negative}, 0, ${q(f.currency)}, ${f.currencyFirst});`,
        K: `AFNumber_Keystroke(${f.decimals}, ${f.separator}, ${f.negative}, 0, ${q(f.currency)}, ${f.currencyFirst});`,
      };
    case "percent":
      return { F: `AFPercent_Format(${f.decimals}, ${f.separator});`, K: `AFPercent_Keystroke(${f.decimals}, ${f.separator});` };
    case "date":
      return { F: `AFDate_FormatEx(${q(f.pattern)});`, K: `AFDate_KeystrokeEx(${q(f.pattern)});` };
    case "special":
      return { F: `AFSpecial_Format(${f.which});`, K: `AFSpecial_Keystroke(${f.which});` };
  }
}

export function validateScript(v: ValidateSpec): string {
  return `AFRange_Validate(${v.min !== undefined}, ${v.min ?? 0}, ${v.max !== undefined}, ${v.max ?? 0});`;
}

// ---- Numbers ----------------------------------------------------------------

/** Read a number the way AFMakeNumber does: ignores currency, spaces and separators. */
export function toNumber(value: string, decimalComma = false): number | null {
  let s = String(value ?? "").trim();
  if (!s) return null;
  const negative = /^\(.*\)$/.test(s) || /^-|-$/.test(s.replace(/[^\d\-().,]/g, ""));
  s = s.replace(/[^\d.,]/g, "");
  if (decimalComma) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  if (!s || s === ".") return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

const decimalCommaSep = (sep: number) => sep === 2 || sep === 3;

/** Show a stored value using the field's format, as Acrobat would. */
export function formatValue(value: string, f: FormatSpec | null | undefined): string {
  if (!f || value === "" || value == null) return value ?? "";
  if (f.kind === "number" || f.kind === "percent") {
    const n = toNumber(value);
    if (n === null) return value;
    const shown = f.kind === "percent" ? n * 100 : n;
    const sep = f.separator;
    const abs = Math.abs(shown).toFixed(f.decimals);
    let [int, frac] = abs.split(".");
    const group = sep === 0 ? "," : sep === 2 ? "." : sep === 4 ? "'" : "";
    if (group) int = int.replace(/\B(?=(\d{3})+(?!\d))/g, group);
    const dec = decimalCommaSep(sep) ? "," : ".";
    let out = frac !== undefined ? `${int}${dec}${frac}` : int;
    if (f.kind === "percent") out += "%";
    else if (f.currency) out = f.currencyFirst ? f.currency + out : out + f.currency;
    if (shown < 0 && Number(abs) !== 0) {
      const neg = f.kind === "number" ? f.negative : 0;
      out = neg === 2 || neg === 3 ? `(${out})` : `-${out}`;
    }
    return out;
  }
  if (f.kind === "special") {
    const d = String(value).replace(/\D/g, "");
    if (f.which === 0 && d.length === 5) return d;
    if (f.which === 1 && d.length === 9) return `${d.slice(0, 5)}-${d.slice(5)}`;
    if (f.which === 2 && d.length === 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
    if (f.which === 2 && d.length === 7) return `${d.slice(0, 3)}-${d.slice(3)}`;
    if (f.which === 3 && d.length === 9) return `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`;
    return value;
  }
  return value;
}

/**
 * Check what someone typed. Returns the value to store (numbers are stored
 * plainly, e.g. "1234.5") or an error message.
 */
export function checkValue(raw: string, f: FormatSpec | null | undefined, v: ValidateSpec | null | undefined): { value: string } | { error: string } {
  const text = raw.trim();
  if (!text) return { value: "" };
  let value = raw;
  if (f && (f.kind === "number" || f.kind === "percent")) {
    const n = toNumber(text, decimalCommaSep(f.separator));
    const rest = text.split(f.kind === "number" && f.currency ? f.currency : "%").join("");
    if (n === null || /[a-z]/i.test(rest)) return { error: "Enter a number." };
    // "15%" and "15" both mean 15 percent; "0.15" means 15 percent too.
    const stored = f.kind === "percent" ? (/%/.test(text) || Math.abs(n) > 1 ? n / 100 : n) : n;
    value = String(Number(stored.toFixed(10)));
  } else if (f?.kind === "special") {
    const d = text.replace(/\D/g, "");
    const need = [[5], [9], [7, 10], [9]][f.which];
    if (!need.includes(d.length) || /[a-z]/i.test(text)) return { error: `Enter a valid ${specialName(f.which).toLowerCase()}.` };
    value = d;
  }
  if (v && (v.min !== undefined || v.max !== undefined)) {
    const n = toNumber(value);
    if (n === null) return { error: "Enter a number." };
    if (v.min !== undefined && n < v.min) return { error: v.max !== undefined ? `Enter a number from ${v.min} to ${v.max}.` : `Enter a number of at least ${v.min}.` };
    if (v.max !== undefined && n > v.max) return { error: v.min !== undefined ? `Enter a number from ${v.min} to ${v.max}.` : `Enter a number no more than ${v.max}.` };
  }
  return { value };
}

// ---- Calculating ------------------------------------------------------------

type Token = { t: "num"; v: number } | { t: "name"; v: string } | { t: "op"; v: string };

function tokenize(expr: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const c = expr[i];
    if (/\s/.test(c)) {
      i++;
    } else if (/[\d.]/.test(c) && !(c === "." && !/\d/.test(expr[i + 1] ?? ""))) {
      const m = /^\d*\.?\d+(?:e[+-]?\d+)?|^\d+\.?/i.exec(expr.slice(i))!;
      out.push({ t: "num", v: Number(m[0]) });
      i += m[0].length;
    } else if ("+-*/()".includes(c)) {
      out.push({ t: "op", v: c });
      i++;
    } else if (/[A-Za-z_\\]/.test(c)) {
      let name = "";
      while (i < expr.length && /[A-Za-z0-9_.\\]/.test(expr[i])) {
        if (expr[i] === "\\") {
          name += expr[i + 1] ?? "";
          i += 2;
        } else name += expr[i++];
      }
      out.push({ t: "name", v: name });
    } else throw new Error(`Unexpected “${c}” in the formula.`);
  }
  return out;
}

/** Field names a formula uses. */
export function formulaFields(expr: string): string[] {
  try {
    return [...new Set(tokenize(expr).filter((t) => t.t === "name").map((t) => t.v))];
  } catch {
    return [];
  }
}

/** Evaluate + - * / and parentheses over numbers and field values. Throws on a bad formula. */
export function evaluate(expr: string, lookup: (name: string) => number): number {
  const tokens = tokenize(expr);
  let pos = 0;
  const peek = () => tokens[pos];
  const expect = (v: string) => {
    const t = tokens[pos++];
    if (!t || t.t !== "op" || t.v !== v) throw new Error(`Expected “${v}” in the formula.`);
  };
  const primary = (): number => {
    const t = tokens[pos++];
    if (!t) throw new Error("The formula ends too soon.");
    if (t.t === "num") return t.v;
    if (t.t === "name") return lookup(t.v);
    if (t.v === "(") {
      const v = sum();
      expect(")");
      return v;
    }
    if (t.v === "-") return -primary();
    if (t.v === "+") return primary();
    throw new Error(`Unexpected “${t.v}” in the formula.`);
  };
  const product = (): number => {
    let v = primary();
    for (let t = peek(); t && t.t === "op" && (t.v === "*" || t.v === "/"); t = peek()) {
      pos++;
      const r = primary();
      v = t.v === "*" ? v * r : r === 0 ? 0 : v / r; // Acrobat gives an empty result for ÷0; 0 is friendlier
    }
    return v;
  };
  const sum = (): number => {
    let v = product();
    for (let t = peek(); t && t.t === "op" && (t.v === "+" || t.v === "-"); t = peek()) {
      pos++;
      const r = product();
      v = t.v === "+" ? v + r : v - r;
    }
    return v;
  };
  const v = sum();
  if (pos < tokens.length) throw new Error("The formula has something extra at the end.");
  return v;
}

/** Check a formula is well-formed and uses only known fields. Returns an error message or null. */
export function checkFormula(expr: string, known: Set<string>): string | null {
  try {
    evaluate(expr, () => 1);
  } catch (err) {
    return (err as Error).message;
  }
  const missing = formulaFields(expr).filter((n) => !known.has(n));
  return missing.length ? `No field named ${missing.map((m) => `“${m}”`).join(", ")}. Names are case-sensitive; put a backslash before spaces (e.g. Unit\\ Price).` : null;
}

/** The fields a calculation reads. */
export function calcInputs(c: CalcSpec): string[] {
  return c.kind === "simple" ? c.fields : formulaFields(c.expr);
}

/** Run one calculation. `values` gives the fields' numbers; `prefix` matches "Group" to "Group.a", "Group.b"… */
export function runCalc(c: CalcSpec, values: (name: string) => number[]): number {
  if (c.kind === "formula") return evaluate(c.expr, (n) => values(n).reduce((a, b) => a + b, 0));
  const nums = c.fields.flatMap(values);
  switch (c.op) {
    case "SUM":
      return nums.reduce((a, b) => a + b, 0);
    case "PRD":
      return nums.length ? nums.reduce((a, b) => a * b, 1) : 0;
    case "AVG":
      return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
    case "MIN":
      return nums.length ? Math.min(...nums) : 0;
    case "MAX":
      return nums.length ? Math.max(...nums) : 0;
  }
}

/** Store a calculated number plainly, without float noise (0.1 + 0.2 → "0.3"). */
export function numberString(n: number): string {
  if (!Number.isFinite(n)) return "";
  return String(Number(n.toFixed(10)));
}
