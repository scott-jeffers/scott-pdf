// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { linkSheets } from "../../src/engine/sheets";

const fixture = (n: string) => readFileSync(join(__dirname, "..", "fixtures", n));

describe("linkSheets", () => {
  it("links to another file of a set by its exact name, even with spaces, # or %", () => {
    const name = "Structural #2 100% set.pdf";
    const doc = new mupdf.PDFDocument(fixture("set-architectural.pdf"));
    const made = linkSheets(doc, [{ page: 0, number: "A-101" }, { page: 1, number: "A-102" }], [{ number: "S-201", file: name, page: 0 }]);
    expect(made).toBeGreaterThan(0);
    const back = new mupdf.PDFDocument(doc.saveToBuffer("").asUint8Array().slice());
    const uris: string[] = [];
    for (let i = 0; i < back.countPages(); i++) for (const l of back.loadPage(i).getLinks()) uris.push(l.getURI());
    const files = uris.filter((u) => u.startsWith("file:")).map((u) => decodeURIComponent(/^file:(.*?)(?:#page=\d+)?$/.exec(u)![1]));
    expect(files.length).toBeGreaterThan(0);
    expect(new Set(files)).toEqual(new Set([name]));
  });
});
