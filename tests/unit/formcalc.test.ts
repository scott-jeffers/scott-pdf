import { describe, expect, it } from "vitest";
import { calcScript, checkValue, evaluate, formatScripts, formatValue, parseCalc, parseFormat, parseValidate, runCalc, validateScript } from "../../src/engine/formcalc";

describe("form calculations", () => {
  it("reads and writes Acrobat's simple calculations", () => {
    const c = parseCalc('AFSimple_Calculate("SUM", new Array ("Line 1", "Line 2"));');
    expect(c).toEqual({ kind: "simple", op: "SUM", fields: ["Line 1", "Line 2"] });
    expect(parseCalc(calcScript(c!))).toEqual(c);
  });

  it("reads and writes simplified field notation", () => {
    const c = { kind: "formula" as const, expr: "Qty * Unit\\ Price + 5" };
    const js = calcScript(c);
    expect(js).toContain('AFMakeNumber(getField("Unit Price").value)');
    expect(parseCalc(js)).toEqual(c);
  });

  it("evaluates formulas safely", () => {
    const v: Record<string, number> = { Qty: 3, "Unit Price": 2.5 };
    expect(evaluate("Qty * Unit\\ Price + 5", (n) => v[n])).toBe(12.5);
    expect(evaluate("(1 + 2) * -3 / 2", () => 0)).toBe(-4.5);
    expect(() => evaluate("alert(1)", () => 0)).toThrow();
    expect(() => evaluate("1 +", () => 0)).toThrow();
  });

  it("runs simple operations", () => {
    const vals: Record<string, number[]> = { a: [2], b: [3], c: [] };
    const run = (op: "SUM" | "PRD" | "AVG" | "MIN" | "MAX") => runCalc({ kind: "simple", op, fields: ["a", "b", "c"] }, (n) => vals[n]);
    expect([run("SUM"), run("PRD"), run("AVG"), run("MIN"), run("MAX")]).toEqual([5, 6, 2.5, 2, 3]);
  });
});

describe("formats and validation", () => {
  it("round-trips number formats", () => {
    const f = parseFormat('AFNumber_Format(2, 0, 0, 0, "$", true);');
    expect(f).toMatchObject({ kind: "number", decimals: 2, currency: "$", currencyFirst: true });
    expect(parseFormat(formatScripts(f!).F)).toEqual(f);
    expect(formatValue("1234.5", f)).toBe("$1,234.50");
    expect(formatValue("-3", f)).toBe("-$3.00");
  });

  it("formats percent and special formats", () => {
    expect(formatValue("0.155", { kind: "percent", decimals: 1, separator: 0 })).toBe("15.5%");
    expect(formatValue("5551234567", { kind: "special", which: 2 })).toBe("(555) 123-4567");
    expect(formatValue("123456789", { kind: "special", which: 3 })).toBe("123-45-6789");
  });

  it("checks typed values", () => {
    const money = { kind: "number" as const, decimals: 2, separator: 0 as const, negative: 0 as const, currency: "$", currencyFirst: true };
    expect(checkValue("$1,200.50", money, null)).toEqual({ value: "1200.5" });
    expect(checkValue("abc", money, null)).toHaveProperty("error");
    expect(checkValue("15%", { kind: "percent", decimals: 0, separator: 0 }, null)).toEqual({ value: "0.15" });
    expect(checkValue("12", null, { min: 1, max: 10 })).toHaveProperty("error");
    expect(checkValue("7", null, { min: 1, max: 10 })).toEqual({ value: "7" });
    expect(checkValue("555-123-4567", { kind: "special", which: 2 }, null)).toEqual({ value: "5551234567" });
  });

  it("round-trips range validation", () => {
    expect(parseValidate(validateScript({ min: 0, max: 100 }))).toEqual({ min: 0, max: 100 });
    expect(parseValidate("AFRange_Validate(false, 0, true, 5);")).toEqual({ max: 5 });
  });
});
