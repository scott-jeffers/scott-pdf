// End-to-end smoke test: builds are served by `vite preview` and driven with Playwright.
// Run: npm run build && npx vite preview --port 4173 & node tests/e2e/smoke.mjs
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// Use the project's Playwright if installed, else a globally installed one (NODE_PATH).
const pw = await import("playwright").catch(() => createRequire(import.meta.url)("playwright"));
// BROWSER=chromium (default), firefox or webkit (Safari's engine).
const browserType = pw[process.env.BROWSER ?? "chromium"];

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (n) => join(here, "..", "fixtures", n);
const base = process.env.BASE_URL ?? "http://localhost:4173/";
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};

const browser = await browserType.launch();
// DEVICE="Pixel 7" or "iPhone 14" emulates a phone: its screen size, touch and user agent.
const device = process.env.DEVICE ? pw.devices[process.env.DEVICE] : null;
if (process.env.DEVICE && !device) throw new Error(`Unknown device ${process.env.DEVICE}`);
const pageOptions = device ? { ...device } : { viewport: { width: 1360, height: 900 } };
if (device) console.log(`Device: ${process.env.DEVICE}`);
console.log(`Browser: ${process.env.BROWSER ?? "chromium"}`);
const page = await browser.newPage(pageOptions);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.addInitScript(() => localStorage.setItem("scottpdf.welcomed", "1"));
await page.goto(base);

await page.click('[data-demo="market-4th-site-plans.pdf"]');
await page.waitForSelector(".page.rendered", { timeout: 30000 });
check((await page.textContent("#page-count")).includes("3"), "opens the 3-sheet demo plan from the start screen");
if (!device) {
  check((await page.textContent("#page-info-scale")) === 'Scale 1" = 10\'', "the page facts show the demo's built-in scale");
  check(!(await page.isHidden("#demo-banner")), "the demo note shows");
  await page.click("#zp-level");
  await page.waitForTimeout(400);
  check((await page.textContent("#zp-level")) === "100%", "the zoom pill goes back to 100%");
}

await page.setInputFiles("#file-input", fixture("report.pdf"));
await page.waitForSelector(".page.rendered", { timeout: 30000 });
check((await page.textContent("#page-count")).includes("12"), "opens a 12-page PDF");

await page.keyboard.press("Control+f");
await page.keyboard.type("lazy dog");
await page.waitForFunction(() => /of \d+$/.test(document.querySelector("#search-count").textContent), null, { timeout: 30000 });
check((await page.textContent("#search-count")).endsWith("334"), "finds all 334 matches");
await page.keyboard.press("Escape");

await page.click("#organize-btn");
await page.click('.org-card[data-index="0"]');
await page.click('[data-org="rotate-right"]');
await page.waitForTimeout(500);
check((await page.getAttribute("#undo-btn", "title")).includes("rotate"), "rotates a page");
await page.keyboard.press("Control+z");
await page.waitForTimeout(500);
check(!(await page.getAttribute("#undo-btn", "title")).includes("rotate"), "undoes it");
await page.click('[data-org="done"]');

await page.setInputFiles("#file-input", fixture("form.pdf"));
await page.waitForSelector(".ff-text", { timeout: 30000 });
await page.fill(".ff-text >> nth=0", "Test Name");
await page.keyboard.press("Tab");
await page.waitForTimeout(800);
check((await page.getAttribute("#undo-btn", "title")).includes("form field"), "fills a form field");

// Form calculations: Total = Qty × Unit Price, shown as currency.
const calcPage = await browser.newPage(pageOptions);
calcPage.on("pageerror", (e) => errors.push(e.message));
await calcPage.addInitScript(() => localStorage.setItem("scottpdf.welcomed", "1"));
await calcPage.goto(base);
await calcPage.setInputFiles("#file-input", fixture("calc.pdf"));
await calcPage.waitForSelector(".ff.calculated", { timeout: 30000 });
// Click and type like a person: clicking must put the cursor in the field,
// and typing straight into the next field must survive the form redrawing.
await calcPage.click('.ff[aria-label="Qty"]');
await calcPage.keyboard.type("4");
await calcPage.keyboard.press("Tab");
await calcPage.keyboard.type("2.5", { delay: 30 });
await calcPage.keyboard.press("Tab");
const calcLogs = [];
calcPage.on("console", (m) => calcLogs.push(`${m.type()}: ${m.text()}`));
const calculated = await calcPage
  .waitForFunction(() => document.querySelector('.ff[aria-label="Total"]')?.value === "$10.00", null, { timeout: 15000 })
  .then(() => true)
  .catch(() => false);
if (!calculated) {
  const values = await calcPage.$$eval(".ff", (els) => els.map((e) => `${e.getAttribute("aria-label")}=${e.value ?? ""}`));
  console.log("Form values:", values.join(", "), "| undo:", await calcPage.getAttribute("#undo-btn", "title"));
  console.log(calcLogs.slice(-10).join("\n"));
}
check(calculated, "calculates form fields");

