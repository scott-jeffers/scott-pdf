// Moving a markup shows the markup itself following the pointer (fill, outline, label),
// not only its selection box: nothing stays behind in the old spot, and nothing blinks
// when the button comes up.
// Run: npm run build && npx vite preview --port 4173 & node tests/e2e/move-live.mjs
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
await page.addInitScript(() => localStorage.setItem("scottpdf.welcomed", "1"));
// THROTTLE=6 slows the CPU down (Chromium only), as on a slow computer.
if (process.env.THROTTLE) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.THROTTLE) });
await page.goto(base);
await page.setInputFiles("#file-input", join(here, "..", "fixtures", "plan.pdf"));
await page.waitForSelector(".page.rendered", { timeout: 30000 });
await page.waitForSelector("#tool-rail:not([hidden])");
const box = await page.locator(".page").first().boundingBox();
const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
const pick = (tool) => page.evaluate((t) => document.querySelector(`[data-tool="${t}"]`).click(), tool);
const boxes = () => page.$$eval(".page[data-index='0'] .annot-box", (b) => b.length);
const lifted = () => page.$$eval(".lifted-markup", (c) => c.length);

/** How strongly green each spot looks on screen (the area's fill), averaged over 7×7 px. */
async function green(spots) {
  const png = (await page.screenshot()).toString("base64");
  return page.evaluate(
    async ({ png, spots }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${png}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const k = img.width / innerWidth;
      return spots.map(([x, y]) => {
        const d = ctx.getImageData(Math.round(x * k) - 3, Math.round(y * k) - 3, 7, 7).data;
        let g = 0;
        for (let i = 0; i < d.length; i += 4) g += d[i + 1] - (d[i] + d[i + 2]) / 2;
        return g / (d.length / 4);
      });
    },
    { png, spots },
  );
}

// An area measurement (green fill and a label in the middle).
await pick("m-area");
const n = await boxes();
const corners = [at(0.3, 0.3), at(0.45, 0.3), at(0.45, 0.42), at(0.3, 0.42)];
for (const p of corners) await page.mouse.click(...p, { modifiers: ["Alt"] });
await page.keyboard.press("Enter");
await page.waitForTimeout(1000);
check((await boxes()) === n + 1, "an area is drawn");
await pick("select");
const mid = [(corners[0][0] + corners[1][0]) / 2, (corners[0][1] + corners[2][1]) / 2];
const w = corners[1][0] - corners[0][0];
const h = corners[2][1] - corners[0][1];
// Click near a corner (the label sits in the middle).
const grab = [corners[0][0] + w * 0.2, corners[0][1] + h * 0.25];
await page.mouse.click(...grab);
await page.waitForSelector(".annot-box.selected");

const old = [corners[0][0] + w * 0.15, corners[0][1] + h * 0.15]; // inside now, outside once moved
const shift = [w * 0.6, h * 0.7];
const dest = [corners[1][0] + w * 0.4, corners[2][1] + h * 0.5]; // outside now, inside once moved
const [g0Old, g0Dest] = await green([old, dest]);
check(g0Old > 8 && g0Dest < 4, `the area's fill shows where it is (${g0Old.toFixed(1)} vs ${g0Dest.toFixed(1)})`);

// 1. Drag it: the filled shape itself follows, and the old spot is clear.
const t0 = Date.now();
await page.mouse.move(...grab);
await page.mouse.down();
await page.waitForSelector(".lifted-markup", { timeout: 3000 }).catch(() => null);
const ready = Date.now() - t0;
console.log(`     the moving picture was ready ${ready} ms after the press`);
check(ready < 1500, "the markup's own picture is ready soon after the press");
const steps = 8;
let worst = Infinity;
let ghost = -Infinity;
for (let i = 1; i <= steps; i++) {
  const f = i / steps;
  await page.mouse.move(grab[0] + shift[0] * f, grab[1] + shift[1] * f);
  // Right after each move (no waiting for a redraw): a spot inside the shape as it now sits.
  const inside = [corners[0][0] + w * 0.15 + shift[0] * f, corners[0][1] + h * 0.15 + shift[1] * f];
  const [g] = await green([inside]);
  worst = Math.min(worst, g);
  if (f === 1) [ghost] = await green([old]);
}
check(worst > 8, `the fill follows the pointer at every step (weakest ${worst.toFixed(1)})`);
check(ghost < 4, `nothing is left in the old spot while dragging (${ghost.toFixed(1)})`);
const [gDestDrag] = await green([dest]);
check(gDestDrag > 8, `the shape shows where it is being dragged to (${gDestDrag.toFixed(1)})`);
if (shots) await page.screenshot({ path: join(shots, "dragging.png"), clip: { x: corners[0][0] - 40, y: corners[0][1] - 40, width: w + shift[0] + 80, height: h + shift[1] + 80 } });

