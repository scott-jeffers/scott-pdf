// @vitest-environment node
// Work saved by older versions (the original file plus a log of edits) must
// still replay in this version, or an update could lose someone's work.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as mupdf from "mupdf";
import { applyEdit } from "../../src/engine/edit";
import { readAnnots } from "../../src/engine/annots";
import { withClock } from "../../src/engine/clock";
import { FORMAT } from "../../src/session";
import type { EditOp } from "../../src/engine/protocol";

const fixture = (name: string) => new URL(`../fixtures/${name}`, import.meta.url);

describe("stored work from older versions", () => {
  it("this version reads the newest stored format", () => {
    expect(FORMAT).toBeGreaterThanOrEqual(2);
  });

  it("replays a 0.2.0 edit log onto the original file", () => {
    const saved = JSON.parse(readFileSync(fixture("history-v2.json"), "utf8")) as { file: string; log: { time: number; op: EditOp }[] };
    const doc = mupdf.Document.openDocument(readFileSync(fixture(saved.file)), "application/pdf").asPDF()!;
    doc.enableJournal();
    for (const entry of saved.log) {
      doc.beginOperation(entry.op.op);
      withClock(entry.time, () => applyEdit(doc, entry.op));
      doc.endOperation();
    }
    expect(doc.countPages()).toBe(2);
    const types = readAnnots(doc, 0).map((a) => a.type).sort();
    expect(types).toEqual(expect.arrayContaining(["Square", "FreeText", "Text", "Polygon", "Line"]));
    expect(doc.loadPage(0).getWidgets().map((w) => w.getName())).toContain("Area");
    const text = doc.loadPage(0).toStructuredText().asText();
    expect(text).toContain("Added text");
    expect(text).toContain("Page 1 of 1");
    // And it can be saved.
    expect(doc.saveToBuffer("garbage=3,compress=yes").asUint8Array().length).toBeGreaterThan(1000);
  });
});