// A digitally signed PDF (two signatures, the second added as an update) is checked on open.
const signedPage = await browser.newPage(pageOptions);
signedPage.on("pageerror", (e) => errors.push(e.message));
await signedPage.addInitScript(() => localStorage.setItem("scottpdf.welcomed", "1"));
await signedPage.goto(base);
await signedPage.setInputFiles("#file-input", fixture("signed.pdf"));
await signedPage.waitForSelector(".page.rendered", { timeout: 30000 });
await signedPage.click("#tools-btn");
await signedPage.click('#tools-menu .tools-item:text-is("Signatures")');
await signedPage.waitForSelector("dialog.tool-dialog[open] .form-note", { timeout: 30000 });
const notes = await signedPage.$$eval("dialog.tool-dialog .form-note", (n) => n.map((x) => x.textContent));
check(notes.length === 2 && notes.every((t) => t.includes("hasn't changed since it was signed")), "checks digital signatures");

// Markup tools come in families: pick one from its menu and draw with it.
const markPage = await browser.newPage(pageOptions);
markPage.on("pageerror", (e) => errors.push(e.message));
await markPage.addInitScript(() => localStorage.setItem("scottpdf.welcomed", "1"));
await markPage.goto(base);
await markPage.setInputFiles("#file-input", fixture("plan.pdf"));
await markPage.waitForSelector(".page.rendered", { timeout: 30000 });
// Markup tools are always on the rail once a document is open.
await markPage.waitForSelector("#tool-rail:not([hidden])");
const drawFamily = '.tool-family[data-family="draw"] .family-main';
await markPage.click(drawFamily); // picks the family's tool and lists the rest beside it
check(!!(await markPage.$('.tool-menu[data-family="draw"]:not([hidden])')), "a rail button opens its family's list");
await markPage.click('.tool-menu:not([hidden]) [data-tool="rect"]');
const box = await markPage.locator(".page").first().boundingBox();
await markPage.mouse.move(box.x + 60, box.y + 60);
await markPage.mouse.down();
await markPage.mouse.move(box.x + 160, box.y + 120, { steps: 5 });
await markPage.mouse.up();
await markPage.waitForTimeout(800);
check((await markPage.getAttribute("#undo-btn", "title")).includes("rectangle"), "draws with a tool from a family menu");

// A callout's arrow tip has its own handle: dragging it moves the tip, not the text box.
const commentFamily = '.tool-family[data-family="comment"] .family-main';
await markPage.click(commentFamily);
if (!(await markPage.$(".tool-menu:not([hidden])"))) await markPage.click(commentFamily);
await markPage.click('.tool-menu:not([hidden]) [data-tool="callout"]');
// Inside the page on a phone too: positions relative to the page's size.
await markPage.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.5);
await markPage.mouse.down();
await markPage.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.4, { steps: 5 });
await markPage.mouse.up();
// The text is typed straight onto the page; Esc finishes it.
await markPage.waitForSelector(".inline-text");
await markPage.keyboard.type("Callout");
const typedAt = await markPage.$eval(".inline-text", (t) => { const r = t.getBoundingClientRect(); return [r.x + 8, r.y + 6]; });
await markPage.keyboard.press("Escape");
await markPage.waitForTimeout(800);
// The Callout tool stays in hand until a second Esc; then a click selects the new callout.
await markPage.keyboard.press("Escape");
await markPage.mouse.click(...typedAt);
await markPage.waitForTimeout(400);
const handleAt = (sel) => markPage.$eval(sel, (h) => { const r = h.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
const textCorner = await handleAt(".annot-box.selected .annot-handle.nw");
const tip = await handleAt('.annot-box.selected .callout-handle[data-v="0"]');
// Alt turns snapping off, so the tip lands exactly where it's dropped (the plan's lines are close by).
await markPage.mouse.move(tip[0], tip[1]);
await markPage.mouse.down();
await markPage.keyboard.down("Alt");
await markPage.mouse.move(tip[0] + 20, tip[1] + 30, { steps: 5 });
await markPage.mouse.up();
await markPage.keyboard.up("Alt");
await markPage.waitForTimeout(800);
await markPage.mouse.click(textCorner[0] + 10, textCorner[1] + 6);
await markPage.waitForTimeout(400);
const tip2 = await handleAt('.annot-box.selected .callout-handle[data-v="0"]');
const textCorner2 = await handleAt(".annot-box.selected .annot-handle.nw");
check(Math.abs(tip2[0] - tip[0] - 20) < 3 && Math.abs(tip2[1] - tip[1] - 30) < 3 && Math.hypot(textCorner2[0] - textCorner[0], textCorner2[1] - textCorner[1]) < 2, "moves a callout's arrow tip on its own");

// Dragging a callout's text box moves the box; the arrow keeps pointing where it did.
await markPage.mouse.move(textCorner2[0] + 10, textCorner2[1] + 6);
await markPage.mouse.down();
await markPage.mouse.move(textCorner2[0] + 10 - 25, textCorner2[1] + 6 - 20, { steps: 5 });
await markPage.mouse.up();
await markPage.waitForTimeout(800);
await markPage.mouse.click(textCorner2[0] - 15 + 10, textCorner2[1] - 20 + 6);
await markPage.waitForTimeout(400);
const tip3 = await handleAt('.annot-box.selected .callout-handle[data-v="0"]');
const textCorner3 = await handleAt(".annot-box.selected .annot-handle.nw");
check(Math.hypot(tip3[0] - tip2[0], tip3[1] - tip2[1]) < 2 && Math.abs(textCorner3[0] - textCorner2[0] + 25) < 3 && Math.abs(textCorner3[1] - textCorner2[1] + 20) < 3, "moves a callout's text box and keeps its arrow's tip");

// Long text in a text box wraps, and the box grows to show every line instead of cutting it off.
await markPage.click(commentFamily);
if (!(await markPage.$(".tool-menu:not([hidden])"))) await markPage.click(commentFamily);
await markPage.click('.tool-menu:not([hidden]) [data-tool="text"]');
await markPage.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.1);
await markPage.mouse.down();
await markPage.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.1 + 20, { steps: 5 });
await markPage.mouse.up();
await markPage.waitForSelector(".inline-text");
await markPage.keyboard.type("A text box with enough words in it that it has to wrap onto several more lines to fit.");
const typedBox = await markPage.$eval(".inline-text", (t) => { const r = t.getBoundingClientRect(); return [r.x + 8, r.y + 6]; });
await markPage.keyboard.press("Escape");
await markPage.waitForTimeout(800);
await markPage.keyboard.press("Escape");
await markPage.mouse.click(...typedBox);
await markPage.waitForTimeout(400);
const wrapped = await markPage.$eval(".annot-box.selected", (b) => b.getBoundingClientRect().height);
// Compared with the page, so it holds at a phone's zoom too: one line of 12pt text is about 0.04 of this page.
check(wrapped / box.height > 0.065, "grows a text box to fit its wrapped text");

