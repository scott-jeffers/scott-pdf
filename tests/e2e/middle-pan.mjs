// Hold the wheel button and drag to move around: it starts on the first press, the sheet
// follows the cursor 1:1, and the browser's own autoscroll never starts.
// Run: npm run build && npx vite preview --port 4173 & node tests/e2e/middle-pan.mjs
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
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.addInitScript(() => {
  localStorage.setItem("scottpdf.welcomed", "1");
  // Record whether the browser's middle-click default (autoscroll, paste) was cancelled.
  window.__mid = [];
  window.addEventListener("mousedown", (e) => e.button === 1 && window.__mid.push(e.defaultPrevented));
});
await page.goto(base);
await page.setInputFiles("#file-input", join(here, "..", "fixtures", "plan.pdf"));
await page.waitForSelector(".page.rendered", { timeout: 30000 });
await page.waitForSelector("#tool-rail:not([hidden])");
// Zoom in (Ctrl+wheel) so there is room to move around.
await page.mouse.move(700, 450);
await page.keyboard.down("Control");
for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -200);
await page.keyboard.up("Control");
await page.waitForTimeout(500);
await page.evaluate(() => {
  const s = document.getElementById("scroller");
  s.scrollLeft = (s.scrollWidth - s.clientWidth) / 2;
  s.scrollTop = (s.scrollHeight - s.clientHeight) / 2;
});
const scroll = () => page.$eval("#scroller", (s) => [s.scrollLeft, s.scrollTop]);
const sb = await page.locator("#scroller").boundingBox();
const cx = sb.x + sb.width / 2;
const cy = sb.y + sb.height / 2;

/** Middle-drag from the centre through some offsets; returns the worst miss from 1:1, in px. */
async function drag(label, steps = [[-40, -25], [-120, -60], [-200, -150], [60, 90], [150, -40]]) {
  await page.mouse.move(cx, cy);
  const s0 = await scroll();
  await page.mouse.down({ button: "middle" });
  let worst = 0;
  for (const [dx, dy] of steps) {
    await page.mouse.move(cx + dx, cy + dy);
    const [l, t] = await scroll();
    worst = Math.max(worst, Math.abs(s0[0] - dx - l), Math.abs(s0[1] - dy - t));
  }
  const panning = await page.$eval("#scroller", (s) => s.classList.contains("panning"));
  await page.mouse.up({ button: "middle" });
  const s1 = await scroll();
  await page.mouse.move(cx - 300, cy - 200);
  const s2 = await scroll();
  check(worst <= 1, `${label}: first press pans, page follows the cursor 1:1 (worst ${worst.toFixed(1)}px)`);
  check(panning, `${label}: grabbing cursor while panning`);
  check(s1[0] === s2[0] && s1[1] === s2[1], `${label}: stops when the wheel button comes up`);
}

await drag("select tool");
check((await page.evaluate(() => window.__mid)).every(Boolean), "browser autoscroll cancelled");

// While drawing a polyline: panning mid-shape keeps the shape going.
await page.evaluate(() => document.querySelector('[data-tool="polyline"]').click());
await page.mouse.click(cx - 100, cy - 100, { modifiers: ["Alt"] });
await drag("mid-polyline");
const stillDrawing = await page.$$eval(".page svg", (s) => s.length);
await page.keyboard.press("Escape");
check(stillDrawing > 0, "polyline still in progress after panning");

// A handler on the page that cancels pointerdown (which also stops mousedown) can't block it.
await page.evaluate(() => document.getElementById("pages").addEventListener("pointerdown", (e) => e.preventDefault()));
await page.evaluate(() => document.querySelector('[data-tool="select"]')?.click());
await drag("pointerdown cancelled underneath");

// A press with the left button already down still pans.
await page.mouse.move(cx, cy);
const s0 = await scroll();
await page.mouse.down();
await page.mouse.down({ button: "middle" });
await page.mouse.move(cx - 80, cy - 50);
const s1 = await scroll();
await page.mouse.up({ button: "middle" });
await page.mouse.up();
check(Math.abs(s0[0] + 80 - s1[0]) <= 1 && Math.abs(s0[1] + 50 - s1[1]) <= 1, "chorded press (left held) pans");

check(errors.length === 0, `no page errors${errors.length ? ": " + errors.join("; ") : ""}`);
await browser.close();
if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nall passed");
