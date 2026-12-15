// Every tool stays in hand after placing a markup: only Esc (or picking Select) puts it down.
// Text tools stay too, and a click on a text box already there edits it.
// Run: npm run build && npx vite preview --port 4173 & node tests/e2e/sticky-tools.mjs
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
  localStorage.setItem("scottpdf.author", "Tester");
});
await page.goto(base);
await page.setInputFiles("#file-input", join(here, "..", "fixtures", "plan.pdf"));
await page.waitForSelector(".page.rendered", { timeout: 30000 });
await page.waitForSelector("#tool-rail:not([hidden])");
// Any "who are you" prompt for comments.
if (await page.$("dialog[open]")) await page.keyboard.press("Escape");
const box = await page.locator(".page").first().boundingBox();
const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
const pick = (tool) => page.evaluate((t) => document.querySelector(`[data-tool="${t}"]`).click(), tool);
const tool = () => page.$eval("#pages", (p) => p.dataset.tool);
const boxes = () => page.$$eval(".page[data-index='0'] .annot-box", (b) => b.length);
const settle = () => page.waitForTimeout(700);
const closeDialogs = async () => {
  while (await page.$("dialog[open]")) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
  }
};

// Text box: type, click away, and the tool is still the Text tool; the next click starts another.
await pick("text");
let n = await boxes();
await page.mouse.click(...at(0.1, 0.1));
await page.waitForSelector(".inline-text");
await page.keyboard.type("First box");
await page.mouse.click(...at(0.6, 0.9));
await settle();
check((await tool()) === "text" && (await boxes()) === n + 1, "text box: tool stays after clicking away");
await page.mouse.click(...at(0.1, 0.2));
await page.waitForSelector(".inline-text");
await page.keyboard.type("Second box");
await page.keyboard.press("Escape");
await settle();
check((await tool()) === "text" && (await boxes()) === n + 2, "text box: Esc finishes typing and the tool stays; the next click made another box");

// With the Text tool, a click on a box already there edits its text instead of making a new one.
await page.mouse.click(...at(0.1, 0.1).map((v, i) => v + (i ? 6 : 12)));
await page.waitForSelector(".inline-text");
check((await page.$eval(".inline-text", (t) => t.value)) === "First box", "text tool: clicking a text box edits it");
await page.keyboard.press("End");
await page.keyboard.type(" edited");
await page.keyboard.press("Escape");
await settle();
check((await boxes()) === n + 2 && (await tool()) === "text", "text tool: editing makes no new box and keeps the tool");

// A second Esc puts the tool down.
await page.keyboard.press("Escape");
check((await tool()) === "select", "Esc with nothing being typed goes back to Select");

// Double-click to edit still works in Select.
await page.mouse.click(...at(0.1, 0.1).map((v, i) => v + (i ? 6 : 12)));
await page.waitForTimeout(300);
await page.mouse.click(...at(0.1, 0.1).map((v, i) => v + (i ? 6 : 12)));
await page.waitForTimeout(500);
check((await page.$eval(".inline-text", (t) => t.value).catch(() => null)) === "First box edited", "Select: double-click still edits a text box");
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await settle();

// Callout: place one, finish typing, and the next press starts another.
await pick("callout");
n = await boxes();
for (const y of [0.45, 0.6]) {
  await page.mouse.move(...at(0.7, y));
  await page.mouse.down();
  await page.mouse.move(...at(0.85, y - 0.05), { steps: 5 });
  await page.mouse.up();
  await page.waitForSelector(".inline-text:not(.held)");
  await page.keyboard.type(`Callout ${y}`);
  await page.keyboard.press("Escape");
  await settle();
}
check((await tool()) === "callout" && (await boxes()) === n + 2, "callout: two placed in a row, tool stays");
await page.keyboard.press("Escape");

// Note: the comment box opens for each note, and the Note tool stays.
await pick("note");
n = await boxes();
for (const x of [0.3, 0.35]) {
  await page.mouse.click(...at(x, 0.75));
  await page.waitForSelector("dialog[open] textarea");
  await page.fill("dialog[open] textarea", `Note ${x}`);
  await page.click("dialog[open] button[type=submit]");
  await settle();
}
check((await tool()) === "note" && (await boxes()) === n + 2, "note: two placed in a row, tool stays");
check(!(await page.$(".annot-box.selected")), "note: nothing left selected while the tool is in hand");
await page.keyboard.press("Escape");

// One-click and drag tools that used to drop back to Select.
const drags = { stamp: null, "field-text": null, "field-check": null, "field-radio": null, "field-sig": null, "field-date": null, link: "dialog", "m-viewport": "dialog", legend: "click" };
let row = 0;
for (const [t, extra] of Object.entries(drags)) {
  await pick(t);
  await closeDialogs();
  const y = 0.15 + row++ * 0.07;
  n = await boxes();
  if (extra === "click") await page.mouse.click(...at(0.45, y));
  else {
    await page.mouse.move(...at(0.4, y));
    await page.mouse.down();
    await page.mouse.move(...at(0.5, y + 0.03), { steps: 4 });
    await page.mouse.up();
  }
  await settle();
  await closeDialogs();
  check((await tool()) === t, `${t}: still in hand after placing one`);
  await page.keyboard.press("Escape");
  check((await tool()) === "select", `${t}: Esc puts it down`);
}

// Tools that already stayed: highlight and a shape.
await pick("rect");
await page.mouse.move(...at(0.75, 0.8));
await page.mouse.down();
await page.mouse.move(...at(0.85, 0.85), { steps: 4 });
await page.mouse.up();
await settle();
check((await tool()) === "rect", "rectangle: stays (as before)");
await page.keyboard.press("Escape");

check(!errors.length, `no page errors${errors.length ? ": " + errors.join(" | ") : ""}`);
await browser.close();
if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nall passed");
