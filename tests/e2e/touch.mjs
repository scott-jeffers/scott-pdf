// Touch and phone-layout tests.
//
// Gestures run in Chromium with real touch input (Chrome DevTools Protocol
// Input.dispatchTouchEvent), so they go through the browser's own touch handling:
// scrolling, touch-action, cancelled touches, multi-finger. Layout checks run in
// whichever browser BROWSER names (CI also runs them in WebKit, Safari's engine).
//
// Run: npm run build && npx vite preview --port 4173 & node tests/e2e/touch.mjs
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const pw = await import("playwright").catch(() => createRequire(import.meta.url)("playwright"));
const browserName = process.env.BROWSER ?? "chromium";
const here = dirname(fileURLToPath(import.meta.url));
const fixture = (n) => join(here, "..", "fixtures", n);
const base = process.env.BASE_URL ?? "http://localhost:4173/";
const failures = [];
const check = (ok, what, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `  (${detail})` : ""}`);
  if (!ok) failures.push(what);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await pw[browserName].launch();

async function openPage(deviceName, file = "sheets.pdf") {
  const ctx = await browser.newContext({ ...pw.devices[deviceName] });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("scottpdf.welcomed", "1"));
  await page.goto(base);
  await page.setInputFiles("#file-input", fixture(file));
  await page.waitForSelector(".page.rendered", { timeout: 30000 });
  await wait(500);
  return { ctx, page, errors };
}

// ---- Layout on phones and tablets -------------------------------------------------

const DEVICES = ["iPhone SE", "iPhone 14", "iPhone 15 Pro Max", "Pixel 7", "iPad (gen 7)"];
for (const name of DEVICES) {
  const { ctx, page, errors } = await openPage(name);
  const phone = (await page.evaluate(() => innerWidth)) <= 720;
  const tag = `[${name}]`;
  const wide = () => page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth, bars: [...document.querySelectorAll(".toolbar, .markup-bar, .tool-rail")].map((b) => Math.round(b.getBoundingClientRect().right)) }));
  let w = await wide();
  check(w.doc <= w.vw && w.bars.every((r) => r <= w.vw + 1), `${tag} nothing wider than the screen`, JSON.stringify(w));
  check(await page.evaluate(() => getComputedStyle(document.getElementById("sidebar")).visibility === "hidden"), `${tag} side panel starts closed`);
  const tb = await page.evaluate(() => Math.round(document.querySelector(".toolbar").getBoundingClientRect().height));
  check(tb <= (phone ? 100 : 60), `${tag} toolbar is at most ${phone ? "two rows" : "one row"}`, `${tb}px`);
  check(await page.evaluate(() => !document.getElementById("tool-rail").hidden), `${tag} markup tools are out without a Markup button`);
  // Choosing a drawing tool shows the style controls: still nothing wider than the screen.
  await page.evaluate(() => document.querySelector('.tool-btn[data-tool="rect"]').click());
  await wait(300);
  w = await wide();
  check(w.doc <= w.vw && w.bars.every((r) => r <= w.vw + 1), `${tag} markup bar fits with a tool chosen`, JSON.stringify(w));
  if (phone) {
    const rows = await page.evaluate(() => new Set([...document.querySelectorAll(".tool-rail > .tool-family, .tool-rail > .icon-btn")].filter((e) => e.getBoundingClientRect().width > 0).map((e) => Math.round(e.getBoundingClientRect().top))).size);
    check(rows === 1, `${tag} markup tools fit on one row`, `${rows} rows`);
    const rail = await page.evaluate(() => { const r = document.getElementById("tool-rail").getBoundingClientRect(); return { bottom: Math.round(r.bottom), vh: innerHeight }; });
    check(rail.bottom === rail.vh, `${tag} the tool rail runs along the bottom`, JSON.stringify(rail));
    // Snap is the last button on the rail, right after My tools, not on a row of its own up top.
    const snap = await page.evaluate(() => {
      const kids = [...document.getElementById("tool-rail").children];
      const at = kids.findIndex((k) => k.contains(document.getElementById("snap-btn")));
      return { at, last: kids.length - 1, afterChest: kids[at - 1]?.dataset.family === "chest" };
    });
    check(snap.at === snap.last && snap.afterChest, `${tag} Snap is last on the tool rail, after My tools`, JSON.stringify(snap));
    // With Select in hand there are no settings: the Markup bar is just the hint line.
    await page.evaluate(() => document.querySelector('[data-tool="select"]').click());
    await wait(300);
    const bar = await page.evaluate(() => document.getElementById("markup-bar").offsetHeight);
    check(bar <= 40, `${tag} Markup bar is one line with Select`, `${bar}px`);
  }
  // Menus stay on screen.
  await page.click("#tools-btn");
  await wait(300);
  const m = await page.evaluate(() => {
    const r = document.getElementById("tools-menu").getBoundingClientRect();
    return { bottom: Math.round(r.bottom), right: Math.round(r.right), vh: innerHeight, vw: innerWidth };
  });
  check(m.bottom <= m.vh && m.right <= m.vw, `${tag} Tools menu stays on screen`, JSON.stringify(m));
  check(!errors.length, `${tag} no errors`, errors.join("; "));
  await ctx.close();
}

// ---- Real touch gestures (Chromium) -------------------------------------------------

if (browserName === "chromium") {
  const { ctx, page, errors } = await openPage("iPhone 14");
  const cdp = await ctx.newCDPSession(page);
  let nextId = 1;
  // Toasts sit over the bottom of the page; clear them so a finger lands on the page.
  const clearToasts = () => page.evaluate(() => document.querySelectorAll(".toast").forEach((t) => (t.hidden = true)));
  const touch = async (type, points) => {
    if (type === "touchStart") await clearToasts();
    return send(type, points);
  };
  const send = async (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y, id]) => ({ x, y, id, radiusX: 2, radiusY: 2, force: 1 })) });
  const tap = async (x, y) => {
    const id = nextId++;
    await touch("touchStart", [[x, y, id]]);
    await touch("touchEnd", []);
  };
  /** Hold a finger down, optionally moving it after the hold, then lift. */
  const hold = async (x, y, ms = 600, moveTo = null) => {
    const id = nextId++;
    await touch("touchStart", [[x, y, id]]);
    await wait(ms);
    if (moveTo) {
      for (let k = 1; k <= 10; k++) {
        await touch("touchMove", [[x + ((moveTo[0] - x) * k) / 10, y + ((moveTo[1] - y) * k) / 10, id]]);
        await wait(16);
      }
    }
    await touch("touchEnd", []);
  };
  const swipe = async (x, y, dx, dy, fingers = 1) => {
    const ids = Array.from({ length: fingers }, () => nextId++);
    const at = (k) => ids.map((id, f) => [x + f * 60 + (dx * k) / 12, y + (dy * k) / 12, id]);
    await touch("touchStart", at(0));
    for (let k = 1; k <= 12; k++) {
      await touch("touchMove", at(k));
      await wait(16);
    }
    await touch("touchEnd", []);
  };
  const pinch = async (cx, cy, from, to) => {
    const [a, b] = [nextId++, nextId++];
    const at = (d) => [[cx - d / 2, cy, a], [cx + d / 2, cy, b]];
    await touch("touchStart", at(from));
    for (let k = 1; k <= 12; k++) {
      await touch("touchMove", at(from + ((to - from) * k) / 12));
      await wait(16);
    }
    await touch("touchEnd", []);
    await wait(400);
  };
  const menuItems = () => page.$$eval(".context-menu button", (e) => e.map((x) => x.textContent.trim()));
  const closeMenu = async () => {
    await page.keyboard.press("Escape");
    await page.evaluate(() => document.querySelectorAll(".context-menu").forEach((m) => m.remove()));
  };
  const scrollTop = () => page.$eval("#scroller", (e) => e.scrollTop);
  /** Which page, and where on it (0..1), is under a screen point; and the page's width. */
  const under = (x, y) =>
    page.evaluate(([x, y]) => {
      const v = [...document.querySelectorAll("#pages > .page")].find((e) => {
        const r = e.getBoundingClientRect();
        return y >= r.top && y <= r.bottom;
      });
      if (!v) return null;
      const r = v.getBoundingClientRect();
      return { page: v.dataset.index, fx: (x - r.left) / r.width, fy: (y - r.top) / r.height, width: r.width };
    }, [x, y]);

  const box = await page.locator("#pages > .page").first().boundingBox();
  let cx = box.x + box.width / 2;
  let cy = Math.min(box.y + box.height / 2, 500);

  // Scrolling with one finger.
  const s0 = await scrollTop();
  await swipe(cx, cy + 100, 0, -250);
  await wait(500);
  check((await scrollTop()) > s0 + 50, "one finger scrolls the pages");
  check(!(await menuItems()).length, "a swipe doesn't open a menu");
  await page.$eval("#scroller", (e) => (e.scrollTop = 0));
  await wait(300);

  // Pinch out: zooms in, and the spot under the fingers stays put.
  const before = await under(cx, cy);
  await pinch(cx, cy, 80, 240);
  const after = await under(cx, cy);
  check(after && after.width > before.width * 2.4, "pinch zooms in", `${Math.round(before.width)} → ${Math.round(after?.width ?? 0)}px`);
  check(after && after.page === before.page && Math.abs(after.fx - before.fx) < 0.03 && Math.abs(after.fy - before.fy) < 0.03, "the pinched spot stays under the fingers", JSON.stringify({ before, after }));
  check(!(await page.$eval("#pages", (e) => e.style.transform)), "no transform is left after the pinch");

  // Double-tap: back to fit width, then in again around the same spot.
  await tap(cx, cy);
  await wait(120);
  await tap(cx, cy);
  await wait(500);
  const fit = await under(cx, cy);
  check(fit && fit.width < after.width * 0.6, "double-tap goes back to fit width", `${Math.round(fit?.width ?? 0)}px`);
  await tap(cx, cy);
  await wait(120);
  await tap(cx, cy);
  await wait(500);
  const zin = await under(cx, cy);
  check(zin && zin.width > fit.width * 2 && Math.abs(zin.fx - fit.fx) < 0.03, "double-tap zooms in on that spot", JSON.stringify({ fit, zin }));
  await tap(cx, cy);
  await wait(120);
  await tap(cx, cy);
  await wait(500);

  // Press and hold, then let go: the page menu. Hold then move: no menu.
  await hold(cx, cy, 650);
  await wait(200);
  check((await menuItems()).length > 0, "hold and let go on a page opens its menu");
  await closeMenu();
  await hold(cx, cy, 650, [cx, cy - 80]);
  await wait(200);
  check(!(await menuItems()).length, "hold then move doesn't open a menu");
  await closeMenu();

  // Drawing with a finger.
  await page.evaluate(() => document.querySelector('.tool-btn[data-tool="rect"]').click());
  await wait(300);
  const marks = () => page.$$eval(".annot-box", (e) => e.length);
  const n0 = await marks();
  // The Markup bar takes room at the top: work in the middle of what's left.
  {
    const sr = await page.locator("#scroller").boundingBox();
    cx = sr.x + sr.width / 2;
    cy = sr.y + sr.height / 2;
  }
  if (process.env.DEBUG) await page.evaluate(() => { window.__log = []; for (const t of ["pointerdown", "pointerup", "pointercancel"]) addEventListener(t, (e) => window.__log.push(t + ":" + e.pointerId + ":" + e.isPrimary + ":" + (e.target.id || e.target.className)), true); });
  {
    const id = nextId++;
    await touch("touchStart", [[cx - 60, cy - 40, id]]);
    for (let k = 1; k <= 10; k++) {
      await touch("touchMove", [[cx - 60 + k * 12, cy - 40 + k * 8, id]]);
      await wait(16);
    }
    await touch("touchEnd", []);
  }
  await wait(800);
  check((await marks()) === n0 + 1, "one finger draws a rectangle");
  if (process.env.DEBUG) console.log(await page.evaluate(() => [window.__log, document.getElementById("pages").className, document.getElementById("markup-hint").textContent, [...document.querySelectorAll(".context-menu, dialog[open]")].length]), n0);

  // A second finger during a stroke: no stray markup, and the page moves.
  await page.evaluate(() => document.querySelector('.tool-btn[data-tool="ink"]').click());
  await wait(200);
  const st0 = await scrollTop();
  await swipe(cx - 30, cy + 100, 0, -150, 2);
  await wait(600);
  check((await marks()) === n0 + 1, "two fingers while drawing leave no stray line");
  check((await scrollTop()) > st0 + 40, "two fingers move the page while drawing", `${st0} → ${await scrollTop()}`);

  // Holding a markup: let go for its menu; hold and drag to move it.
  await page.keyboard.press("Escape");
  await page.evaluate(() => document.querySelector('.tool-btn[data-tool="select"], [data-tool="select"]').click());
  await wait(300);
  const mb = await page.locator(".annot-box").last().boundingBox();
  await hold(mb.x + mb.width / 2, mb.y + 4, 650);
  await wait(250);
  const mItems = await menuItems();
  check(mItems.some((t) => /delete/i.test(t)), "hold and let go on a markup opens its menu", mItems.join(", "));
  await closeMenu();
  const left0 = await page.locator(".annot-box").last().evaluate((e) => parseFloat(e.style.left));
  await hold(mb.x + mb.width / 2, mb.y + 4, 650, [mb.x + mb.width / 2 + 60, mb.y + 4]);
  await wait(800);
  const left1 = await page.locator(".annot-box").last().evaluate((e) => parseFloat(e.style.left));
  check(Math.abs(left1 - left0) > 10 && !(await menuItems()).length, "hold and drag moves the markup, with no menu", `${left0} → ${left1}`);

  // Organize: hold and drag a page to move it; hold and let go for its menu.
  await page.click("#organize-btn");
  await wait(800);
  const c0 = await page.locator(".org-card").nth(0).boundingBox();
  const c2 = await page.locator(".org-card").nth(2).boundingBox();
  await hold(c0.x + c0.width / 2, c0.y + c0.height / 2, 450, [c2.x + c2.width * 0.85, c2.y + c2.height / 2]);
  await wait(1000);
  check(/move page/i.test((await page.getAttribute("#undo-btn", "title")) ?? ""), "Organize: hold and drag moves a page");
  check(!(await menuItems()).length, "Organize: no menu while dragging");
  const c1 = await page.locator(".org-card").nth(1).boundingBox();
  await hold(c1.x + c1.width / 2, c1.y + c1.height / 2, 500);
  await wait(300);
  check((await menuItems()).length > 0, "Organize: hold and let go opens the page menu");
  await closeMenu();
  await page.click('[data-org="done"]');
  await wait(300);

  // Tabs: hold and let go for the tab menu, without switching documents.
  await page.setInputFiles("#file-input", fixture("plan.pdf"));
  await page.waitForTimeout(1500);
  const firstTab = await page.locator(".doc-tab").first().boundingBox();
  const activeBefore = await page.$eval(".doc-tab.active", (e) => e.dataset.id);
  await hold(firstTab.x + 30, firstTab.y + firstTab.height / 2, 650);
  await wait(300);
  const tItems = await menuItems();
  check(tItems.some((t) => /close other tabs/i.test(t)), "hold and let go on a tab opens the tab menu", tItems.join(", "));
  check((await page.$eval(".doc-tab.active", (e) => e.dataset.id)) === activeBefore, "letting go doesn't also tap the tab");
  await closeMenu();

  check(!errors.length, "no errors during gestures", errors.join("; "));
  await ctx.close();
} else {
  console.log(`(gesture tests run in Chromium; ${browserName} checks layout only)`);
}

await browser.close();
if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nall touch checks passed");
