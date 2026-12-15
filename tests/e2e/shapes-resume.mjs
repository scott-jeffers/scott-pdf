// Drawing shapes point by point: right-click finishes them, their point handles sit on
// their points, and a finished polyline or perimeter can be drawn on from either end.
// Run: npm run build && npx vite preview --port 4173 & node tests/e2e/shapes-resume.mjs
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const pw = await import("playwright").catch(() => createRequire(import.meta.url)("playwright"));
const here = dirname(fileURLToPath(import.meta.url));
const base = process.env.BASE_URL ?? "http://localhost:4173/";
const shots = process.env.SHOTS; // a folder to save screenshots in
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};

const browser = await pw[process.env.BROWSER ?? "chromium"].launch();
const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: shots ? 2 : 1 });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.addInitScript(() => {
  localStorage.setItem("scottpdf.welcomed", "1");
  if (localStorage.getItem("scottpdf.theme") === null) localStorage.setItem("scottpdf.theme", "dark");
});
await page.goto(base);
await page.setInputFiles("#file-input", join(here, "..", "fixtures", "plan.pdf"));
await page.waitForSelector(".page.rendered", { timeout: 30000 });
await page.waitForSelector("#tool-rail:not([hidden])");
const box = await page.locator(".page").first().boundingBox();
const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
const pick = (tool) => page.evaluate((t) => document.querySelector(`[data-tool="${t}"]`).click(), tool);
const boxes = () => page.$$eval(".page[data-index='0'] .annot-box", (b) => b.length);
const undoTitle = () => page.getAttribute("#undo-btn", "title");

// 1. Right-click finishes a polyline: no page menu, and the shape is saved.
await pick("polyline");
let n = await boxes();
for (const p of [at(0.2, 0.3), at(0.35, 0.45), at(0.5, 0.35)]) await page.mouse.click(...p, { modifiers: ["Alt"] });
await page.mouse.move(...at(0.55, 0.4));
await page.mouse.click(...at(0.55, 0.4), { button: "right" });
await page.waitForTimeout(900);
check(!(await page.$(".context-menu")), "right-click while drawing shows no menu");
check((await boxes()) === n + 1 && /polyline|shape|markup/i.test(await undoTitle()), "right-click finishes a polyline");

// 2. The same for an area and a cloud.
for (const tool of ["m-area", "cloud"]) {
  await pick(tool);
  n = await boxes();
  for (const p of [at(0.6, 0.2), at(0.8, 0.2), at(0.8, 0.35), at(0.62, 0.33)]) await page.mouse.click(...p, { modifiers: ["Alt"] });
  await page.mouse.click(...at(0.7, 0.4), { button: "right" });
  await page.waitForTimeout(900);
  check(!(await page.$(".context-menu")) && (await boxes()) === n + 1, `right-click finishes ${tool}`);
  await page.keyboard.press("Escape");
}

// 3. A perimeter: its point handles are centred on its points.
await pick("m-perimeter");
const perim = [at(0.15, 0.6), at(0.3, 0.8), at(0.5, 0.65)];
for (const p of perim) await page.mouse.click(...p, { modifiers: ["Alt"] });
await page.keyboard.press("Enter");
await page.waitForTimeout(900);
await pick("select");
await page.mouse.click(perim[1][0] + (perim[2][0] - perim[1][0]) * 0.4, perim[1][1] + (perim[2][1] - perim[1][1]) * 0.4);
await page.waitForSelector(".annot-box.selected .vertex-handle");
const handleOff = async () => {
  const hs = await page.$$eval(".annot-box.selected .vertex-handle", (els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }));
  return { hs, off: Math.max(...hs.map((h, i) => Math.hypot(h[0] - perim[i][0], h[1] - perim[i][1]))) };
};
let { hs, off } = await handleOff();
check(hs.length === 3 && off < 1.5, `perimeter handles sit on its points (worst ${off.toFixed(2)}px)`);
// The pointer arrow over every point and mid-side handle (what's under the mouse can be grabbed);
// the move cross stays for the markup's body.
const cursors = await page.$$eval(".annot-box.selected .vertex-handle, .annot-box.selected .vertex-mid", (els) => els.map((e) => {
  const r = e.getBoundingClientRect();
  const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return `${e.className}:${getComputedStyle(top).cursor}`;
}));
check(cursors.length === 5 && cursors.every((c) => /vertex-handle:default$|vertex-mid:copy$/.test(c)), `point handles show the arrow, not the move cross (${cursors.join(", ")})`);
check((await page.$eval(".annot-box.selected", (e) => getComputedStyle(e).cursor)) === "move", "the selected markup's body keeps the move cursor");
if (shots) await page.screenshot({ path: join(shots, "handles-on-points.png"), clip: { x: perim[0][0] - 40, y: perim[2][1] - 60, width: perim[2][0] - perim[0][0] + 80, height: perim[1][1] - perim[2][1] + 120 } });

