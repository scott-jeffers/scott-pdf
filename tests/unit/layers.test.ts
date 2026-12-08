import { describe, expect, it } from "vitest";
import { filterContent } from "../../src/engine/extras";

describe("layer flattening", () => {
  const hide = (names: string[]) => (n: string) => names.includes(n);
  it("drops hidden layers, keeps visible ones balanced", () => {
    const src = "q /OC /a BDC (hidden) Tj /OC /b BDC (nested) Tj EMC EMC /OC /c BDC (shown \\) still) Tj EMC Q";
    const out = filterContent(src, hide(["a"]), () => false);
    expect(out).not.toContain("hidden");
    expect(out).not.toContain("nested");
    expect(out).toContain("(shown \\) still) Tj");
    expect((out.match(/BMC|BDC/g) ?? []).length).toBe((out.match(/EMC/g) ?? []).length);
  });
  it("keeps inline images whole and drops hidden XObjects", () => {
    const src = "BI /W 2 /H 1 /BPC 8 /CS /G ID ÿ EI\x00 EI Q /Im1 Do /Im2 Do /Span <</MCID 0>> BDC EMC";
    const out = filterContent(src, () => false, hide(["Im1"]));
    expect(out).toContain("ID ÿ EI\x00 EI");
    expect(out).not.toContain("/Im1 Do");
    expect(out).toContain("/Im2 Do");
    expect(out).toContain("/Span <</MCID 0>> BDC");
  });
});