// Deleting text shrinks the box back to fit, as Bluebeam's auto-size does.
const boxId = await markPage.$eval(".annot-box.selected", (b) => b.dataset.id);
await markPage.click(".annot-box.selected", { button: "right", position: { x: 8, y: 6 } });
await markPage.click('.context-menu :text-is("Edit text")');
await markPage.fill(".inline-text", "Short");
await markPage.keyboard.press("Escape");
await markPage.waitForTimeout(800);
const shrunk = await markPage.$eval(`.annot-box[data-id="${boxId}"]`, (b) => b.getBoundingClientRect().height).catch(() => null);
check(shrunk !== null && shrunk < wrapped / 2, "shrinks a text box when its text gets shorter");

// Double-clicking a markup opens it for editing.
await markPage.click('[data-tool="select"]');
await markPage.keyboard.press("Escape");
// The callout's text box (nothing else is drawn over it), found from its corner handle.
await markPage.mouse.click(textCorner2[0] - 15 + 10, textCorner2[1] - 20 + 6);
await markPage.waitForTimeout(400);
const calloutText = await handleAt(".annot-box.selected .annot-handle.nw");
await markPage.keyboard.press("Escape");
await markPage.mouse.dblclick(calloutText[0] + 10, calloutText[1] + 6);
await markPage.waitForTimeout(500);
check((await markPage.$eval(".inline-text", (t) => t.value).catch(() => null)) === "Callout", "double-click edits a markup's text on the page");
await markPage.keyboard.press("Escape");
await markPage.waitForTimeout(300);

// Ctrl+C / Ctrl+V copies the selected markup and pastes it at the pointer.
const boxCount = () => markPage.$$eval(".page[data-index='0'] .annot-box", (b) => b.length);
await markPage.click(`.annot-box[data-id="${boxId}"]`, { position: { x: 8, y: 6 } });
const before = await boxCount();
await markPage.keyboard.press("Control+c");
await markPage.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.8);
await markPage.keyboard.press("Control+v");
await markPage.waitForTimeout(800);
await markPage.keyboard.press("Control+d");
await markPage.waitForTimeout(800);
check((await boxCount()) === before + 2, "copies, pastes and duplicates markups");

// Distance measures with click, click as well as by dragging (with a mouse: touch still drags).
if (!device?.hasTouch) {
await markPage.click('.tool-family[data-family="measure"] .family-main');
if (!(await markPage.$(".tool-menu:not([hidden])"))) await markPage.click('.tool-family[data-family="measure"] .family-main');
await markPage.click('.tool-menu:not([hidden]) [data-tool="m-distance"]');
await markPage.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.9);
await markPage.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.9, { steps: 4 });
await markPage.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.9);
await markPage.waitForTimeout(800);
check((await markPage.getAttribute("#undo-btn", "title")).includes("distance"), "measures a distance with two clicks");
}

// An area's label: just the area by default (flagged while there's no scale), centred in the
// shape in the preview as in the result, and Edit label can stack the perimeter under it.
if (!device?.hasTouch) {
  await markPage.click('.tool-family[data-family="measure"] .family-main');
  if (!(await markPage.$(".tool-menu:not([hidden])"))) await markPage.click('.tool-family[data-family="measure"] .family-main');
  await markPage.click('.tool-menu:not([hidden]) [data-tool="m-area"]');
  const corners = [[0.62, 0.55], [0.9, 0.55], [0.9, 0.7], [0.62, 0.7]].map(([x, y]) => [box.x + box.width * x, box.y + box.height * y]);
  for (const [x, y] of corners) await markPage.mouse.click(x, y, { modifiers: ["Alt"] });
  await markPage.mouse.move(corners[0][0], corners[0][1]);
  const lines = await markPage.$$eval('#pages svg text[text-anchor="middle"]', (ts) => ts.map((t) => ({ text: t.textContent, r: t.getBoundingClientRect().toJSON() })));
  const mid = lines.length ? (lines[0].r.y + lines[lines.length - 1].r.y + lines[lines.length - 1].r.height) / 2 : 0;
  check(
    lines.length === 2 && /sq in$/.test(lines[0].text) && lines[1].text === "(no scale set)" && Math.abs(lines[0].r.x + lines[0].r.width / 2 - (corners[0][0] + corners[1][0]) / 2) < 2 && Math.abs(mid - (corners[0][1] + corners[2][1]) / 2) < 3,
    "previews an area's label centred in it: the area, flagged with no scale",
  );
  await markPage.keyboard.press("Enter");
  await markPage.waitForTimeout(800);
  await markPage.keyboard.press("Escape");
  await markPage.click('[data-tool="select"]');
  await markPage.mouse.dblclick(corners[0][0] + 6, corners[0][1] + 6);
  await markPage.waitForSelector('dialog[open] [data-key="show"]');
  await markPage.selectOption('dialog[open] [data-key="show"]', "both");
  const shown = await markPage.textContent("dialog[open] .form-note");
  await markPage.click("dialog[open] button[type=submit]");
  await markPage.waitForTimeout(800);
  check(/Perimeter/.test(shown) && /edit label/i.test(await markPage.getAttribute("#undo-btn", "title")), "Edit label stacks the perimeter under the area");
}

