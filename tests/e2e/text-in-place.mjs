// Editing page text in place: a thin outline round just the text, in its own font and size,
// the cursor where you clicked (nothing selected), and a chip with B, I, colour and Done.
// Run: npm run build && npx vite preview --port 4173 & node tests/e2e/text-in-place.mjs
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const pw = await import("playwright").catch(() => createRequire(import.meta.url)("playwright"));
const here = dirname(fileURLToPath(import.meta.url));
const base = process.env.BASE_URL ?? "http://localhost:4173/";
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};

const browser = await pw[process.env.BROWSER ?? "chromium"].launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block", deviceScaleFactor: Number(process.env.DPR ?? 1) });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.addInitScript(() => {
  localStorage.setItem("scottpdf.welcomed", "1");
  localStorage.setItem("scottpdf.author", "Tester");
});
await page.goto(base);
await page.setInputFiles("#file-input", join(here, "..", "fixtures", "report.pdf"));
await page.waitForSelector(".page.rendered", { timeout: 30000 });
await page.waitForSelector("#tool-rail:not([hidden])");
if (await page.$("dialog[open]")) await page.keyboard.press("Escape");
const pg = await page.locator(".page").first().boundingBox();
const k = pg.width / 612;
const at = (x, y) => [pg.x + x * k, pg.y + y * k];
const pick = (tool) => page.evaluate((t) => document.querySelector(`[data-tool="${t}"]`).click(), tool);

// The title "Section 1: Findings" (Helvetica-Bold 24pt, x 40–242, y 16–46): click inside "Findings".
await pick("edit-text");
await page.mouse.click(...at(185, 33));
await page.waitForSelector(".text-editor.paragraph");
await page.waitForTimeout(400);
const sel = await page.evaluate(() => {
  const s = getSelection();
  const ed = document.querySelector(".text-editor.paragraph");
  const r = s.getRangeAt(0);
  const pre = document.createRange();
  pre.selectNodeContents(ed);
  pre.setEnd(r.startContainer, r.startOffset);
  return { collapsed: s.isCollapsed, offset: pre.toString().length, text: ed.textContent, style: getComputedStyle(ed), size: getComputedStyle(ed).fontSize, weight: getComputedStyle(ed).fontWeight, bg: getComputedStyle(ed).boxShadow };
});
console.log(sel.offset, sel.text, sel.size, sel.weight);
check(sel.collapsed && sel.offset >= 12 && sel.offset <= 16, `the cursor lands where you clicked, nothing selected (at ${sel.offset} of "${sel.text}")`);
const chipText = await page.textContent(".text-chip .tc-font");
const pt = parseFloat(/([\d.]+) pt/.exec(chipText)?.[1] ?? "0");
check(sel.weight === "700" && pt > 18 && Math.abs(parseFloat(sel.size) - pt) < 0.6, `the text keeps its own size and weight (${chipText})`);
const looks = await page.$eval(".text-editor.paragraph", (e) => [getComputedStyle(e).backgroundColor, getComputedStyle(e).color]);
check(looks[0] !== "rgb(255, 255, 255)" && looks[1] === "rgb(255, 255, 255)", `white text on the red band stays white on red (${looks.join(" / ")})`);
const edBox = await page.locator(".text-editor.paragraph").boundingBox();
check(edBox.height / k < 34 && edBox.width / k < 210, `the box hugs the line (${Math.round(edBox.width / k)}×${Math.round(edBox.height / k)} pt)`);
const chip = await page.locator(".text-chip").boundingBox();
check(chip && (chip.y + chip.height <= edBox.y + 1 || chip.y >= edBox.y + edBox.height - 1) && /Helvetica-Bold · [\d.]+ pt/.test(await page.textContent(".text-chip")), "a chip beside the text (above, or below near the page top) shows the font and size");
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, clip: { x: pg.x, y: pg.y, width: 560, height: 200 } });

// Type at the cursor; clicking B on the chip doesn't end editing.
await page.keyboard.type("Key ");
await page.click(".text-chip .tc-b");
check(await page.$(".text-editor.paragraph").then(Boolean), "clicking B keeps the text open");
check((await page.$eval(".text-editor.paragraph", (e) => getComputedStyle(e).fontWeight)) === "400", "B turns bold off");
await page.click(".text-chip .tc-b");
// Esc cancels.
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
check(!(await page.$(".text-editor.paragraph")), "Esc closes it");

// Again, and Done saves.
await page.mouse.click(...at(185, 33));
await page.waitForSelector(".text-editor.paragraph");
await page.waitForTimeout(300);
await page.keyboard.type("Key ");
await page.click(".text-chip .tc-done");
await page.waitForTimeout(1200);
await page.mouse.click(...at(60, 33));
await page.waitForSelector(".text-editor.paragraph");
const saved = await page.textContent(".text-editor.paragraph");
const want = sel.text.slice(0, sel.offset) + "Key " + sel.text.slice(sel.offset);
await page.keyboard.press("Escape");
check(saved === want, `Done saves the text typed at the cursor ("${saved}")`);

check(!errors.length, `no page errors${errors.length ? ": " + errors.join("; ") : ""}`);
await browser.close();
if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nAll passed");