// 4. Continue drawing (right-click the shape): new points go on the end, saved into the same markup.
const vh = await page.$$eval(".annot-box.selected .vertex-handle", (els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }));
const line = [vh[1][0] + (vh[2][0] - vh[1][0]) * 0.4, vh[1][1] + (vh[2][1] - vh[1][1]) * 0.4];
await page.mouse.click(...line, { button: "right" });
await page.waitForSelector(".context-menu");
const items = await page.$$eval(".context-menu [role=menuitem], .context-menu button", (els) => els.map((e) => e.textContent.trim()));
check(items.some((t) => /^Continue drawing/.test(t)), "a perimeter's menu offers Continue drawing");
await page.getByRole("menuitem", { name: /^Continue drawing/ }).click();
await page.waitForTimeout(300);
check((await page.getAttribute("#pages", "data-tool")) === "m-perimeter", "continuing picks the perimeter tool");
const far = [vh[2][0] + 120, vh[2][1] - 60];
await page.mouse.move(far[0] - 40, far[1], { steps: 4 });
await page.mouse.click(far[0] - 40, far[1], { modifiers: ["Alt"] });
await page.mouse.move(...far, { steps: 4 }); // the side to the pointer is only a preview: right-click doesn't add it
if (shots) await page.screenshot({ path: join(shots, "continue-drawing.png"), clip: { x: vh[0][0] - 40, y: Math.min(far[1], vh[2][1]) - 60, width: far[0] - vh[0][0] + 80, height: vh[1][1] - Math.min(far[1], vh[2][1]) + 120 } });
n = await boxes();
await page.mouse.click(...far, { button: "right" });
await page.waitForTimeout(1000);
const after = await page.$$eval(".annot-box.selected .vertex-handle", (els) => els.length);
check((await boxes()) === n && after === 4, `the points are added to the same perimeter (${after} points, no new markup)`);
check((await page.getAttribute("#pages", "data-tool")) === "select", "it goes back to Select afterwards");
if (shots) await page.screenshot({ path: join(shots, "continued.png"), clip: { x: vh[0][0] - 40, y: Math.min(far[1], vh[2][1]) - 60, width: far[0] - vh[0][0] + 80, height: vh[1][1] - Math.min(far[1], vh[2][1]) + 120 } });

// 5. From the start: right-click the first point's handle.
const first = (await page.$$eval(".annot-box.selected .vertex-handle", (els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })))[0];
await page.mouse.click(...first, { button: "right" });
await page.waitForSelector(".context-menu");
if (shots) await page.screenshot({ path: join(shots, "end-point-menu.png"), clip: { x: first[0] - 60, y: first[1] - 60, width: 300, height: 200 } });
await page.getByRole("menuitem", { name: "Continue drawing from here" }).click();
await page.mouse.click(first[0] - 60, first[1] + 30, { modifiers: ["Alt"] });
await page.keyboard.press("Enter");
await page.waitForTimeout(1000);
const pts = await page.$$eval(".annot-box.selected .vertex-handle", (els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }));
check(pts.length === 5 && Math.hypot(pts[0][0] - (first[0] - 60), pts[0][1] - (first[1] + 30)) < 2, "continuing from the start adds the point before the first one");

// 6. Esc while continuing leaves the shape as it was.
await page.mouse.click(...pts[4], { button: "right" });
await page.getByRole("menuitem", { name: "Continue drawing from here" }).click();
await page.mouse.click(pts[4][0] + 50, pts[4][1] + 50, { modifiers: ["Alt"] });
await page.keyboard.press("Escape");
await page.waitForTimeout(800);
await page.mouse.click(...line);
await page.waitForTimeout(300);
check((await page.$$eval(".annot-box.selected .vertex-handle", (els) => els.length)) === 5, "Esc while continuing leaves it unchanged");

check(errors.length === 0, `no page errors${errors.length ? ": " + errors.join("; ") : ""}`);
await browser.close();
if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