// Legends: the placement preview is the legend itself; Edit legend renames rows and its preview
// is the same size as the result; a corner drag scales it to exactly the box it showed.
if (!device?.hasTouch) {
  await markPage.evaluate(() => document.querySelector('[data-tool="legend"]').click());
  const lat = [box.x + box.width * 0.08, box.y + box.height * 0.08];
  await markPage.mouse.move(lat[0] - 10, lat[1] - 10);
  await markPage.mouse.move(lat[0], lat[1], { steps: 2 });
  await markPage.waitForTimeout(400);
  await markPage.mouse.move(lat[0], lat[1]);
  await markPage.waitForTimeout(100);
  const ghost = await markPage.evaluate(() => { const r = document.querySelector(".draw-preview g")?.getBoundingClientRect(); return r && { x: r.x, y: r.y, w: r.width, h: r.height }; });
  await markPage.mouse.click(lat[0], lat[1]);
  await markPage.waitForTimeout(1000);
  const legendBox = () => markPage.evaluate(() => { const b = [...document.querySelectorAll(".annot-box")].find((x) => x.title === "Legend"); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + 2, y: r.y + 2, w: r.width - 4, h: r.height - 4 }; });
  const lb = await legendBox();
  check(!!ghost && !!lb && Math.abs(ghost.x - lb.x) < 1.5 && Math.abs(ghost.w - lb.w) < 1.5 && Math.abs(ghost.h - lb.h) < 1.5, "previews a new legend at the size it's placed");
  // The Legend tool stays in hand; Esc puts it down so the legend can be picked.
  await markPage.keyboard.press("Escape");
  await markPage.mouse.click(lb.x + 10, lb.y + 6);
  await markPage.waitForTimeout(300);
  await markPage.mouse.click(lb.x + 10, lb.y + 6);
  await markPage.mouse.click(lb.x + 10, lb.y + 6);
  await markPage.waitForSelector("dialog[open] .lg-row", { timeout: 5000 });
  await markPage.locator("dialog[open] .lg-row .lg-name").first().click();
  await markPage.locator('dialog[open] .lg-row.sel [data-focus="name"]').fill("Renamed row");
  check((await markPage.textContent("dialog[open] .legend-preview svg")).includes("Renamed row"), "Edit legend renames a row in its preview");
  await markPage.click("dialog[open] .lg-add");
  check((await markPage.textContent("dialog[open] .legend-preview svg")).includes("Group 1 subtotal") && (await markPage.locator("dialog[open] .lg-group .lg-row").count()) === 1, "+ Group puts the picked row in a new group with a subtotal");
  await markPage.click("dialog[open] .lg-look summary");
  await markPage.selectOption('dialog[open] [data-key="size"]', "10");
  const vb = (await markPage.getAttribute("dialog[open] .legend-preview svg", "viewBox")).split(" ").map(Number);
  await markPage.click("dialog[open] button[type=submit]");
  await markPage.waitForTimeout(1000);
  const edited = await legendBox();
  const k = box.width / 612;
  check(/edit legend/i.test(await markPage.getAttribute("#undo-btn", "title")) && Math.abs(edited.w - vb[2] * k) < 1.5 && Math.abs(edited.h - vb[3] * k) < 1.5, "Edit legend saves, the size its preview showed");
  await markPage.mouse.click(edited.x + 10, edited.y + 6);
  await markPage.waitForTimeout(300);
  const se = await markPage.locator(".annot-box.selected .annot-handle.se").boundingBox();
  await markPage.mouse.move(se.x + 4, se.y + 4);
  await markPage.mouse.down();
  await markPage.mouse.move(se.x + 50, se.y + 10, { steps: 5 });
  const during = await markPage.evaluate(() => { const r = document.querySelector(".annot-box.selected").getBoundingClientRect(); return { x: r.x + 2, y: r.y + 2, w: r.width - 4, h: r.height - 4 }; });
  await markPage.mouse.up();
  await markPage.waitForTimeout(1000);
  const scaled = await legendBox();
  check(Math.abs(during.w / edited.w - during.h / edited.h) < 0.01 && Math.abs(scaled.x - during.x) < 1 && Math.abs(scaled.w - during.w) < 1 && Math.abs(scaled.h - during.h) < 1, "a legend scales from its corner to the box the drag showed");
}

