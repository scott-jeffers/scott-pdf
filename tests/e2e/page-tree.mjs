// The page tree: each page's markups listed under its thumbnail in the Pages panel,
// with a count and measured totals, and a click on a row selects that markup.
// Run: npm run build && npx vite preview --port 4173 & node tests/e2e/page-tree.mjs
import { createRequire } from "node:module";

const pw = await import("playwright").catch(() => createRequire(import.meta.url)("playwright"));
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
  if (location.search.includes("dark")) localStorage.setItem("scottpdf.theme", "dark");
});
await page.goto(base + (process.env.DARK ? "?dark" : ""));
await page.click('[data-demo="market-4th-site-plans.pdf"]');
await page.waitForSelector(".page.rendered", { timeout: 30000 });
await page.waitForSelector("#tool-rail:not([hidden])");
if (await page.$("dialog[open]")) await page.keyboard.press("Escape");
check((await page.$$(".pt-kids")).length === 0, "a page with no markups has no list under it");

const box = await page.locator(".page").first().boundingBox();
const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
const pick = (tool) => page.evaluate((t) => document.querySelector(`[data-tool="${t}"]`).click(), tool);

// Two areas and a length on sheet 1.
await pick("m-area");
for (const [x, y] of [[0.3, 0.3], [0.45, 0.3], [0.45, 0.45], [0.3, 0.45]]) await page.mouse.click(...at(x, y), { modifiers: ["Alt"] });
await page.keyboard.press("Enter");
await page.waitForTimeout(500);
for (const [x, y] of [[0.5, 0.3], [0.6, 0.3], [0.6, 0.4], [0.5, 0.4]]) await page.mouse.click(...at(x, y), { modifiers: ["Alt"] });
await page.keyboard.press("Enter");
await page.waitForTimeout(500);
await page.keyboard.press("Escape");
await pick("m-distance");
await page.mouse.click(...at(0.3, 0.55), { modifiers: ["Alt"] });
await page.mouse.click(...at(0.6, 0.55), { modifiers: ["Alt"] });
await page.waitForTimeout(500);
await page.keyboard.press("Escape");
await page.waitForSelector(".pt-kids .pt-row");
await page.waitForTimeout(600);

const sum = await page.textContent(".pt-kids > summary");
const rows = await page.$$eval(".pt-row", (rs) => rs.map((r) => ({ page: r.dataset.page, name: r.querySelector(".pt-name").textContent, value: r.querySelector(".pt-value")?.textContent ?? "" })));
console.log(sum, rows);
check(rows.length === 3 && rows.every((r) => r.page === "0"), "the three markups are listed under page 1");
check(/^3 markups · [\d,.]+ sq ft · [\d,.]+ ft$/.test(sum), "the summary gives the count and the totals by unit");
check(rows.filter((r) => r.name === "Area" && / sq ft$/.test(r.value)).length === 2 && rows.some((r) => r.name === "Length" && / ft$/.test(r.value)), "rows show each markup's name and value");
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });

// Click a row: that markup gets selected (and its row is marked).
await page.click('[data-tool="select"]').catch(() => pick("select"));
await page.locator(".pt-row").nth(2).click();
await page.waitForTimeout(600);
check(await page.locator(".pt-row").nth(2).evaluate((r) => r.classList.contains("selected")), "a click on a row selects that markup");

// Close the list; it stays closed after another edit.
await page.click(".pt-kids > summary");
await page.keyboard.press("Delete");
await page.waitForTimeout(900);
const open = await page.$eval(".pt-kids", (d) => d.open);
check(!open && (await page.textContent(".pt-kids > summary")).startsWith("2 markups"), "a closed list stays closed and updates after a delete");

check(!errors.length, `no page errors${errors.length ? ": " + errors.join("; ") : ""}`);
await browser.close();
if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nAll passed");
