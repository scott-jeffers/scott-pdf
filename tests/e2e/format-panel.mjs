// The Format panel: the selected markup's kind, colour, label and price in a column on the right.
// Run: npm run build && npx vite preview --port 4173 & node tests/e2e/format-panel.mjs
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
});
await page.goto(base);
await page.click('[data-demo="market-4th-site-plans.pdf"]');
await page.waitForSelector(".page.rendered", { timeout: 30000 });
await page.waitForSelector("#tool-rail:not([hidden])");
if (await page.$("dialog[open]")) await page.keyboard.press("Escape");

const before = (await page.locator(".page").first().boundingBox()).width;
await page.keyboard.press("Alt+f");
await page.waitForTimeout(600);
check(!(await page.isHidden("#format-panel")) && (await page.getAttribute("#format-btn", "aria-pressed")) === "true", "Alt+F opens the Format panel");
check(/Select a markup/.test(await page.textContent("#format-panel")), "with nothing selected it says how to pick one");
const panel = await page.locator("#format-panel").boundingBox();
const pg = await page.locator(".page").first().boundingBox();
check(pg.x + pg.width <= panel.x + 1, "the page sits beside the panel, not under it");
console.log("page width", before, "→", pg.width);

const at = (x, y) => [pg.x + pg.width * x, pg.y + pg.height * y];
const pick = (tool) => page.evaluate((t) => document.querySelector(`[data-tool="${t}"]`).click(), tool);
await pick("m-area");
for (const [x, y] of [[0.3, 0.3], [0.45, 0.3], [0.45, 0.45], [0.3, 0.45]]) await page.mouse.click(...at(x, y), { modifiers: ["Alt"] });
await page.keyboard.press("Enter");
await page.waitForTimeout(600);
await page.keyboard.press("Escape");
await page.waitForSelector(".pt-row");
await page.click(".pt-row");
await page.waitForTimeout(700);
const text = () => page.textContent("#format-panel .fp-body");
check(/^Area/.test(await page.textContent(".fp-sub")) && /sq ft/.test(await page.textContent(".fp-value")), "a selected area shows its kind and value");
check((await page.getAttribute('.fp-tile[data-kind="area"]', "aria-pressed")) === "true" && !(await page.isDisabled('.fp-tile[data-kind="perimeter"]')) && (await page.isDisabled('.fp-tile[data-kind="distance"]')), "Measure as: Area is on, Perimeter offered, Length not (more than two points)");

// Price: the total follows the unit price.
await page.fill('[data-act="cost"]', "4.2");
await page.press('[data-act="cost"]', "Enter");
await page.locator('[data-act="cost"]').blur();
await page.waitForTimeout(900);
const total = await page.textContent(".fp-total");
check(/^\$[\d,]+$/.test(total), `a unit price gives a total (${total})`);
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });

// Show the name on the page.
await page.click('.fp-chip[data-show="name"]');
await page.waitForTimeout(900);
check((await page.getAttribute('.fp-chip[data-show="name"]', "aria-pressed")) === "true", "the Name chip adds the name to the label");

// Colour.
await page.click('.fp-swatch[data-color="#2563eb"]');
await page.waitForTimeout(900);
check((await page.getAttribute('.fp-swatch[data-color="#2563eb"]', "aria-pressed")) === "true", "a swatch recolours it");

// Switch to a perimeter: same shape, still selected, price kept.
await page.click('.fp-tile[data-kind="perimeter"]');
await page.waitForTimeout(1200);
check(/^Perimeter/.test(await page.textContent(".fp-sub")) && / ft$/.test((await page.textContent(".fp-value strong")).trim()), "Perimeter switches what it measures and keeps it selected");
const cost = await page.inputValue('[data-act="cost"]'); check(cost === "4.2", `the price stays (${cost})`);
const rows = await page.$$eval(".pt-row .pt-name", (r) => r.map((x) => x.textContent));
check(rows.length === 1 && rows[0] === "Perimeter", "the old area is gone (one markup)");
// And back.
await page.click('.fp-tile[data-kind="area"]');
await page.waitForTimeout(1200);
check(/^Area/.test(await page.textContent(".fp-sub")), "and back to an area");
await page.keyboard.press("Control+z");
await page.waitForTimeout(900);
const rows2 = await page.$$eval(".pt-row .pt-name", (r) => r.map((x) => x.textContent));
check(rows2.length === 1 && rows2[0] === "Perimeter", "one undo takes back one switch");

await page.click("#format-btn");
await page.waitForTimeout(500);
check(await page.isHidden("#format-panel"), "the toolbar button closes it");

check(!errors.length, `no page errors${errors.length ? ": " + errors.join("; ") : ""}`);
await browser.close();
if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nAll passed");