// Line styles: a dashed rectangle stays dashed (read back from the saved annotation).
await markPage.click(drawFamily);
if (!(await markPage.$(".tool-menu:not([hidden])"))) await markPage.click(drawFamily);
await markPage.click('.tool-menu:not([hidden]) [data-tool="rect"]');
await markPage.selectOption("#style-dash", "dashed");
await markPage.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.75);
await markPage.mouse.down();
await markPage.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.85, { steps: 5 });
await markPage.mouse.up();
await markPage.waitForTimeout(800);
await markPage.selectOption("#style-dash", "solid");
await markPage.keyboard.press("Escape");
await markPage.keyboard.press("Escape");
await markPage.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.75);
await markPage.waitForTimeout(400);
check((await markPage.inputValue("#style-dash")) === "dashed", "draws dashed lines");

// The Markups list (Alt+L) is a table of every markup that sorts by column.
await markPage.keyboard.press("Escape");
await markPage.keyboard.press("Alt+l");
await markPage.waitForSelector(".ml-table tbody tr td", { timeout: 5000 });
const rowCount = await markPage.$$eval(".ml-table tbody tr", (r) => r.length);
await markPage.click('.ml-table th[data-key="subject"] button');
const subjects = await markPage.$$eval(".ml-table tbody td[data-key=subject]", (r) => r.map((x) => x.textContent));
check(rowCount >= 5 && subjects.join() === [...subjects].sort((a, b) => a.localeCompare(b)).join(), "lists markups in a sortable table");
await markPage.keyboard.press("Alt+l");

// Sets: two PDFs used as one drawing set. Jump to a sheet in the other file from the
// page box, link references across the files, and follow a link into the other file.
const setPage = await browser.newPage(pageOptions);
setPage.on("pageerror", (e) => errors.push(e.message));
await setPage.addInitScript(() => {
  localStorage.setItem("scottpdf.welcomed", "1");
  localStorage.setItem("scottpdf.askedAuthor", "1");
  delete window.showOpenFilePicker; // use the file input, which Playwright can fill
});
await setPage.goto(base);
await setPage.setInputFiles("#file-input", fixture("plan.pdf"));
await setPage.waitForSelector(".page.rendered", { timeout: 30000 });
if (device) await setPage.click("#toggle-sidebar");
await setPage.click("#tab-sets");
const chooser = setPage.waitForEvent("filechooser");
await setPage.click('#sets [data-act="new"]');
await (await chooser).setFiles([fixture("set-architectural.pdf"), fixture("set-structural.pdf")]);
await setPage.fill("dialog[open] input", "Test set");
await setPage.click("dialog[open] button[type=submit]");
await setPage.waitForSelector('.set-sheet:has-text("S-201")');
await setPage.click(".set-more");
await setPage.click('[data-act="link"]');
await setPage.click("dialog[open] button[type=submit]");
await setPage.waitForFunction(() => /Made \d+ links?/.test(document.querySelector("#toast")?.textContent ?? ""), null, { timeout: 30000 });
await setPage.fill("#page-input", "A-101");
await setPage.press("#page-input", "Enter");
await setPage.waitForFunction(() => document.querySelector("#doc-title")?.textContent?.includes("set-architectural"), null, { timeout: 30000 });
await setPage.waitForSelector(".page[data-index='0'] .pdf-link", { timeout: 15000 });
await setPage.click(".page[data-index='0'] .pdf-link");
await setPage.waitForFunction(() => document.querySelector("#doc-title")?.textContent?.includes("set-structural"), null, { timeout: 30000 }).catch(() => {});
check((await setPage.textContent("#doc-title")).includes("set-structural"), "links sheets across the files of a set");

// A PowerPoint file becomes one page per slide, with its text and chart drawn.
const deckPage = await browser.newPage(pageOptions);
deckPage.on("pageerror", (e) => errors.push(e.message));
await deckPage.addInitScript(() => localStorage.setItem("scottpdf.welcomed", "1"));
await deckPage.goto(base);
await deckPage.setInputFiles("#file-input", fixture("slides.pptx"));
await deckPage.waitForSelector(".page.rendered", { timeout: 60000 });
check((await deckPage.textContent("#page-count")).includes("2"), "converts a PowerPoint deck to pages");

// Printing: each page goes to the print window at its own size and orientation.
const printPage = await browser.newPage(pageOptions);
printPage.on("pageerror", (e) => errors.push(e.message));
await printPage.addInitScript(() => {
  localStorage.setItem("scottpdf.welcomed", "1");
  const append = Element.prototype.append;
  Element.prototype.append = function (...nodes) {
    append.apply(this, nodes);
    for (const f of nodes) {
      if (!(f instanceof HTMLIFrameElement)) continue;
      // Don't open a real print window; note what would have printed.
      const stub = () => {
        if (f.src.startsWith("blob:")) return void (window.__printed = "pdf");
        const pages = Array.from(f.contentDocument?.querySelectorAll(".pg") ?? []);
        window.__printed = pages.map((p) => { const r = getComputedStyle(p); return parseFloat(r.width) > parseFloat(r.height) ? "L" : "P"; }).join("");
      };
      f.contentWindow.print = stub;
      f.addEventListener("load", () => (f.contentWindow.print = stub));
    }
  };
  if (navigator.share) navigator.share = async () => void (window.__printed = "shared");
});
await printPage.goto(base);
await printPage.setInputFiles("#file-input", fixture("report.pdf"));
await printPage.waitForSelector(".page.rendered", { timeout: 30000 });
await printPage.click("#print-btn");
await printPage.click("dialog[open] button[type=submit]");
await printPage.waitForTimeout(300);
if (await printPage.$("dialog[open] button[type=submit]")) await printPage.click("dialog[open] button[type=submit]");
await printPage.waitForFunction(() => window.__printed, null, { timeout: 60000 });
const printed = await printPage.evaluate(() => window.__printed);
check(printed === "PPPPLPPPPPPP" || printed === "pdf" || printed === "shared", `prints pages in their own orientation (${printed})`);

