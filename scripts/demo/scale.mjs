// Stamp ScottPDF page scales (/SPDFScale [unitsPerPoint unit label]) into a PDF, one spec per page.
// Usage: node scripts/demo/scale.mjs IN.pdf OUT.pdf "FEET_PER_INCH|LABEL" ...
import * as mupdf from "mupdf";
import fs from "fs";
const [,, inp, out, ...specs] = process.argv; // spec: "ftPerInch|label"
const doc = mupdf.Document.openDocument(fs.readFileSync(inp), "application/pdf").asPDF();
specs.forEach((spec, i) => {
  const [per, label] = spec.split("|");
  const arr = doc.newArray();
  arr.push(Number(per) / 72);
  arr.push(doc.newString("ft"));
  arr.push(doc.newString(label));
  doc.findPage(i).put("SPDFScale", arr);
});
fs.writeFileSync(out, doc.saveToBuffer("garbage=compact,compress").asUint8Array());