// 2. Let go: it stays there, with no blink or copy left behind.
await page.mouse.up();
const flick = [];
for (let i = 0; i < 6; i++) {
  const [gd, go] = await green([dest, old]);
  flick.push([gd, go]);
  await page.waitForTimeout(80);
}
await page.waitForTimeout(800);
const [g1Old, g1Dest] = await green([old, dest]);
check(flick.every(([gd]) => gd > 8), `the moved shape never disappears after letting go (${flick.map(([g]) => g.toFixed(0)).join(", ")})`);
check(flick.every(([, go]) => go < 4) && g1Old < 4, "the old spot stays clear after letting go");
check(g1Dest > 8, "the shape is drawn in its new place");
check((await lifted()) === 0, "the moving picture is taken away once the page is redrawn");
check(/move/i.test(await page.getAttribute("#undo-btn", "title")), "the move can be undone");

// 3. Press and let go without moving: the shape stays put and is drawn once.
const grab2 = [grab[0] + shift[0], grab[1] + shift[1]];
await page.mouse.move(...grab2);
await page.mouse.down();
await page.waitForTimeout(400);
await page.mouse.up();
await page.waitForTimeout(800);
const [g2Dest, g2Old] = await green([dest, old]);
check(g2Dest > 8 && Math.abs(g2Dest - g1Dest) < 3 && g2Old < 4, `a press without a drag leaves the shape as it was (${g2Dest.toFixed(1)} vs ${g1Dest.toFixed(1)})`);
check((await lifted()) === 0, "nothing is left over after a press without a drag");

// 4. Undo puts it back.
await page.keyboard.press("Control+z");
await page.waitForTimeout(1000);
const [g3Old, g3Dest] = await green([old, dest]);
check(g3Old > 8 && g3Dest < 4, "undo puts it back where it was");

// 5. Zoomed in (the page has sharp detail drawn over it): the same.
await page.mouse.click(...grab);
await page.waitForSelector(".annot-box.selected");
await page.mouse.move(...mid);
await page.keyboard.down("Control");
// Far enough that the page bitmap hits its size cap and sharp detail is drawn over it.
for (let i = 0; i < 9; i++) await page.mouse.wheel(0, -200);
await page.keyboard.up("Control");
await page.waitForTimeout(1500);
const detail = await page.$(".page canvas.detail");
check(!!detail, "zoomed in far, the page has sharp detail drawn over it");
const sel = await page.locator(".annot-box.selected").boundingBox();
const view = await page.locator("#scroller").boundingBox();
// Most of the shape is off screen: work near its right side, which is in view, and drag it
// left far enough that a spot just inside that side ends up outside it.
const right = sel.x + sel.width - 4;
const zy = Math.max(sel.y, view.y) + (Math.min(sel.y + sel.height, view.y + view.height) - Math.max(sel.y, view.y)) * 0.75;
const zold = [right - 40, zy];
const zgrab = [right - 70, zy - 60];
const zshift = [-110, 0];
if (shots) await page.screenshot({ path: join(shots, "zoomed-before.png") });
const [z0] = await green([zold]);
await page.mouse.move(...zgrab);
await page.mouse.down();
await page.waitForSelector(".lifted-markup", { timeout: 3000 }).catch(() => null);
await page.mouse.move(zgrab[0] + zshift[0], zgrab[1] + zshift[1], { steps: 5 });
const [zNew, zGhost] = await green([[zold[0] + zshift[0], zold[1] + zshift[1]], zold]);
if (shots) await page.screenshot({ path: join(shots, "dragging-zoomed.png") });
await page.mouse.up();
await page.waitForTimeout(1200);
const [zAfter, zOldAfter] = await green([[zold[0] + zshift[0], zold[1] + zshift[1]], zold]);
console.log(`     zoomed in${detail ? ", with sharp detail" : ""}`);
check(z0 > 8 && zNew > 8 && zGhost < 4, `zoomed in, the shape follows and leaves nothing behind (${z0.toFixed(1)}, ${zNew.toFixed(1)}, ${zGhost.toFixed(1)})`);
check(zAfter > 8 && zOldAfter < 4 && (await lifted()) === 0, "zoomed in, it is drawn in its new place after letting go");

check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join("; ")}` : ""}`);
await browser.close();
if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nall passed");