// Placing a callout: the preview shows exactly where it will land (box, leader side and bend),
// the box typed into is in that spot, and the finished callout matches it, kept on the page.
// Both ways of placing one: drag from the tip, or click the tip and then click where the box goes.
{
  const cp = await browser.newPage(pageOptions);
  cp.on("pageerror", (e) => errors.push(e.message));
  await cp.addInitScript(() => localStorage.setItem("scottpdf.welcomed", "1"));
  await cp.goto(base);
  await cp.setInputFiles("#file-input", fixture("plan.pdf"));
  await cp.waitForSelector(".page.rendered", { timeout: 30000 });
  await cp.waitForSelector("#tool-rail:not([hidden])");
  const fam = '.tool-family[data-family="comment"] .family-main';
  const pageBox = () => cp.locator(".page").first().boundingBox();
  // Points relative to the page, so a toolbar or panel that appears doesn't move them.
  const rel = async (pts) => { const b = await pageBox(); return pts.map(([x, y]) => [x - b.x, y - b.y]); };
  const svgPts = (sel) => cp.$eval(sel, (pl) => {
    const m = pl.getScreenCTM();
    return pl.getAttribute("points").trim().split(/\s+/).map((s) => { const [x, y] = s.split(",").map(Number); return [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]; });
  });
  const corners = (sel) => cp.$eval(sel, (r) => { const b = r.getBoundingClientRect(); return [[b.left, b.top], [b.right, b.bottom]]; });
  const centre = (sel) => cp.$eval(sel, (h) => { const r = h.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  const near = (a, b, tol = 2) => a.length === b.length && a.every((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1]) <= tol);
  const modes = device ? ["drag"] : ["drag", "click"];
  // Opening the Markup bar makes the page area shorter, and the page re-fits a moment later: wait for it to settle.
  const settled = async () => {
    let last = await pageBox();
    for (let i = 0; i < 20; i++) {
      await cp.waitForTimeout(150);
      const now = await pageBox();
      if (near([[now.x, now.y], [now.width, now.height]], [[last.x, last.y], [last.width, last.height]], 0.1)) return now;
      last = now;
    }
    return last;
  };
  for (const mode of modes) {
    const before = await settled();
    await cp.click(fam);
    if (!(await cp.$(".tool-menu:not([hidden])"))) await cp.click(fam);
    await cp.click('.tool-menu:not([hidden]) [data-tool="callout"]');
    await cp.waitForTimeout(300);
    const b = await pageBox();
    const tipAt = [b.x + b.width * 0.4, b.y + b.height * (mode === "drag" ? 0.3 : 0.6)];
    // Close to the page's left edge, so a box reaching left would hang off the page.
    const boxAt = [b.x + b.width * 0.03, b.y + b.height * (mode === "drag" ? 0.2 : 0.5)];
    await cp.keyboard.down("Alt"); // no snapping to the plan's lines
    await cp.mouse.move(...tipAt);
    await cp.mouse.down();
    if (mode === "click") await cp.mouse.up();
    await cp.mouse.move(...boxAt, { steps: 8 });
    const previewBox = await rel(await corners(".draw-preview rect"));
    const previewLine = await rel(await svgPts(".draw-preview polyline"));
    if (mode === "click") await cp.mouse.down();
    await cp.mouse.up();
    await cp.keyboard.up("Alt");
    await cp.waitForSelector(".inline-text");
    const typingBox = await rel(await corners(".inline-text"));
    const typingLine = await rel(await svgPts(".callout-guide polyline"));
    check(near(typingBox, previewBox, 1.5) && near(typingLine, previewLine, 1), `types a callout (${mode}) where its preview showed the box and leader`);
    await cp.keyboard.type("Lands here");
    // The box widens (or wraps) to fit the text, keeping the side its leader meets; that's where it lands.
    const grownBox = await rel(await corners(".inline-text"));
    const grownLine = await rel(await svgPts(".callout-guide polyline"));
    check(Math.abs(grownBox[1][0] - previewBox[1][0]) < 1.5 && Math.abs(grownBox[0][1] - previewBox[0][1]) < 1.5 && grownBox[0][0] >= -1.5,
      `a callout's box (${mode}) grows from where the preview showed it, on the page`);
    const typedAt = await cp.$eval(".inline-text", (t) => { const r = t.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
    await cp.keyboard.press("Escape");
    // The Callout tool stays in hand: a second Esc puts it down, then a click picks the new callout.
    await cp.waitForSelector(".inline-text", { state: "detached", timeout: 10000 });
    await cp.keyboard.press("Escape");
    await cp.mouse.click(...typedAt);
    await cp.waitForSelector(".annot-box.selected .callout-handle", { timeout: 10000 });
    await cp.waitForTimeout(500);
    const finalBox = await rel([await centre(".annot-box.selected .annot-handle.nw"), await centre(".annot-box.selected .annot-handle.se")]);
    const finalLine = await rel(await Promise.all([0, 1, 2].map((v) => centre(`.annot-box.selected .callout-handle[data-v="${v}"]`))));
    const [[tx, ty]] = await rel([tipAt]);
    const r1 = (v) => JSON.stringify(v, (k, x) => (typeof x === "number" ? Math.round(x * 10) / 10 : x));
    const seen = () => r1({ previewBox, grownBox, finalBox, previewLine, grownLine, finalLine, tip: [tx, ty] });
    // Handles sit a pixel or two off their points, the same for each, so the leader is compared from its tip.
    // Browsers measure a stroked box and a handle a little differently: allow a few pixels (the bug was ~150).
    const fromTip = (l) => l.map(([x, y]) => [x - l[0][0], y - l[0][1]]);
    check(near(finalBox, grownBox, 3) && near(fromTip(finalLine), fromTip(grownLine), 1.5) && Math.hypot(previewLine[0][0] - tx, previewLine[0][1] - ty) < 3,
      `the finished callout (${mode}) lands exactly where the box being typed in was ${seen()}`);
    // Its left edge on the page's (within a stroke or handle's width), the leader on its right side.
    check(previewBox[0][0] >= -1.5 && finalBox[0][0] >= -2.5 && previewLine[2][0] < previewLine[1][0] && previewLine[1][0] < tx,
      `keeps a callout's box (${mode}) on the page, leader on the side facing the tip ${seen()}`);
    // Nothing moves the page while a callout is made: not picking the tool, not finishing it.
    const after = await pageBox();
    check(near([[b.x, b.y], [b.width, b.height]], [[before.x, before.y], [before.width, before.height]], 0.5) && near([[after.x, after.y], [after.width, after.height]], [[before.x, before.y], [before.width, before.height]], 0.5),
      `the page stays put while a callout (${mode}) is made ${r1({ before, b, after })}`);
    await cp.keyboard.press("Escape");
  }
  await cp.close();
}

// Flatten keeps a copy so Unflatten can bring the markup back as editable markup.
{
  const fp = await browser.newPage(pageOptions);
  fp.on("pageerror", (e) => errors.push(e.message));
  await fp.addInitScript(() => localStorage.setItem("scottpdf.welcomed", "1"));
  await fp.goto(base);
  await fp.setInputFiles("#file-input", fixture("plan.pdf"));
  await fp.waitForSelector(".page.rendered", { timeout: 30000 });
  await fp.waitForSelector("#tool-rail:not([hidden])");
  const draw = '.tool-family[data-family="draw"] .family-main';
  await fp.click(draw);
  if (!(await fp.$(".tool-menu:not([hidden])"))) await fp.click(draw);
  await fp.click('.tool-menu:not([hidden]) [data-tool="rect"]');
  const b = await fp.locator(".page").first().boundingBox();
  await fp.mouse.move(b.x + 60, b.y + 60);
  await fp.mouse.down();
  await fp.mouse.move(b.x + 160, b.y + 120, { steps: 5 });
  await fp.mouse.up();
  await fp.waitForTimeout(800);
  await fp.keyboard.press("Escape");
  const tool = async (name) => {
    await fp.click("#tools-btn");
    await fp.click(`#tools-menu .tools-item:text-is("${name}")`);
  };
  await tool("Flatten markup");
  await fp.click('dialog.tool-dialog[open] button[type="submit"]');
  await fp.waitForFunction(() => /flatten/i.test(document.querySelector("#undo-btn")?.title ?? ""), null, { timeout: 10000 });
  await fp.waitForTimeout(500);
  check((await fp.$$(".annot-box")).length === 0, "flattens markup into the page");
  await tool("Unflatten markup");
  await fp.waitForFunction(() => /unflatten/i.test(document.querySelector("#undo-btn")?.title ?? ""), null, { timeout: 10000 });
  await fp.waitForTimeout(500);
  check((await fp.$$(".annot-box")).length === 1, "unflattens it back into editable markup");
  await fp.close();
}

// Types: a type picked for the Area tool sticks to every area drawn after it, through other
// tools, until another (or none) is picked; a selected area's type changes in the bar.
if (!device?.hasTouch) {
  const tp = await browser.newPage(pageOptions);
  tp.on("pageerror", (e) => errors.push(e.message));
  await tp.addInitScript(() => localStorage.setItem("scottpdf.welcomed", "1"));
  await tp.goto(base);
  await tp.setInputFiles("#file-input", fixture("plan.pdf"));
  await tp.waitForSelector(".page.rendered", { timeout: 30000 });
  await tp.waitForSelector("#tool-rail:not([hidden])");
  const pick = async (t) => {
    const fam = '.tool-family[data-family="measure"] .family-main';
    await tp.click(fam);
    if (!(await tp.$(".tool-menu:not([hidden])"))) await tp.click(fam);
    await tp.click(`.tool-menu:not([hidden]) [data-tool="${t}"]`);
  };
  await pick("m-area");
  const pb = await tp.locator(".page").first().boundingBox();
  const at = (x, y) => [pb.x + pb.width * x, pb.y + pb.height * y];
  const shown = () => tp.evaluate(() => { const s = document.querySelector("#style-type"); return s.closest(".style-field").hidden ? null : s.selectedOptions[0]?.text; });
  const area = async (x0, y0, x1, y1) => {
    for (const [x, y] of [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)]) await tp.mouse.click(x, y, { modifiers: ["Alt"] });
    await tp.keyboard.press("Enter");
    await tp.waitForTimeout(700);
  };
  await tp.selectOption("#style-type", "__new");
  await tp.waitForSelector('dialog[open] [data-key="name"]');
  await tp.fill('dialog[open] [data-key="name"]', "TPO roofing");
  await tp.click("dialog[open] button[type=submit]");
  await tp.waitForTimeout(300);
  await area(0.12, 0.15, 0.3, 0.3);
  await tp.click('[data-tool="select"]');
  const offTool = await shown();
  await pick("m-area");
  const back = await shown();
  await area(0.32, 0.15, 0.5, 0.3);
  await tp.selectOption("#style-type", "");
  await area(0.12, 0.44, 0.3, 0.5);
  await tp.click("#tab-takeoff");
  await tp.waitForTimeout(800);
  const rows = () => tp.evaluate(() => [...document.querySelectorAll(".to-row .to-name")].map((e) => e.textContent.trim()));
  check(offTool === null && back === "TPO roofing" && JSON.stringify(await rows()) === JSON.stringify(["TPO roofing 2×", "Untyped areas 1×"]), "a type sticks to the areas drawn after it, until No type is picked");
  await tp.click('[data-tool="select"]');
  await tp.mouse.click(...at(0.2, 0.47));
  await tp.waitForTimeout(300);
  await tp.selectOption("#style-type", { label: "TPO roofing" });
  await tp.waitForTimeout(800);
  check(JSON.stringify(await rows()) === JSON.stringify(["TPO roofing 3×"]), "a selected area's type changes in the Markup bar");
  // Right-click: Type ▸ lists the types, the current one ticked; picking No type takes it away.
  await tp.keyboard.press("Escape");
  await tp.mouse.click(...at(0.2, 0.47), { button: "right" });
  await tp.hover('.context-menu [aria-haspopup="menu"]');
  await tp.waitForSelector(".context-submenu");
  const sub = await tp.$$eval(".context-submenu button", (bs) => bs.map((b) => `${b.getAttribute("aria-checked") === "true" ? "✓" : ""}${b.dataset.label}`));
  await tp.click('.context-submenu button[data-label="No type"]');
  await tp.waitForTimeout(800);
  check(JSON.stringify(sub) === JSON.stringify(["✓TPO roofing", "No type", "New type…", "Edit types…"]) && JSON.stringify(await rows()) === JSON.stringify(["TPO roofing 2×", "Untyped areas 1×"]), `right-click Type ▸ shows the types and changes the area's type ${JSON.stringify(sub)}`);
  await tp.close();
}

// Dialogs move by their title, so they can be dragged off the drawing.
if (!device) {
  const dp = await browser.newPage(pageOptions);
  dp.on("pageerror", (e) => errors.push(e.message));
  await dp.addInitScript(() => localStorage.setItem("scottpdf.welcomed", "1"));
  await dp.goto(base);
  await dp.setInputFiles("#file-input", fixture("plan.pdf"));
  await dp.waitForSelector(".page.rendered", { timeout: 30000 });
  const openSplit = async () => {
    await dp.click("#tools-btn");
    await dp.click('.menu-item:has-text("Split")');
    await dp.waitForSelector("dialog[open] h2");
  };
  const dbox = () => dp.$eval("dialog[open]", (d) => d.getBoundingClientRect().toJSON());
  await openSplit();
  const start = await dbox();
  await dp.mouse.move(start.x + 60, start.y + 30);
  await dp.mouse.down();
  await dp.mouse.move(start.x + 260, start.y + 230, { steps: 8 });
  await dp.mouse.up();
  const moved = await dbox();
  check(Math.abs(moved.x - start.x - 200) < 2 && Math.abs(moved.y - start.y - 200) < 2, "drags a dialog by its title");
  await dp.mouse.click(moved.x + 60, moved.y + 30);
  const clicked = await dbox();
  check(clicked.x === moved.x && clicked.y === moved.y, "a click on a dialog's title doesn't move it");
  await dp.mouse.move(moved.x + 60, moved.y + 30);
  await dp.mouse.down();
  await dp.mouse.move(5000, -500, { steps: 4 });
  await dp.mouse.up();
  const kept = await dbox();
  const vw = pageOptions.viewport.width;
  check(kept.y >= 0 && kept.x <= vw - 40, "a dragged dialog's title stays on screen");
  await dp.keyboard.press("Escape");
  await dp.waitForSelector("dialog[open]", { state: "detached" });
  await openSplit();
  const again = await dbox();
  check(again.x >= 0 && again.right <= vw && Math.abs(again.y - kept.y) < 2, "a moved dialog reopens where it was left, fully on screen");
  await dp.dblclick("dialog[open] h2");
  const centred = await dbox();
  check(Math.abs(centred.x - start.x) < 2 && Math.abs(centred.y - start.y) < 2, "double-clicking a dialog's title centres it again");
  await dp.close();
}

check(errors.length === 0, `no page errors${errors.length ? ": " + errors.join("; ") : ""}`);
await browser.close();
process.exit(failures.length ? 1 : 0);
