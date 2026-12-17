import { installContextMenu, showMenu, type MenuEntry, type MenuItem } from "./contextmenu";
import { announceSignatures, digitalSign, showSignatures, type SigningHost } from "./signing";
import "./styles.css";
import { afterStart, install, updateIfIdle, isInstalled, keepStorage, onInstallAvailability, updateNow, VERSION, watchForUpdates, whatsNewHtml, type AppHost } from "./app";
import { Annotator, fontParts, type FontChoice, css, type Style, type ToolId, type DashStyle, dashStyleOf } from "./annotate";
import { CommentsPanel } from "./comments";
import { dynamicFill, invalidateFill, wallsFor, type WallMask } from "./dynfill";
import { Overlay } from "./overlay";
import { ToolChest } from "./chest";
import { visualSearch } from "./vsearch";
import { SplitView } from "./split";
import { TakeoffPanel, typeKinds, KIND_NAMES as TYPE_KIND_NAMES, type TakeoffItem, type TakeoffKind } from "./takeoff";
import { confirmDialog } from "./dialog";
import { installDialogDragging } from "./dragdialog";
import { FormLayer, type FormHost } from "./formfields";
import { getSignature, imageSize } from "./sign";
import { prepareForPdf, sourceKind } from "./convert";
import * as session from "./session";
import { preparePrint, printRoute } from "./print";
import { openForm, type FormValues } from "./dialog";
import { MarkupsList } from "./markupslist";
import { PageTree } from "./pagetree";
import { FormatPanel } from "./formatpanel";
import { SetsPanel } from "./sets";
import type { AnnotData, HistoryEntry, LinkData, OutlineEntry, HatchPattern, OutlineInput, PageScale, Pt, WidgetData } from "./engine/protocol";
import { engineImage, formatRanges, parseRanges } from "./util";
import { groupTools, toolName } from "./toolgroups";
import type { SnapSettings } from "./snap";
import { onThemeChange, setThemePref, themePref, type ThemePref } from "./theme";
import { DEFAULT_SCALE, chooseScale, formatLength, length as polyLength, measureOf, parseLength, parseSlope, scaleAt, type MeasureKind, type MeasureExtras } from "./measure";
import { labelSpot, labelText, layoutLabel } from "./engine/measurelabel";
import { UNIT_FEET } from "./engine/measurefmt";
import { legendDialog } from "./legendedit";
import { KIND_NAMES, kindOfTool, labelDefaults, labelDialog, saveLabelDefaults, type LabelSettings } from "./measurelabels";
import { Engine } from "./engine/client";
import type { DocumentInfo, EditOp, FileKind, OpenResult, SaveOptions } from "./engine/protocol";
import { MARKUP_ONLY } from "./engine/protocol";
import { Organizer } from "./organizer";
import { Search } from "./search";
import { buildToolsMenu, extractPages, runTool, type Progress, type ToolContext } from "./tools";
import { baseName, download, fileKind, sniffKind, touchHint } from "./util";
import { rememberZoomMode, Viewer, type ZoomMode } from "./viewer";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const engine = new Engine();
const viewer = new Viewer(
  engine,
  { scroller: $("scroller"), pages: $("pages"), thumbs: $("thumbs"), outline: $("outline") },
  {
    onPageChange: updatePageControls,
    onZoomChange: updateZoomControls,
    onPageShown: (page, layer) => {
      void annotator.pageShown(page, layer);
      void formLayer.pageShown(page);
    },
    onPageHidden: (page, layer) => {
      annotator.pageHidden(page, layer);
      formLayer.pageHidden(page);
    },
    renderOutline: (entries, container) => renderOutlineEditor(entries, container),
  },
);

const search = new Search(engine, viewer, {
  bar: $("searchbar"),
  input: $<HTMLInputElement>("search-input"),
  count: $("search-count"),
  prev: $<HTMLButtonElement>("search-prev"),
  next: $<HTMLButtonElement>("search-next"),
  close: $<HTMLButtonElement>("search-close"),
  toggle: $("search-toggle"),
  matchCase: $("search-case"),
  wholeWord: $("search-word"),
  replaceToggle: $("search-replace-toggle"),
  replaceRow: $("replace-row"),
  replaceInput: $<HTMLInputElement>("replace-input"),
  replaceAll: $("replace-all"),
}, async (find, replace, matchCase, wholeWord) => {
  const info = await edit({ op: "find-replace", find, replace, matchCase, wholeWord }, `Replacing “${find}”…`);
  if (info?.count) toast(`Replaced ${info.count} match${info.count === 1 ? "" : "es"}. Replacement text uses a standard font matched to the original's style.`);
});

const organizer = new Organizer(engine, $("organizer"), $("org-grid"), $("org-status"), {
  edit: (op) => edit(op),
  extract: (pages) => void extractPages(toolContext, pages),
  insertFiles: (at) => pickInsertFiles(at),
  close: () => setOrganize(false),
});

// ---- Markup -------------------------------------------------------------------

function authorName(): string {
  try {
    return localStorage.getItem("scottpdf.author") ?? "";
  } catch {
    return "";
  }
}

// The Markup bar's Type picker waits for the Takeoff panel (tools can change while the page starts up).
let typesReady = false;
const annotator: Annotator = new Annotator(engine, viewer, $("pages"), {
  edit: (op) => edit(op),
  signature: (kind) => getSignature(kind),
  editText: (page, x, y, mode, style) => void openTextEditor(page, x, y, mode, style),
  addLink: (page, rect) => void addLinkDialog(page, rect),
  snapshot: (page, rect) => void snapshot(page, rect),
  pickImage: (page, x, y) => void pickImage(page, x, y),
  measureLabel(page, kind, pts) {
    const scale = scaleFor(page, pts[0]);
    const d = labelDefaults(kind);
    const m = measureOf(kind, pts, scale, {}, d.format);
    // A volume's depth is asked for after it's drawn: until then it shows its area.
    const template = kind === "volume" ? "{value}" : d.template;
    const text = labelText(template, m.text, m.parts, scale === DEFAULT_SCALE, kind === "distance");
    return layoutLabel(kind, text, pts, d.format, labelSpot(kind, pts));
  },
  editMeasureLabel: (a) => editMeasureLabel(a),
  editLegend: (a) => editLegend(a),
  notify: (text) => toast(text),
  parseLength: (page, text, at) => parseLength(text, scaleFor(page, at)),
  viewports: (page) => state.info?.viewports?.[page] ?? [],
  spaces: (page) => state.info?.spaces?.[page] ?? [],
  addSpace: (page, points) => void addSpace(page, points),
  addLegend: (page, at) => void edit({ op: "legend-add", page, at, title: "Legend" }).then((r) => r && toast("Legend added: it keeps itself up to date as markups change. Double-click it to rename, hide or reorder rows, or drag a corner to resize it.")),
  visualSearch: (page, rect) => void runVisualSearch(page, rect),
  signAndSeal: (page, rect) => void signAndSeal(page, rect),
  async placeChest(page, at) {
    const tool = chest.current;
    if (!tool) return;
    let specs = ToolChest.place(tool, at);
    // A set of markups is placed as a group, so it moves as one.
    if (specs.length > 1) {
      const group = crypto.randomUUID().slice(0, 8);
      specs = specs.map((s) => ({ ...s, group }));
    }
    const author = authorName();
    await edit({ op: "annot-add-many", page, specs: specs.map((s) => ({ ...s, author: author || undefined })), label: `Place ${tool.name}` });
  },
  async fill(page, at, style, join) {
    if (!state.info) return;
    // Shift-click joins this space to the area just filled, if nothing has changed since.
    const prev = join && lastFill && lastFill.page === page && lastFill.info === state.info ? lastFill : null;
    document.body.classList.add("busy-fill");
    let r;
    let mask: WallMask;
    try {
      // Joining reuses the page as it was before the first fill, so that fill's own outline isn't a wall.
      mask = prev ? prev.mask : await wallsFor(engine, page, state.info.pages[page]);
      r = dynamicFill(mask, prev ? [...prev.seeds, at] : [at]);
    } finally {
      document.body.classList.remove("busy-fill");
    }
    if (!r.ok) {
      toast(
        r.reason === "open"
          ? "That space isn't closed, so it can't be filled. Draw a line across any gaps (like doorways), then click again."
          : r.reason === "wall"
            ? "That's on a line. Click inside the space you want to measure."
            : r.reason === "apart"
              ? "That space doesn't touch the area you just filled, so it can't be joined to it. Click without Shift to start a new area."
              : "That space is too small to fill.",
      );
      return;
    }
    if (prev) {
      const res = await edit({ op: "annot-update", page, id: prev.id, spec: { vertices: r.points } });
      if (!res) return;
      lastFill = { ...prev, seeds: [...prev.seeds, at], info: state.info };
      return;
    }
    lastFill = null;
    const kind = takeoff.current?.kind === "volume" ? "volume" : "area";
    lastMeasureId = undefined;
    const scaleHinted = scaleHintShown;
    await this.measure(page, kind, r.points, style);
    if (lastMeasureId !== undefined && state.info) lastFill = { page, id: lastMeasureId, seeds: [at], mask, info: state.info };
    // Once, and not over the "no scale" hint the first measurement may show.
    if (!fillJoinHinted && scaleHintShown === scaleHinted) {
      fillJoinHinted = true;
      toast("Filled. Shift-click a space next to it to add that space to this area.");
    }
  },
  addViewport: (page, rect) => void addViewport(page, rect),
  async measure(page, kind, pts, style, copied) {
    if (!state.info) return;
    if (kind === "calibrate") {
      const vi = viewportIndexAt(page, pts[0]);
      if (vi >= 0) {
        const v = state.info.viewports[page][vi];
        const res = await chooseScale(v.scale, polyLength(pts), { name: v.name, title: `Calibrate ${v.name}` });
        if (res?.scale) await edit({ op: "viewport-update", page, index: vi, viewport: { ...v, name: res.name || v.name, scale: res.scale } });
        return;
      }
      const res = await chooseScale(state.info.scales[page], polyLength(pts));
      if (res) await setScale(page, res);
      return;
    }
    const scale = scaleFor(page, pts[0]);
    if (!state.info.scales[page] && viewportIndexAt(page, pts[0]) < 0 && !scaleHintShown && kind !== "angle") {
      scaleHintShown = true;
      toast("No scale set for this page, so measuring at full size. Choose Set scale… in the Measure tools.");
    }
    let extras: MeasureExtras = {};
    const item = takeoff.current && takeoff.current.kind === kind ? takeoff.current : null;
    const presetDepth = item?.depth ? parseLength(item.depth, scale) : null;
    if (kind === "volume" && presetDepth) extras = { depth: presetDepth * scale.unitsPerPoint };
    else if (kind === "volume") {
      const props = await measurePropsDialog(page, { kind, depth: undefined }, true, pts[0]);
      if (!props) return;
      extras = { depth: props.depth ?? undefined, slope: props.slope ?? undefined, slopeText: props.slopeText ?? undefined };
    }
    const labels = kind === "count" ? null : copied?.format ? { template: copied.template, format: copied.format } : labelDefaults(kind);
    const m = measureOf(kind, pts, scale, extras, labels?.format);
    let label = labels ? labelText(labels.template, m.text, m.parts, scale === DEFAULT_SCALE, kind === "distance") : m.text;
    if (kind === "count") {
      countIndex++;
      label = `Count ${countIndex}`;
    }
    lastMeasureId = undefined;
    const made = await edit({ op: "measure", page, kind, points: pts, label, color: item?.color ?? style.color, width: style.width || 1, author: authorName() || undefined, value: m.value, unit: m.unit, ...extras, subject: item?.name, cost: item?.cost, template: labels?.template, format: labels?.format });
    lastMeasureId = made?.createdId;
  },
  author: authorName,
  onChange: () => {
    comments.refresh();
    markupsList.refresh();
    pageTree.refresh();
    formatPanel.refreshSoon();
    takeoff.refresh();
  },
  onToolChange: (tool, style) => {
    showToolState(tool, style);
    takeoff.toolChanged(tool);
    showTypePicker();
    chest.toolChanged(tool);
  },
  onSelect: (a, count = a ? 1 : 0) => {
    queueMicrotask(() => {
      markupsList.showSelection(annotator.selectedItems);
      pageTree.showSelection(annotator.selectedItems);
      formatPanel.refresh();
    });
    if (a)
      showStyle(
        {
          color: (a.type === "FreeText" ? a.textColor : a.color) ?? [0, 0, 0],
          fill: a.interior,
          opacity: a.opacity,
          width: a.borderWidth,
          fontSize: a.fontSize ?? 12,
          stamp: "",
          family: a.font === "TiRo" ? "serif" : a.font === "Cour" ? "mono" : "sans",
          dash: dashStyleOf(a.dash, a.borderWidth),
          ends: a.lineEnds,
        },
        count > 1 ? "rect" : a.type,
      );
    else showToolState(annotator.tool, annotator.style);
    showTypePicker();
    if (count > 1) setHint(`${count} markups selected · drag to move them · arrow keys nudge · Del deletes · colours and styles apply to all`);
  },
});

const formHost: FormHost = {
  notify: (message) => toast(message),
  async pressButton(f) {
    const a = f.action ?? { kind: "none" };
    if (a.kind === "print") void printDoc();
    else if (a.kind === "reset") await edit({ op: "form-reset" });
    else if (a.kind === "page") viewer.goTo(Math.min(a.page, (state.info?.pageCount ?? 1) - 1));
    else if (a.kind === "url") {
      if (!/^(https?:|mailto:)/i.test(a.url)) return toast("This button's link wasn't opened for safety.");
      if (await confirmDialog("Open this link?", `The button opens ${a.url}`, "Open")) window.open(a.url, "_blank", "noopener,noreferrer");
    }
  },
  edit: (op) => edit(op),
  goTo: (page) => viewer.goTo(page),
  openFileLink: (uri) =>
    void sets.followFileLink(uri).then((ok) => {
      if (!ok) toast(`That link goes to another file (${decodeURIComponent(uri.replace(/^file:(\/\/\/?)?/i, "").replace(/#.*$/, ""))}). Add the files to a set in the Sets tab to follow links between them.`);
    }),
  async deleteLink(page, index, label) {
    if (await confirmDialog("Remove link?", `This removes the link to ${label}. The text stays.`, "Remove link")) await edit({ op: "link-delete", page, index });
  },
  async sign(field) {
    if (field.signed) return showSignatures(engine, (p) => viewer.goTo(p));
    const how = await openForm({
      title: "Sign",
      fields: [
        {
          kind: "select",
          key: "how",
          label: "How do you want to sign?",
          value: "image",
          options: [
            ["image", "Signature image (draw, type or upload)"],
            ["digital", "Digital ID (certificate), which proves who signed"],
          ],
        },
      ],
      submitLabel: "Continue",
    });
    if (!how) return;
    if (how.how === "digital") return digitalSign(field, signingHost);
    const png = await getSignature("signature");
    if (!png) return;
    const { width, height } = await imageSize(png);
    const k = Math.min(field.rect.width / width, field.rect.height / height);
    const w = width * k;
    const h = height * k;
    await edit({
      op: "annot-add",
      page: field.page,
      spec: { type: "Stamp", image: png, rect: { x: field.rect.x + (field.rect.width - w) / 2, y: field.rect.y + (field.rect.height - h) / 2, width: w, height: h }, author: authorName() || undefined },
    });
  },
};
const formLayer: FormLayer = new FormLayer(engine, viewer, formHost);

const signingHost: SigningHost = {
  engine,
  busy,
  toast,
  defaultName: () => authorName(),
  async replaceAndSave(bytes) {
    annotator.reset();
    formLayer.reset();
    const data = bytes.slice().buffer;
    const result = await engine.call("open", { data, kind: "pdf", dirty: true }, [data]);
    if (result.status !== "ok") throw new Error("The signed file couldn't be reopened.");
    showDocument(result.info);
    void announceSignatures(engine, toast);
    await save();
  },
};

// ---- Right-click menus ----

/** Start and end points (page space) of the text selection on one page. */
function selectionOnPage(): { page: number; from: Pt; to: Pt; text: string } | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  if (!$("pages").contains(range.commonAncestorContainer)) return null;
  const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
  if (!rects.length) return null;
  const first = rects[0];
  const start = viewer.pageFromPoint(first.left + 1, first.top + first.height / 2);
  if (!start) return null;
  // Stay on the page where the selection starts.
  let last = first;
  for (const r of rects) {
    const hit = viewer.pageFromPoint(r.right - 1, r.top + r.height / 2);
    if (hit && hit.page === start.page) last = r;
  }
  const end = viewer.pointOnPage(start.page, last.right - 1, last.top + last.height / 2);
  return { page: start.page, from: [start.x, start.y], to: [end.x, end.y], text: sel.toString() };
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied.");
  } catch {
    toast("Couldn't copy. Your browser blocked access to the clipboard.");
  }
}

/** Turn markups clockwise (negative: counter-clockwise). */
async function rotateMarkups(items: { page: number; id: number }[], degrees: number): Promise<void> {
  if (!degrees || !items.length) return;
  const info = await edit({ op: "annot-rotate", items, degrees });
  if (!info) return;
  await annotator.reload([...new Set(items.map((t) => t.page))]);
  const skipped = info.count ?? 0;
  if (skipped) toast(`Text boxes turn in quarter turns (90°), so ${skipped === 1 ? "one wasn't" : `${skipped} weren't`} turned.`);
}

async function rotateMarkupsBy(items: { page: number; id: number }[]): Promise<void> {
  const v = await openForm({
    title: items.length > 1 ? `Rotate ${items.length} markups` : "Rotate markup",
    fields: [
      { kind: "number", key: "deg", label: "Angle", value: 45, min: -360, max: 360, step: 1, unit: "°", hint: "Clockwise; use a minus sign for counter-clockwise. Text boxes turn in steps of 90°." },
    ],
    submitLabel: "Rotate",
  });
  if (v) await rotateMarkups(items, Number(v.deg));
}

const rotateEntries = (items: { page: number; id: number }[], enabled: boolean): MenuEntry[] => [
  { label: "Rotate right 90°", disabled: !enabled, run: () => rotateMarkups(items, 90) },
  { label: "Rotate left 90°", disabled: !enabled, run: () => rotateMarkups(items, -90) },
  { label: "Rotate…", disabled: !enabled, run: () => rotateMarkupsBy(items) },
];

const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";

function annotMenu(a: AnnotData): MenuEntry[] {
  const isText = a.type === "FreeText";
  const kind = a.type === "Text" ? "note" : isText ? "text" : "markup";
  const copyable = (a.contents ?? "").trim();
  return [
    { label: a.legend ? "Edit legend…" : annotator.labelOf(a) || (a.measure && a.measure.kind !== "count") ? "Edit label" : isText ? "Edit text" : a.contents ? "Edit comment" : "Add comment", run: () => annotator.editContents(a), disabled: !a.editable },
    ...(annotator.continueTool(a) ? [{ label: "Continue drawing", run: () => annotator.continueDrawing(a.page, a.id) }] : []),
    ...(a.measure && ["area", "volume", "distance", "perimeter", "arc"].includes(a.measure.kind)
      ? [{ label: "Measurement properties…", disabled: !a.editable, run: () => editMeasureProps(a) }]
      : []),
    ...(a.measure && (a.measure.kind === "area" || a.measure.kind === "volume") && a.vertices
      ? [{ label: "Make a space from this…", run: () => addSpace(a.page, a.vertices!) }]
      : []),
    ...(a.measure && TAKEOFF_KINDS.includes(a.measure.kind)
      ? [typeEntry([a], !a.editable)]
      : []),
    { label: "Copy", hint: MOD + "C", run: () => void annotator.copySelection() },
    { label: "Cut", hint: MOD + "X", disabled: !a.editable || a.locked, run: () => void annotator.copySelection(true) },
    { label: "Copy text", disabled: !copyable, run: () => copyText(copyable) },
    ...(a.measure ? [] : [{ label: "Add to Tool Chest…", disabled: !a.editable, run: () => chest.add(annotator.selections.length ? annotator.selections : [a]) }]),
    { label: "Duplicate", hint: MOD + "D", disabled: !a.editable || (a.type === "Stamp" && !a.icon), run: () => annotator.duplicate(a) },
    ...(a.rotatable && !a.locked ? (["-", ...rotateEntries([{ page: a.page, id: a.id }], a.editable)] as MenuEntry[]) : []),
    "-",
    ...(HATCHABLE.has(a.type) ? [{ label: a.hatch ? "Fill pattern: " + HATCH_NAMES[a.hatch] + "…" : "Fill pattern…", disabled: !a.editable || a.locked, run: () => chooseHatch([a]) }] : []),
    { label: a.locked ? "Unlock" : "Lock", disabled: !a.editable, run: () => setLocked([a], !a.locked) },
    { label: "Bring to front", run: () => edit({ op: "annot-order", page: a.page, id: a.id, to: "front" }).then(() => annotator.reload([a.page])) },
    { label: "Send to back", run: () => edit({ op: "annot-order", page: a.page, id: a.id, to: "back" }).then(() => annotator.reload([a.page])) },
    "-",
    { label: `Delete ${kind}`, hint: "Del", danger: true, disabled: a.locked, run: () => annotator.deleteSelected() },
  ];
}

const HATCHABLE = new Set(["Square", "Circle", "Polygon"]);
const HATCH_NAMES: Record<HatchPattern, string> = { diagonal: "Diagonal", "back-diagonal": "Back diagonal", crosshatch: "Crosshatch", horizontal: "Horizontal", vertical: "Vertical", grid: "Grid", dots: "Dots" };

async function chooseHatch(list: AnnotData[]): Promise<void> {
  const shapes = list.filter((a) => HATCHABLE.has(a.type) && a.editable && !a.locked);
  if (!shapes.length) return;
  const v = await openForm({
    title: "Fill pattern",
    description: "A hatch drawn inside the shape in its line colour, over any fill. Good for showing walls, demolition or materials.",
    fields: [{ kind: "select", key: "hatch", label: "Pattern", value: shapes[0].hatch ?? "diagonal", options: [["none", "None"], ...(Object.entries(HATCH_NAMES) as [string, string][])] }],
    submitLabel: "Apply",
  });
  if (!v) return;
  const hatch = v.hatch === "none" ? null : (v.hatch as HatchPattern);
  await edit({ op: "annot-update-many", items: shapes.map((a) => ({ page: a.page, id: a.id, spec: { hatch } })) });
}

async function setLocked(list: AnnotData[], locked: boolean): Promise<void> {
  const items = list.filter((a) => a.editable).map((a) => ({ page: a.page, id: a.id, spec: { locked } }));
  if (items.length) await edit({ op: "annot-update-many", items });
}

async function setGroup(list: AnnotData[], group: boolean): Promise<void> {
  const id = group ? crypto.randomUUID().slice(0, 8) : null;
  const items = list.filter((a) => a.editable).map((a) => ({ page: a.page, id: a.id, spec: { group: id } }));
  if (items.length && (await edit({ op: "annot-update-many", items }))) toast(group ? `Grouped ${items.length} markups: they select and move together.` : "Ungrouped.");
}

/**
 * The right-click Type item: shows the markups' type, and opens a submenu of the
 * types for their kind of measurement (swatch, check on the current one), No type,
 * New type… and Edit types….
 */
function typeEntry(marks: AnnotData[], disabled: boolean): MenuItem {
  const kinds = [...new Set(marks.map((a) => a.measure!.kind as TakeoffKind))];
  const subjects = [...new Set(marks.map((a) => a.measure!.subject ?? ""))];
  const current = subjects.length === 1 ? subjects[0] : null; // null: a mix
  const types = kinds.flatMap((k) => takeoff.itemsOf(k));
  const at = marks.map((a) => ({ page: a.page, id: a.id }));
  const set = (item: TakeoffItem | null) => takeoff.setType(at, item);
  const cur = current ? types.find((t) => t.name === current) : undefined;
  const entries: MenuEntry[] = [
    ...types.map((t): MenuItem => ({ label: kinds.length > 1 ? `${t.name} (${TYPE_KIND_NAMES[t.kind]})` : t.name, swatch: toHex(t.color), checked: t.name === current, run: () => set(t) })),
    // A type this browser doesn't have (made elsewhere): shown, ticked, as it is.
    ...(current && !cur ? [{ label: current, swatch: marks[0].color ? toHex(marks[0].color) : null, checked: true, disabled: true } as MenuItem] : []),
    ...(types.length || (current && !cur) ? (["-"] as MenuEntry[]) : []),
    { label: "No type", swatch: null, checked: current === "", run: () => set(null) },
    {
      label: "New type…",
      icon: "plus",
      checked: false,
      run: async () => {
        const item = await takeoff.editItem(null, kinds.length === 1 ? { kind: kinds[0] } : undefined);
        if (!item) return;
        await set(item);
        // The next one drawn with that tool gets it too.
        takeoff.remember(item);
        showTypePicker();
      },
    },
    "-",
    { label: "Edit types…", run: () => showTakeoffTab() },
  ];
  const label = marks.length > 1 ? `Type of ${marks.length}` : "Type";
  return { label, value: current === null ? "Mixed" : current || "None", swatch: cur ? toHex(cur.color) : current ? (marks[0].color ? toHex(marks[0].color) : null) : null, disabled, submenu: entries };
}

/** Open the sidebar on the Takeoff tab (where types are made, edited and deleted). */
function showTakeoffTab(): void {
  if (window.matchMedia("(max-width: 720px)").matches) {
    if (!$("sidebar").classList.contains("open-mobile")) $("toggle-sidebar").click();
  } else if (document.body.classList.contains("sidebar-collapsed")) $("toggle-sidebar").click();
  $("tab-takeoff").click();
}

function multiMenu(items: { page: number; id: number }[]): MenuEntry[] {
  const n = items.length;
  const pages = [...new Set(items.map((t) => t.page))];
  const measured = items.every((t) => annotator.find(t.page, t.id)?.measure);
  const sels = annotator.selections;
  const onePage = pages.length === 1;
  const anyLocked = sels.some((a) => a.locked);
  const grouped = sels.length > 1 && sels.every((a) => a.group && a.group === sels[0].group);
  const free = sels.filter((a) => !a.locked).length;
  return [
    { label: "Align left", disabled: !onePage || free < 2, run: () => annotator.arrange("left") },
    { label: "Align centre", disabled: !onePage || free < 2, run: () => annotator.arrange("center") },
    { label: "Align right", disabled: !onePage || free < 2, run: () => annotator.arrange("right") },
    { label: "Align top", disabled: !onePage || free < 2, run: () => annotator.arrange("top") },
    { label: "Align middle", disabled: !onePage || free < 2, run: () => annotator.arrange("middle") },
    { label: "Align bottom", disabled: !onePage || free < 2, run: () => annotator.arrange("bottom") },
    { label: "Space evenly across", disabled: !onePage || free < 3, run: () => annotator.arrange("across") },
    { label: "Space evenly down", disabled: !onePage || free < 3, run: () => annotator.arrange("down") },
    "-",
    grouped ? { label: "Ungroup", run: () => setGroup(sels, false) } : { label: `Group ${n}`, hint: "", disabled: !onePage, run: () => setGroup(sels, true) },
    { label: anyLocked ? "Unlock all" : "Lock all", run: () => setLocked(sels, !anyLocked) },
    ...(sels.some((a) => HATCHABLE.has(a.type)) ? [{ label: "Fill pattern…", run: () => chooseHatch(sels) }] : []),
    { label: "Add to Tool Chest…", run: () => chest.add(sels) },
    "-",
    { label: `Copy ${n} markups`, hint: MOD + "C", run: () => void annotator.copySelection() },
    { label: `Cut ${n} markups`, hint: MOD + "X", disabled: free === 0, run: () => void annotator.copySelection(true) },
    { label: `Duplicate ${n} markups`, hint: MOD + "D", run: () => annotator.duplicateSelection() },
    "-",
    ...rotateEntries(items, !anyLocked),
    ...(measured ? (["-", typeEntry(sels.filter((a) => a.measure && TAKEOFF_KINDS.includes(a.measure.kind)), false)] as MenuEntry[]) : []),
    "-",
    { label: "Bring to front", run: () => edit({ op: "annot-order-many", items, to: "front" }).then(() => annotator.reload(pages)) },
    { label: "Send to back", run: () => edit({ op: "annot-order-many", items, to: "back" }).then(() => annotator.reload(pages)) },
    { label: "Select all on this page", hint: "Ctrl+A", run: () => annotator.selectAllOnPage(items[items.length - 1].page) },
    "-",
    { label: `Delete ${n} markups`, hint: "Del", danger: true, disabled: anyLocked && free === 0, run: () => annotator.deleteSelected() },
  ];
}

function fieldMenu(f: WidgetData): MenuEntry[] {
  const fillable = f.kind !== "signature" && f.kind !== "button";
  return [
    ...(f.kind === "signature"
      ? [{ label: f.signed ? "Check signature" : "Sign", run: () => formHost.sign(f) }]
      : []),
    { label: "Clear value", disabled: !fillable || !f.value || f.readOnly, run: () => edit({ op: "field-set", page: f.page, id: f.id, value: "" }).then(() => undefined) },
    { label: "Properties…", run: () => formLayer.properties(f) },
    "-",
    { label: "Delete field", danger: true, disabled: !!f.signed, run: () => edit({ op: "field-delete", page: f.page, id: f.id }).then(() => undefined) },
  ];
}

function linkMenu(l: LinkData, page: number, index: number): MenuEntry[] {
  const web = l.page === null && /^(https?:|mailto:|tel:)/i.test(l.uri);
  return [
    l.page !== null
      ? { label: `Go to page ${l.page + 1}`, run: () => viewer.goTo(l.page!) }
      : { label: "Open link", disabled: !web, run: () => void window.open(l.uri, "_blank", "noopener,noreferrer") },
    ...(l.page === null ? [{ label: "Copy link address", run: () => copyText(l.uri) }] : []),
    "-",
    { label: "Remove link", danger: true, run: () => formHost.deleteLink(page, index, l.page !== null ? `page ${l.page + 1}` : l.uri) },
  ];
}

function textMenu(s: NonNullable<ReturnType<typeof selectionOnPage>>, x: number, y: number): MenuEntry[] {
  const mark = (kind: "highlight" | "underline" | "strikeout" | "squiggly" | "redact", comment = false) => async () => {
    if (await annotator.markText(s.page, s.from, s.to, kind, comment)) window.getSelection()?.removeAllRanges();
  };
  const at = viewer.pageFromPoint(x, y);
  const oneLine = s.text.trim().replace(/\s+/g, " ");
  const short = oneLine.length > 24 ? oneLine.slice(0, 24) + "…" : oneLine;
  const findable = !!oneLine && oneLine.length <= 100;
  return [
    { label: "Copy", hint: /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘C" : "Ctrl+C", run: () => copyText(s.text) },
    "-",
    {
      label: "Edit text",
      run: () => {
        window.getSelection()?.removeAllRanges();
        void openTextEditor(s.page, s.from[0] + 1, s.from[1], "edit", annotator.style);
      },
    },
    { label: "Replace…", disabled: !findable, run: () => search.openReplace(oneLine) },
    "-",
    { label: "Highlight", run: mark("highlight") },
    { label: "Underline", run: mark("underline") },
    { label: "Squiggly underline", run: mark("squiggly") },
    { label: "Strike out", run: mark("strikeout") },
    "-",
    { label: "Comment on this", run: mark("highlight", true) },
    { label: "Add note", run: () => annotator.addNote(s.page, at?.page === s.page ? at.x : s.to[0], at?.page === s.page ? at.y : s.to[1]) },
    {
      label: "Add link…",
      run: async () => {
        const quads = await engine.call("text-quads", { page: s.page, from: s.from, to: s.to });
        if (!quads.length) return;
        const xs = quads.flatMap((q) => [q[0], q[2], q[4], q[6]]);
        const ys = quads.flatMap((q) => [q[1], q[3], q[5], q[7]]);
        const x0 = Math.min(...xs);
        const y0 = Math.min(...ys);
        window.getSelection()?.removeAllRanges();
        await addLinkDialog(s.page, { x: x0, y: y0, width: Math.max(...xs) - x0, height: Math.max(...ys) - y0 });
      },
    },
    { label: `Search for “${short}”`, disabled: !findable, run: () => search.openWith(oneLine) },
    "-",
    { label: "Mark for redaction", danger: true, run: mark("redact") },
  ];
}

/** Right-click on pages in Organize: acts on all selected pages. */
function orgMenu(): MenuEntry[] {
  const sel = organizer.selection;
  const n = sel.length;
  const total = state.info?.pageCount ?? 0;
  const what = n > 1 ? `${n} pages` : "page";
  const tool = (id: string) => () => runTool(id, toolContext);
  return [
    { label: "Rotate right", run: () => organizer.run("rotate-right") },
    { label: "Rotate left", run: () => organizer.run("rotate-left") },
    { label: n > 1 ? `Duplicate ${n} pages` : "Duplicate page", run: () => organizer.run("duplicate") },
    "-",
    { label: "Move to start", disabled: n === total, run: () => organizer.run("move-start") },
    { label: "Move to end", disabled: n === total, run: () => organizer.run("move-end") },
    { label: "Move to…", disabled: n === total, run: () => movePagesTo(organizer.selection) },
    ...(n > 1 ? [{ label: "Reverse order", run: () => organizer.run("reverse") }] : []),
    "-",
    { label: "Insert blank page after", run: () => organizer.run("insert-blank") },
    { label: "Insert file after…", run: () => organizer.run("insert-file") },
    { label: `Extract ${what}…`, run: () => organizer.run("extract") },
    "-",
    { label: "Crop…", run: tool("crop") },
    { label: "Change page size…", run: tool("page-size") },
    { label: "Page numbers…", run: tool("page-numbers") },
    { label: "Watermark…", run: tool("watermark") },
    { label: "Recognize text (OCR)…", run: tool("ocr") },
    { label: "Split…", run: tool("split") },
    "-",
    { label: "Select all", hint: "Ctrl+A", run: () => organizer.select([...Array(total).keys()]) },
    { label: n > 1 ? `Delete ${n} pages` : "Delete page", hint: "Del", danger: true, disabled: n === total, run: () => organizer.run("delete") },
  ];
}

/** Move pages (kept in order) so the first lands at a page number the person types. */
async function movePagesTo(pages: number[]): Promise<void> {
  const info = state.info;
  if (!info || !pages.length) return;
  const n = info.pageCount;
  const v = await openForm({
    title: pages.length === 1 ? `Move page ${pages[0] + 1}` : `Move ${pages.length} pages`,
    fields: [{ kind: "number", key: "to", label: "New position (page number)", value: pages[0] + 1, min: 1, max: n - pages.length + 1, step: 1 }],
    submitLabel: "Move",
  });
  if (!v) return;
  const set = new Set(pages);
  const rest = [...Array(n).keys()].filter((p) => !set.has(p));
  const at = Math.max(0, Math.min(rest.length, Math.round(Number(v.to)) - 1));
  const order = [...rest.slice(0, at), ...[...pages].sort((a, b) => a - b), ...rest.slice(at)];
  await edit({ op: "rearrange", order, label: pages.length === 1 ? "Move page" : "Move pages" });
  if (organizer.isOpen) organizer.select(order.map((p, i) => (set.has(p) ? i : -1)).filter((i) => i >= 0));
}

/** Right-click on a page, away from text and markup. */
function pageMenu(page: number, x: number, y: number): MenuEntry[] {
  return [
    { label: "Add note here", run: () => annotator.addNote(page, x, y) },
    { label: "Add text here", run: () => openTextEditor(page, x, y, "add", annotator.style) },
    { label: "Edit text here", run: () => openTextEditor(page, x, y, "edit", annotator.style) },
    ...(annotator.canPaste
      ? [
          { label: "Paste here", hint: MOD + "V", run: () => annotator.paste(false, { page, x, y }) },
          { label: "Paste in place", hint: MOD + "Shift+V", run: () => annotator.paste(true) },
        ]
      : []),
    "-",
    { label: "Rotate this page right", run: () => edit({ op: "rotate", pages: [page], degrees: 90 }).then(() => undefined) },
    { label: "Move this page to…", disabled: (state.info?.pageCount ?? 1) < 2, run: () => movePagesTo([page]) },
    "-",
    { label: "Find…", hint: "Ctrl+F", run: () => search.open() },
    { label: split.isOpen ? "Show this page in split view" : "Open in split view", run: () => split.open(page) },
    { label: "Print…", hint: "Ctrl+P", run: () => printDoc() },
  ];
}

function thumbMenu(i: number): MenuEntry[] {
  const info = state.info;
  if (!info) return [];
  const n = info.pageCount;
  const order = (fn: (o: number[]) => number[]) => fn([...Array(n).keys()]);
  return [
    { label: "Rotate right", run: () => edit({ op: "rotate", pages: [i], degrees: 90 }).then(() => undefined) },
    { label: "Rotate left", run: () => edit({ op: "rotate", pages: [i], degrees: -90 }).then(() => undefined) },
    "-",
    { label: "Insert blank page after", run: () => edit({ op: "insert-blank", at: i + 1, width: info.pages[i].width, height: info.pages[i].height, count: 1 }).then(() => undefined) },
    { label: "Duplicate page", run: () => edit({ op: "rearrange", order: order((o) => [...o.slice(0, i + 1), i, ...o.slice(i + 1)]), label: "Duplicate page" }).then(() => undefined) },
    { label: "Move to…", disabled: n < 2, run: () => movePagesTo([i]) },
    { label: "Extract page…", run: () => extractPages(toolContext, [i]) },
    "-",
    { label: "Delete page", danger: true, disabled: n < 2, run: () => edit({ op: "rearrange", order: order((o) => o.filter((p) => p !== i)), label: "Delete page" }).then(() => undefined) },
  ];
}

installDialogDragging();
installContextMenu(
  document.body,
  (target, x, y) => {
    // While a shape is drawn point by point, right-click finishes it (like Enter or a double-click).
    if (target.closest("#pages") && annotator.finishDrawing()) return null;
    // Dialogs and menus: only text boxes get a menu (cut, copy, paste).
    if (target.closest("dialog, .menu, .tool-menu, .context-menu")) return null;
    // A point on a shape: delete it.
    const vertex = target.closest<HTMLElement>(".vertex-handle");
    const vbox = vertex?.closest<HTMLElement>(".annot-box");
    if (vertex && vbox) {
      const pg = Number(vbox.dataset.page);
      const vid = Number(vbox.dataset.id);
      const va = annotator.find(pg, vid);
      if (va && va.type !== "Line" && va.type !== "FreeText") {
        const n = annotator.editablePoints(va)?.length ?? 0;
        const v = Number(vertex.dataset.v);
        // An end of an open shape (polyline, perimeter): carry on drawing from it.
        const end = annotator.continueTool(va) && (v === 0 || v === n - 1);
        return [
          ...(end ? [{ label: "Continue drawing from here", run: () => annotator.continueDrawing(pg, vid, v === 0) }, "-" as const] : []),
          { label: "Delete point", danger: true, disabled: n <= (va.type === "Polygon" ? 3 : 2), run: () => annotator.deletePoint(pg, vid, v) },
        ];
      }
    }
    const docTab = target.closest<HTMLElement>(".doc-tab");
    if (docTab) return tabMenu(docTab.dataset.id ?? "");
    if (target.closest("#snap-btn")) return snapMenu();
    // A tool on the Markup bar (or in one of its menus): keep it in the Tool Chest.
    const toolEl = target.closest<HTMLElement>("#tool-rail .family-main[data-tool], .tool-menu .tool-btn[data-tool]");
    if (toolEl && toolEl.dataset.tool !== "select") {
      const tool = toolEl.dataset.tool as ToolId;
      const btn = document.querySelector<HTMLElement>(`.tool-btn[data-tool="${tool}"]`);
      const label = (btn?.getAttribute("aria-label") ?? tool).replace(/\s*\(.*\)\s*$/, "");
      const icon = btn?.querySelector("svg")?.outerHTML ?? "";
      return [
        { label: `Use ${label}`, run: () => annotator.setTool(tool) },
        { label: "Add to Tool Chest…", run: () => chest.addPreset(tool, label, icon, { ...annotator.styleFor(tool) }) },
      ];
    }
    const spTag = target.closest<HTMLElement>(".space-tag");
    if (spTag) return spaceMenu(Number(spTag.dataset.page), Number(spTag.dataset.index));
    const vpTag = target.closest<HTMLElement>(".viewport-tag");
    if (vpTag) return viewportMenu(Number(vpTag.dataset.page), Number(vpTag.dataset.index));
    const recent = target.closest<HTMLElement>(".recent-item");
    const doc = recent ? recentItems.get(recent.dataset.id ?? "") : undefined;
    if (doc) return recentMenu(doc);
    if (!state.info) return null;
    // Form fields: while filling in, text boxes keep the browser's menu (paste, spelling).
    const field = formLayer.targetOf(target);
    if (field?.kind === "field") {
      const typing = target.matches("input:not([type=checkbox]):not([type=radio]), textarea");
      return typing && !document.body.classList.contains("arranging-fields") ? null : fieldMenu(field.field);
    }
    if (target.closest("input, textarea, select, [contenteditable], dialog, .context-menu")) return null;
    const box = target.closest<HTMLElement>(".annot-box");
    if (box) {
      const page = Number(box.dataset.page);
      const id = Number(box.dataset.id);
      if (!annotator.isSelected(page, id)) annotator.select({ page, id });
      const items = annotator.selectedItems;
      if (items.length > 1) return multiMenu(items);
      const a = annotator.selection;
      return a ? annotMenu(a) : null;
    }
    const layered = formLayer.targetOf(target);
    if (layered?.kind === "field") return fieldMenu(layered.field);
    if (layered?.kind === "link") return linkMenu(layered.link, layered.page, layered.index);
    const card = target.closest<HTMLElement>(".org-card");
    if (card) {
      const i = Number(card.dataset.index);
      if (!organizer.selection.includes(i)) organizer.select([i]);
      return orgMenu();
    }
    const thumb = target.closest<HTMLElement>("#thumbs .thumb");
    if (thumb) return thumbMenu(Number(thumb.dataset.index));
    const s = selectionOnPage();
    if (s && target.closest("#pages")) return textMenu(s, x, y);
    // A highlight or underline under the pointer (they let clicks through to the text).
    const hit = target.closest("#pages") ? viewer.pageFromPoint(x, y) : null;
    const tm = hit ? annotator.textMarkupAt(hit.page, hit.x, hit.y) : null;
    if (tm) {
      if (!annotator.isSelected(tm.page, tm.id)) annotator.select({ page: tm.page, id: tm.id });
      const items = annotator.selectedItems;
      return items.length > 1 ? multiMenu(items) : annotMenu(tm);
    }
    if (hit) return pageMenu(hit.page, hit.x, hit.y);
    return null;
  },
  (target) => (target.closest(".recent-item") ? "File actions" : target.closest(".thumb, .org-card") ? "Page actions" : target.closest(".annot-box") ? "Markup actions" : "Actions"),
);

// ---- Editing page text ------------------------------------------------------------

const FONT_CSS: Record<string, string> = { sans: "Helvetica, Arial, sans-serif", serif: '"Times New Roman", Times, serif', mono: '"Courier New", Courier, monospace' };

async function openTextEditor(page: number, x: number, y: number, mode: "edit" | "add", style: Style): Promise<void> {
  if (!state.info) return;
  document.querySelector(".text-editor-box, .text-editor")?.remove();
  const layer = viewer.pageLayer(page);
  if (!layer) return;

  if (mode === "add") {
    addTextEditor(layer, page, x, y, style);
    return;
  }
  const block = await engine.call("text-block-at", { page, x, y });
  if (!block) {
    toast("There's no text there to edit. Click on a paragraph, or use Add text.");
    return;
  }
  if (!block.horizontal) {
    toast("Editing rotated or vertical text isn't supported yet.");
    return;
  }
  // Edit in place: the text keeps its own font, size and spot, with a thin outline round
  // just that text and the cursor where you clicked (like typing on a graph in LDGraph).
  const box = document.createElement("div");
  box.className = "text-editor-box";
  Object.assign(box.style, { left: `${block.rect.x}px`, top: `${block.rect.y}px`, width: `${block.rect.width}px` });
  const ed = document.createElement("div");
  ed.className = "text-editor paragraph";
  ed.contentEditable = "plaintext-only";
  ed.spellcheck = true;
  ed.setAttribute("role", "textbox");
  ed.setAttribute("aria-multiline", "true");
  ed.setAttribute("aria-label", "Edit text");
  ed.textContent = block.text;
  const look = { bold: block.bold, italic: block.italic, color: block.color };
  Object.assign(ed.style, {
    width: `${block.rect.width}px`,
    minHeight: `${block.rect.height}px`,
    fontSize: `${block.size}px`,
    lineHeight: `${block.lineGap}px`,
    fontFamily: FONT_CSS[block.family],
    color: css(block.color),
    textAlign: block.align,
    background: css(block.backdrop ?? [1, 1, 1]),
  });
  const showLook = () => {
    ed.style.fontWeight = look.bold ? "bold" : "normal";
    ed.style.fontStyle = look.italic ? "italic" : "normal";
    ed.style.color = css(look.color);
  };
  showLook();
  if (block.ocr) {
    // A recognized label is one line that grows as you type, in lettering narrowed to match the scan.
    const k = block.stretch ?? 1;
    Object.assign(ed.style, { whiteSpace: "pre", width: "max-content", minWidth: `${block.rect.width / k}px`, transform: k === 1 ? "" : `scaleX(${k})`, transformOrigin: "0 0" });
    box.style.width = "max-content";
  }

  // A small chip above: the font, bold, italic, colour and Done. It stays the same size at any zoom.
  const chip = document.createElement("div");
  chip.className = "text-chip";
  chip.style.transform = `scale(${1 / viewer.scale})`;
  // Near the top of the page there's no room above: show it below the text.
  if (block.rect.y * viewer.scale < 44) chip.classList.add("below");
  const fontLabel = `${block.ocr ? "Recognized text" : block.displayFont} · ${Math.round(block.size * 10) / 10} pt`;
  chip.innerHTML = `
    <span class="tc-font" title="${block.mixedStyles ? "Mixed styles become the main style" : ""}">${fontLabel.replace(/</g, "&lt;")}</span>
    <span class="tc-sep"></span>
    <button type="button" class="tc-b" data-act="bold" aria-label="Bold" title="Bold (Ctrl+B)">B</button>
    <button type="button" class="tc-i" data-act="italic" aria-label="Italic" title="Italic (Ctrl+I)">I</button>
    <label class="tc-colour" title="Colour"><input type="color" aria-label="Text colour" /></label>
    <span class="tc-sep"></span>
    <button type="button" class="tc-done" data-act="done" title="Save (Ctrl+Enter) · Esc cancels">Done</button>`;
  const colourIn = chip.querySelector<HTMLInputElement>("input")!;
  const swatch = chip.querySelector<HTMLElement>(".tc-colour")!;
  const showChip = () => {
    chip.querySelector(".tc-b")!.setAttribute("aria-pressed", String(look.bold));
    chip.querySelector(".tc-i")!.setAttribute("aria-pressed", String(look.italic));
    colourIn.value = toHex(look.color);
    swatch.style.background = toHex(look.color);
  };
  showChip();
  box.append(chip, ed);
  layer.append(box);
  // Show the text in the PDF's own font where the browser can load it.
  const fontReady = block.fontName
    ? loadPdfFont(page, block.fontName).then((family) => {
        if (family) ed.style.fontFamily = `"${family}", ${FONT_CSS[block.family]}`;
      })
    : Promise.resolve();

  // The cursor goes where you clicked (again once the PDF's font is in, if nothing was typed yet).
  const caretAt = () => {
    const lr = layer.getBoundingClientRect();
    const k = lr.width / (state.info?.pages[page]?.width || lr.width);
    const cx = lr.left + x * k;
    const cy = lr.top + Math.min(Math.max(y, block.rect.y + 1), block.rect.y + block.rect.height - 1) * k;
    const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
    let node: Node | null = null;
    let offset = 0;
    if (doc.caretPositionFromPoint) {
      const p = doc.caretPositionFromPoint(cx, cy);
      if (p) ({ offsetNode: node, offset } = p);
    } else {
      const r = document.caretRangeFromPoint?.(cx, cy);
      if (r) ({ startContainer: node, startOffset: offset } = r);
    }
    const sel = window.getSelection();
    if (!sel) return;
    if (node && ed.contains(node)) sel.collapse(node, offset);
    else {
      sel.selectAllChildren(ed);
      sel.collapseToEnd();
    }
  };
  ed.focus();
  caretAt();
  let typed = false;
  ed.addEventListener("input", () => (typed = true), { once: true });
  void fontReady.then(() => {
    if (!typed && document.activeElement === ed) caretAt();
  });

  let done = false;
  let picking = false;
  const styled = () => look.bold !== block.bold || look.italic !== block.italic || toHex(look.color) !== toHex(block.color);
  const finish = async (commit: boolean) => {
    if (done) return;
    done = true;
    const text = (ed.innerText ?? "").replace(/\n+$/, "").replace(/\u00a0/g, " ");
    box.remove();
    if (!commit || (text === block.text && !styled())) return;
    // A new weight or slant needs a standard font: the PDF's own font has just its one style.
    const restyled = look.bold !== block.bold || look.italic !== block.italic;
    const target = { ...block, bold: look.bold, italic: look.italic, color: look.color, ...(restyled ? { fontName: "" } : {}) };
    const info = await edit({ op: "text-block-replace", page, block: target, text });
    const r = info?.report as { substituted?: number; extraLines?: number } | undefined;
    const notes: string[] = [];
    if (r?.substituted) notes.push(`${r.substituted} ${r.substituted === 1 ? "character wasn't" : "characters weren't"} in the original font (${block.displayFont}), so a similar standard font was used for ${r.substituted === 1 ? "it" : "them"}.`);
    if (r?.extraLines) notes.push(`The paragraph is now ${r.extraLines} ${r.extraLines === 1 ? "line" : "lines"} longer and may overlap what's below.`);
    if (notes.length) toast(notes.join(" "));
  };
  const toggle = (what: "bold" | "italic") => {
    look[what] = !look[what];
    showLook();
    showChip();
  };
  // Buttons on the chip don't take the cursor out of the text.
  chip.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    if (!(e.target as HTMLElement).closest("label")) e.preventDefault();
    else picking = true;
  });
  chip.addEventListener("mousedown", (e) => {
    if (!(e.target as HTMLElement).closest("label")) e.preventDefault();
  });
  chip.addEventListener("click", (e) => {
    const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "bold" || act === "italic") {
      toggle(act);
      ed.focus();
    } else if (act === "done") void finish(true);
  });
  colourIn.addEventListener("input", () => {
    look.color = fromHex(colourIn.value);
    showLook();
    swatch.style.background = colourIn.value;
  });
  colourIn.addEventListener("change", () => {
    picking = false;
    ed.focus();
  });
  colourIn.addEventListener("blur", () => {
    picking = false;
    setTimeout(() => {
      if (document.activeElement !== ed && !box.contains(document.activeElement)) void finish(true);
    }, 0);
  });
  ed.addEventListener("keydown", (e) => {
    e.stopPropagation();
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === "Escape") void finish(false);
    else if (e.key === "Enter" && (mod || block.ocr)) {
      e.preventDefault();
      void finish(true);
    } else if (mod && (e.key === "b" || e.key === "i")) {
      e.preventDefault();
      toggle(e.key === "b" ? "bold" : "italic");
    }
  });
  box.addEventListener("pointerdown", (e) => e.stopPropagation());
  ed.addEventListener("blur", () => {
    // Choosing a colour moves focus to the picker for a moment.
    setTimeout(() => {
      if (!picking && document.activeElement !== ed && !box.contains(document.activeElement)) void finish(true);
    }, 0);
  });
}

const pdfFonts = new Map<string, Promise<string | null>>();

/** Load an embedded PDF font into the browser for the text editor; resolves to its CSS family name. */
function loadPdfFont(page: number, name: string): Promise<string | null> {
  const key = `${state.id}|${name}`;
  let p = pdfFonts.get(key);
  if (!p) {
    p = (async () => {
      try {
        const data = await engine.call("font-file", { page, name });
        if (!data) return null;
        const family = `spdf-${pdfFonts.size}-${name.replace(/[^A-Za-z0-9]/g, "")}`;
        const face = new FontFace(family, data);
        await face.load();
        document.fonts.add(face);
        return family;
      } catch {
        return null;
      }
    })();
    pdfFonts.set(key, p);
  }
  return p;
}

/** Type new text onto the page in a standard font. */
function addTextEditor(layer: HTMLElement, page: number, x: number, y: number, style: Style): void {
  const parts = style.match ?? fontParts(style.family);
  const ed = document.createElement("div");
  ed.className = "text-editor";
  ed.contentEditable = "plaintext-only";
  ed.spellcheck = true;
  ed.setAttribute("role", "textbox");
  ed.setAttribute("aria-label", "New text");
  Object.assign(ed.style, {
    left: `${x - 1}px`,
    top: `${y - 1}px`,
    minWidth: "220px",
    minHeight: `${style.fontSize * 1.3 + 2}px`,
    fontSize: `${style.fontSize}px`,
    lineHeight: `${style.fontSize * 1.2}px`,
    fontFamily: FONT_CSS[parts.family],
    fontWeight: parts.bold ? "bold" : "normal",
    fontStyle: parts.italic ? "italic" : "normal",
    color: css(style.color),
  });
  layer.append(ed);
  if (style.match) {
    void loadPdfFont(page, style.match.fontName).then((family) => {
      if (family) ed.style.fontFamily = `"${family}", ${FONT_CSS[parts.family]}`;
    });
  }
  ed.focus();
  let done = false;
  const finish = async (commit: boolean) => {
    if (done) return;
    done = true;
    const text = (ed.innerText ?? "").replace(/\n$/, "");
    ed.remove();
    if (!commit || !text.trim()) return;
    const info = await edit({
      op: "text-add",
      page,
      x,
      baseline: y + style.fontSize * 0.85,
      text,
      font: "Helvetica",
      size: style.fontSize,
      color: style.color,
      match: { fontName: style.match?.fontName, family: parts.family, bold: parts.bold, italic: parts.italic },
    });
    const r = info?.report as { substituted?: number } | undefined;
    if (r?.substituted && style.match) toast(`${r.substituted} ${r.substituted === 1 ? "character isn't" : "characters aren't"} in ${style.match.display} in this PDF, so a similar standard font was used for ${r.substituted === 1 ? "it" : "them"}.`);
  };
  ed.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") void finish(false);
  });
  ed.addEventListener("pointerdown", (e) => e.stopPropagation());
  ed.addEventListener("blur", () => void finish(true));
}

let scaleHintShown = false;
/** The last Dynamic Fill area, so a Shift-click can add the space next to it. */
let lastFill: { page: number; id: number; seeds: Pt[]; mask: WallMask; info: DocumentInfo } | null = null;
let lastMeasureId: number | undefined;
let fillJoinHinted = false;
let countIndex = 0;

async function setScale(page: number, res: { scale: import("./engine/protocol").PageScale | null; allPages: boolean }): Promise<void> {
  if (!state.info) return;
  const pages = res.allPages ? [...Array(state.info.pageCount).keys()] : [page];
  await edit({ op: "set-scale", pages, scale: res.scale });
  toast(res.scale ? `Scale set: ${res.scale.label}` : "Scale removed.");
}

const markupsList: MarkupsList = new MarkupsList(engine, $("markups-dock"), {
  edit: (op) => edit(op),
  reveal: (page, id) => {
    if (!document.body.classList.contains("marking")) setMarkup(true);
    void annotator.reveal(page, id);
  },
  author: authorName,
  fileName: () => state.name,
  pageLabel: (page) => state.info?.labels?.[page] || String(page + 1),
  toast: (m) => toast(m),
});

const pageTree: PageTree = new PageTree(engine, $("thumbs"), {
  reveal: (page, id) => {
    if (!document.body.classList.contains("marking")) setMarkup(true);
    void annotator.reveal(page, id);
  },
  openList: () => markupsList.toggle(true),
});

const formatPanel: FormatPanel = new FormatPanel($("format-panel"), {
  edit: (op) => edit(op),
  selections: () => (state.info ? annotator.selections : []),
  select: async (page, id) => {
    await annotator.reload([page]);
    annotator.select({ page, id });
  },
  setColor: (c) => annotator.setStyle({ color: c }),
  editLabel: (a) => void editMeasureLabel(a),
  editProps: (a) => void editMeasureProps(a),
  currency: () => {
    try {
      return localStorage.getItem("scottpdf.currency") || "$";
    } catch {
      return "$";
    }
  },
  swatches: () => [...document.querySelectorAll<HTMLElement>(".swatches .swatch")].map((b) => b.dataset.color!),
});
$("format-btn").addEventListener("click", () => formatPanel.toggle());
formatPanel.restore();

const comments: CommentsPanel = new CommentsPanel(engine, $("comments"), {
  openList: () => markupsList.toggle(true),
  edit: (op) => edit(op),
  reveal: (page, id) => {
    if (!document.body.classList.contains("marking")) setMarkup(true);
    void annotator.reveal(page, id);
  },
  author: authorName,
  setAuthor: (name) => {
    try {
      localStorage.setItem("scottpdf.author", name);
    } catch {
      /* storage unavailable */
    }
  },
  fileName: () => state.name,
  toast: (m) => toast(m),
});

const TOOL_HINTS: Partial<Record<ToolId, string>> = {
  snapshot: "Drag a box around what you want to copy as a picture",
  select: "Click a markup to select it · Shift-click or drag a box around several · drag to move · double-click to edit · Del to delete",
  redact: "Drag across text or draw a box · then Tools → Apply redactions",
  sign: "Click or drag where your signature goes",
  initials: "Click or drag where your initials go",
  "field-text": "Drag a box for the text field",
  "field-check": "Click where the checkbox goes",
  "field-radio": "Click where the option goes · give options in a group the same name",
  "field-combo": "Drag a box for the dropdown",
  "field-sig": "Drag a box for the signature field",
  "field-button": "Click or drag where the button goes",
  "field-date": "Drag a box for the date field",
  "field-list": "Drag a box for the list",
  "m-scale": "Click both ends of a dimension you know (or drag along it)",
  "m-distance": "Click two points (or drag) to measure a distance",
  "m-perimeter": "Click each point · type a number for an exact length · double-click, right-click or Enter to finish",
  "m-area": "Click around the area · type a number for an exact length · double-click, right-click or Enter to finish",
  "m-count": "Click each item to count it",
  "m-angle": "Click an end, the corner, then the other end",
  "m-radius": "Click the centre, then the edge (or drag)",
  "m-diameter": "Click the centre, then the edge (or drag)",
  "m-arc": "Click the start, a point on the arc, then the end",
  "m-volume": "Click around the area · double-click, right-click or Enter, then give the depth",
  chest: "Click to place the tool · Esc when you're done",
  "m-fill": "Click inside a room or space to measure its area · Shift-click the space next to it to add it · draw lines across doorways to close them",
  "m-space": "Click around a room or area · double-click, right-click or Enter to finish, then name it",
  legend: "Click where the legend's top-left corner goes",
  seal: "Drag a box where your seal and digital signature go",
  "m-viewport": "Drag a box around a detail or plan drawn at a different scale",
  "m-cutout": "Click around a hole inside an area measurement · double-click, right-click or Enter to cut it out",
  "edit-text": "Click a line of text to change it · Enter to save · Esc to cancel",
  "add-text": "Click where the new text goes · it becomes part of the page, not a comment",
  highlight: "Drag across text · drag a box on scans",
  highlighter: "Drag over anything, like a marker pen · hold Shift for a straight stroke",
  underline: "Drag across text",
  strikeout: "Drag across text",
  squiggly: "Drag across text",
  note: "Click where the note goes",
  text: "Click (or drag a box) and type · click away or Esc to finish",
  callout: "Click what you are pointing at, then click (or drag) where the box goes · type · click away or Esc to finish",
  stamp: "Click or drag where the stamp goes",
  polygon: "Click each corner · double-click, right-click or Enter to finish",
  polyline: "Click each point · double-click, right-click or Enter to finish",
  cloud: "Click around the area · double-click, right-click or Enter to finish",
  ink: "Draw with the mouse, pen or finger",
};

/**
 * On touch screens the hint speaks of taps and drags. Two-point tools (callout, distance, line…)
 * only draw by dragging there, since a lifted finger can't hover to the second point.
 */
const TOUCH_HINTS: Partial<Record<ToolId, string>> = {
  select: "Tap a markup to select it · drag to move it · double-tap to edit",
  callout: "Drag from the target to where the box goes, then type",
  line: "Drag from one end to the other",
  arrow: "Drag from the tail to the tip",
  "m-scale": "Drag along a dimension you know",
  "m-distance": "Drag from one point to the other to measure",
  "m-radius": "Drag from the centre to the edge",
  "m-diameter": "Drag from the centre to the edge",
  text: "Tap (or drag a box) and type · tap away to finish",
};
const coarsePointer = window.matchMedia("(pointer: coarse)");
function setHint(text: string, tool?: ToolId): void {
  const touch = coarsePointer.matches;
  $("markup-hint").textContent = touch ? (tool && TOUCH_HINTS[tool]) || touchHint(text) : text;
}

const toHex = (c: [number, number, number]) => "#" + c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
const fromHex = (h: string): [number, number, number] => {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

// The tool rail: one labelled button per tool family (see toolgroups.ts).
const showFamilyTool = groupTools($("markup-bar"), $("tool-rail"), (tool) => annotator.setTool(tool as ToolId));

/**
 * Form fields are filled in, not moved, unless you're working with the Form fields tools:
 * picking one shows every field's frame (to move, resize or delete it) until you pick
 * Select on the rail or a tool from another family.
 */
function arrangeFields(on: boolean): void {
  if (document.body.classList.contains("arranging-fields") === on) return;
  document.body.classList.toggle("arranging-fields", on);
  void formLayer.reload();
}
document.querySelector('#tool-rail [data-tool="select"]')?.addEventListener("click", () => arrangeFields(false));

const chest = new ToolChest({
  start: (tool) => {
    if (!tool) {
      if (annotator.tool === "chest") annotator.setTool("select");
      return;
    }
    annotator.select(null);
    annotator.setTool("chest");
    setHint(`${tool.name}: click to place it · Esc when you're done`);
  },
  preset: (t) => {
    if (!t.preset) return;
    setMarkup(true);
    annotator.usePreset(t.preset.tool as ToolId, t.preset.style as Partial<Style>);
  },
  toast: (m) => toast(m),
});
// The Tool Chest holds your own tools, so it sits at the foot of the rail, after all the built-in families.
$("tool-rail").append(chest.wrap);

/** The start of the Markup bar names the tool in hand, so its settings make sense. */
function showToolChip(tool: ToolId): void {
  const chip = $("tool-chip");
  const btn = document.querySelector<HTMLElement>(`.tool-btn[data-tool="${tool}"]`);
  const name = tool === "chest" ? chest.current?.name ?? "Tool Chest" : tool === "vsearch" ? "Visual search" : toolName(tool) || "Select";
  chip.innerHTML = (btn?.querySelector("svg")?.outerHTML ?? "") + `<span></span>`;
  chip.querySelector("span")!.textContent = name;
  const family = btn?.closest<HTMLElement>(".tool-menu[data-family]")?.dataset.family;
  if (family) chip.dataset.family = family;
  else delete chip.dataset.family;
}

function showToolState(tool: ToolId, style: Style): void {
  for (const b of document.querySelectorAll<HTMLElement>(".tool-btn")) b.setAttribute("aria-pressed", String(b.dataset.tool === tool));
  showFamilyTool(tool);
  showToolChip(tool);
  if (tool.startsWith("field-")) arrangeFields(true);
  else if (tool !== "select") arrangeFields(false);
  setHint(TOOL_HINTS[tool] ?? "", tool);
  showStyle(style, tool);
}

const FAMILY_LABELS: [FontChoice, string][] = [
  ["sans", "Helvetica"],
  ["sans-b", "Helvetica Bold"],
  ["sans-i", "Helvetica Italic"],
  ["serif", "Times"],
  ["serif-b", "Times Bold"],
  ["serif-i", "Times Italic"],
  ["mono", "Courier"],
  ["mono-b", "Courier Bold"],
];

/** Font choices: text boxes get the three standard families; page text gets styles and matched fonts. */
function renderFamilies(style: Style, kind: string): void {
  const sel = $<HTMLSelectElement>("style-family");
  const pageText = kind === "add-text";
  const choices = pageText ? FAMILY_LABELS : FAMILY_LABELS.filter(([v]) => !v.includes("-"));
  sel.replaceChildren(
    ...(pageText && style.match ? [new Option(`${style.match.display} (from this PDF)`, "match")] : []),
    ...choices.map(([v, l]) => new Option(l, v)),
  );
  const fam = pageText ? style.family ?? "sans" : (style.family ?? "sans").split("-")[0];
  sel.value = pageText && style.match ? "match" : fam;
}

let pickingFont = false;

/** Match font: the next click on page text copies its font, size and colour into the text tool. */
function startFontPick(): void {
  pickingFont = !pickingFont;
  document.body.classList.toggle("picking-font", pickingFont);
  $("style-match").setAttribute("aria-pressed", String(pickingFont));
  if (pickingFont) toast("Click some text on the page to match its font.");
}

document.addEventListener(
  "pointerdown",
  async (e) => {
    if (!pickingFont || e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (!target.closest("#pages")) {
      if (!target.closest("#style-match")) startFontPick();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    startFontPick();
    const hit = viewer.pageFromPoint(e.clientX, e.clientY);
    const block = hit ? await engine.call("text-block-at", { page: hit.page, x: hit.x, y: hit.y }) : null;
    if (!block) {
      toast("There's no text there. Click on some text to match its font.");
      return;
    }
    const family = (block.family + (block.bold || block.italic ? "-" + (block.bold ? "b" : "") + (block.italic ? "i" : "") : "")) as FontChoice;
    const size = Math.round(block.size * 2) / 2;
    const tool = annotator.tool === "select" && annotator.selection?.type === "FreeText" ? "select" : annotator.tool;
    const isPageText = tool === "add-text";
    await annotator.setStyle({
      fontSize: size,
      color: block.color,
      family,
      ...(isPageText ? { match: { fontName: block.fontName, display: block.displayFont, family: block.family, bold: block.bold, italic: block.italic } } : {}),
    });
    refreshStyle();
    toast(isPageText ? `Matched ${block.displayFont}, ${size} pt.` : `Matched ${block.displayFont} as closely as text boxes allow: ${FAMILY_LABELS.find(([v]) => v === family.split("-")[0])![1]}, ${size} pt.`);
  },
  true,
);

$("style-match").addEventListener("click", () => startFontPick());
$("style-family").addEventListener("change", (e) => {
  const v = (e.target as HTMLSelectElement).value;
  if (v === "match") return;
  void annotator.setStyle({ family: v as FontChoice, match: null }).then(refreshStyle);
});

/** Show only the style controls that matter for a tool or markup type (lower case). */
function showStyleFields(k: string): void {
  const shapes = ["rect", "ellipse", "polygon", "cloud", "square", "circle"];
  const stroked = [...shapes, "line", "arrow", "polyline", "ink", "highlighter"];
  const visible: Record<string, boolean> = {
    width: stroked.includes(k),
    dash: [...shapes, "line", "arrow", "polyline"].includes(k) && k !== "cloud",
    ends: ["line", "arrow", "polyline"].includes(k),
    fill: shapes.includes(k),
    font: k === "text" || k === "freetext" || k === "add-text" || k === "callout",
    family: k === "text" || k === "freetext" || k === "add-text" || k === "callout",
    stamp: k === "stamp",
    type: typeKinds(k).length > 0,
    opacity: k !== "select" && k !== "snapshot",
  };
  for (const el of document.querySelectorAll<HTMLElement>(".style-field")) el.hidden = !visible[el.dataset.for!];
  document.querySelector<HTMLElement>(".swatches")!.hidden = k === "select" || k === "snapshot";
}

/**
 * The Markup bar wraps onto a second row when a tool shows more style controls. Keep it as tall
 * as the tallest set of controls makes it, so the pages don't move (or re-fit their zoom) as tools
 * and selections change, e.g. when a callout tool is picked or a finished callout gets selected.
 */
let markupBarFor = "";
function steadyMarkupBar(): void {
  const bar = $("markup-bar");
  if (bar.hidden) return;
  // Measured once per window width, all in one go (nothing is drawn in between).
  const key = String(window.innerWidth);
  if (markupBarFor === key) return;
  // Phones: the bar is only as tall as what it shows (see keepPagesStill), so a phone with
  // no settings showing keeps that row for the pages.
  if (matchMedia("(max-width: 720px)").matches) {
    bar.style.minHeight = "";
    markupBarFor = key;
    return;
  }
  const parts = [...bar.querySelectorAll<HTMLElement>(".style-field, .swatches")];
  const was = parts.map((p) => p.hidden);
  bar.style.minHeight = "";
  let h = 0;
  for (const k of ["line", "rect", "callout", "stamp", "ink", "add-text", "m-area", "selected-measure"]) {
    showStyleFields(k === "selected-measure" ? "polygon" : k);
    if (k === "selected-measure") measurementFields();
    h = Math.max(h, bar.offsetHeight);
  }
  parts.forEach((p, i) => (p.hidden = was[i]));
  bar.style.minHeight = `${h}px`;
  markupBarFor = key;
}
window.addEventListener("resize", () => steadyMarkupBar());

/**
 * Phones: the Markup bar grows a settings row when a tool or markup has settings and loses it
 * again on Select, which moves the top of the pages' view. Move the pages by the same amount,
 * so the drawing stays where it was on screen: by scrolling, or, where there's no more to
 * scroll (the very top or bottom, or a sheet shorter than the screen), with room added above
 * or below the pages.
 */
function keepPagesStill(): void {
  const scroller = $("scroller");
  const pages = $("pages");
  const bar = $("markup-bar");
  let was = 0;
  let above = 0;
  let below = 0;
  const pad = (top: number, bottom: number) => {
    pages.style.paddingTop = pages.style.paddingBottom = "";
    const cs = getComputedStyle(pages);
    above = Math.max(0, Math.ceil(top));
    below = Math.max(0, Math.ceil(bottom));
    if (above) pages.style.paddingTop = `${parseFloat(cs.paddingTop) + above}px`;
    if (below) pages.style.paddingBottom = `${parseFloat(cs.paddingBottom) + below}px`;
  };
  const check = () => {
    // Only the bar changing height while it's showing: not it appearing with a document.
    const now = bar.hidden ? 0 : bar.offsetHeight;
    const grew = was && now ? now - was : 0;
    was = now;
    if (!grew || !matchMedia("(max-width: 720px)").matches) return;
    // The pages must move up by `grew` (down when it's negative). Room added above goes first.
    let top = above;
    let st = scroller.scrollTop + grew;
    if (grew > 0) {
      const off = Math.min(top, grew);
      top -= off;
      st -= off;
    } else if (st < 0) {
      top -= st;
      st = 0;
    }
    // Enough below to scroll that far, even once the bar shrinks back (or the browser would
    // pull the pages down as the view gets taller, before this can scroll them).
    const content = pages.offsetHeight - above - below;
    const bottom = scroller.clientHeight + now + st - content - top;
    pad(top, bottom);
    scroller.scrollTop = st;
  };
  // Right after whatever changed the bar (before the next tap is handled: a double-tap's second
  // tap must land where the first did), and on any other resize.
  new MutationObserver(check).observe(bar, { attributes: true, childList: true, subtree: true, characterData: true });
  new ResizeObserver(check).observe(bar);
}
keepPagesStill();

/** Show the style controls that matter for a tool or a selected markup type. */
function showStyle(style: Style, kind: string): void {
  const k = kind.toLowerCase();
  showStyleFields(k);
  steadyMarkupBar();
  const hex = toHex(style.color);
  for (const s of document.querySelectorAll<HTMLElement>(".swatch")) s.classList.toggle("on", s.dataset.color === hex);
  $<HTMLInputElement>("style-color").value = hex;
  $<HTMLSelectElement>("style-width").value = String(style.width);
  $<HTMLSelectElement>("style-dash").value = style.dash ?? "solid";
  const ends = style.ends ?? ["None", k === "arrow" ? "OpenArrow" : "None"];
  $<HTMLSelectElement>("style-start").value = ends[0];
  $<HTMLSelectElement>("style-end").value = ends[1];
  $<HTMLSelectElement>("style-fill").value = style.fill ? toHex(style.fill) : "";
  const sizeSel = $<HTMLSelectElement>("style-font");
  if (![...sizeSel.options].some((o) => o.value === String(style.fontSize))) {
    // A matched size like 10.5 gets its own entry, kept in order.
    const opt = new Option(String(style.fontSize), String(style.fontSize));
    const after = [...sizeSel.options].find((o) => Number(o.value) > style.fontSize);
    sizeSel.add(opt, after ?? null);
  }
  sizeSel.value = String(style.fontSize);
  renderFamilies(style, k);
  $<HTMLSelectElement>("style-opacity").value = String(style.opacity);
  if (style.stamp) $<HTMLSelectElement>("style-stamp").value = style.stamp;
  void css;
}

function setMarkup(on: boolean): void {
  if (on && !state.info) return;
  document.body.classList.toggle("marking", on);
  // Fields get frames to move and resize while marking up; inputs again after.
  void formLayer.reload();
  $("markup-bar").hidden = !on;
  $("tool-rail").hidden = !on;
  if (!on) {
    annotator.setTool("select");
    arrangeFields(false);
  }
  else {
    showToolState(annotator.tool, annotator.style);
    askAuthorOnce();
  }
}

/** Markups carry their author's name: ask for it once, the first time a document opens without one. */
function askAuthorOnce(): void {
  try {
    if (authorName() || localStorage.getItem("scottpdf.askedAuthor")) return;
    localStorage.setItem("scottpdf.askedAuthor", "1");
  } catch {
    return;
  }
  toast("Your markups don't have a name on them yet.", {
    label: "Add your name",
    run: async () => {
      const v = await openForm({
        title: "Your name",
        description: "Shown as the author of your markups and comments, here and in other PDF apps. You can change it any time in the Comments tab.",
        fields: [{ kind: "text", key: "name", label: "Name", value: "", required: true }],
        submitLabel: "Save",
      });
      if (!v) return;
      const name = String(v.name).trim();
      try {
        localStorage.setItem("scottpdf.author", name);
      } catch {
        /* storage unavailable */
      }
      const field = document.querySelector<HTMLInputElement>("#cm-author");
      if (field) field.value = name;
    },
  });
}

for (const b of document.querySelectorAll<HTMLElement>(".tool-btn")) b.addEventListener("click", () => annotator.setTool(b.dataset.tool as ToolId));
for (const s of document.querySelectorAll<HTMLElement>(".swatch")) s.addEventListener("click", () => void annotator.setStyle({ color: fromHex(s.dataset.color!) }).then(refreshStyle));
$("style-color").addEventListener("change", (e) => void annotator.setStyle({ color: fromHex((e.target as HTMLInputElement).value) }).then(refreshStyle));
$("style-width").addEventListener("change", (e) => void annotator.setStyle({ width: Number((e.target as HTMLSelectElement).value) }));
$("style-dash").addEventListener("change", (e) => void annotator.setStyle({ dash: (e.target as HTMLSelectElement).value as DashStyle }));
for (const id of ["style-start", "style-end"])
  $(id).addEventListener("change", () => void annotator.setStyle({ ends: [$<HTMLSelectElement>("style-start").value, $<HTMLSelectElement>("style-end").value] }));
$("style-fill").addEventListener("change", (e) => {
  const v = (e.target as HTMLSelectElement).value;
  void annotator.setStyle({ fill: v ? fromHex(v) : null });
});
$("style-font").addEventListener("change", (e) => void annotator.setStyle({ fontSize: Number((e.target as HTMLSelectElement).value) }));
$("style-opacity").addEventListener("change", (e) => void annotator.setStyle({ opacity: Number((e.target as HTMLSelectElement).value) }));
$("style-stamp").addEventListener("change", (e) => void annotator.setStyle({ stamp: (e.target as HTMLSelectElement).value }));
function refreshStyle(): void {
  const a = annotator.selection;
  if (!a) showToolState(annotator.tool, annotator.style);
}

const fileInput = $<HTMLInputElement>("file-input");
const insertInput = $<HTMLInputElement>("insert-input");
const pageInput = $<HTMLInputElement>("page-input");
const zoomSelect = $<HTMLSelectElement>("zoom-select");
const zoomCustom = $<HTMLOptionElement>("zoom-custom");
const passwordDialog = $<HTMLDialogElement>("password-dialog");
const passwordInput = $<HTMLInputElement>("password-input");

/** The open document, as far as the interface is concerned. */
const state = {
  info: null as DocumentInfo | null,
  name: "",
  size: 0,
  /** Where Save writes, when the browser lets us write back to the file. */
  handle: null as FileSystemFileHandleLike | null,
  /** Recent-files / tab id of this document. */
  id: "",
};

interface FileSystemFileHandleLike {
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: BlobPart): Promise<void>; close(): Promise<void> }>;
  queryPermission?(o: { mode: string }): Promise<string>;
  requestPermission?(o: { mode: string }): Promise<string>;
}

type PickerWindow = Window & {
  showOpenFilePicker?(o: unknown): Promise<FileSystemFileHandleLike[]>;
  showSaveFilePicker?(o: unknown): Promise<FileSystemFileHandleLike>;
};
const pickerWindow = window as PickerWindow;

const PDF_TYPES = [{ description: "PDF documents", accept: { "application/pdf": [".pdf"] } }];
const OPEN_TYPES = [
  {
    description: "PDFs, images and documents",
    accept: {
      "application/pdf": [".pdf"],
      "image/*": [".png", ".jpg", ".jpeg", ".gif", ".bmp", ".tif", ".tiff", ".webp", ".avif", ".svg", ".heic", ".heif"],
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
      "application/vnd.openxmlformats-officedocument.presentationml.presentation": [".pptx"],
      "text/html": [".html", ".htm"],
      "text/plain": [".txt", ".md", ".markdown", ".log"],
      "text/csv": [".csv", ".tsv"],
      "application/epub+zip": [".epub"],
    },
  },
];

// ---- Opening files ----------------------------------------------------------

async function kindOf(file: File): Promise<FileKind | null> {
  return fileKind(file) ?? sniffKind(new Uint8Array(await file.slice(0, 1024).arrayBuffer()));
}

/** Open one PDF, or several files (merged in order), or images (made into a PDF). */
async function openFiles(files: File[], handle: FileSystemFileHandleLike | null = null): Promise<void> {
  if (!files.length) return;
  if (!(await confirmDiscard())) return;
  $("demo-banner").hidden = true;
  const convertKind = files.length === 1 && !fileKind(files[0]) ? sourceKind(files[0].name, files[0].type) : null;
  if (convertKind) return openConverted(files[0], convertKind);
  const kinds = await Promise.all(files.map(kindOf));
  const bad = files.find((_, i) => !kinds[i]);
  if (bad) {
    toast(`“${bad.name}” isn't a PDF or an image ScottPDF can open.`);
    return;
  }
  const first = files[0];
  setLoading(files.length > 1 ? `Opening ${files.length} files…` : `Opening ${first.name}…`);
  try {
    search.reset();
    annotator.reset();
    formLayer.reset();
    comments.clear();
    markupsList.clear();
    pageTree.clear();
    formatPanel.refresh();
    takeoff.clear();
    overlay.close();
    split.reset();
    viewer.clear();
    if (organizer.isOpen) setOrganize(false);
    let result: OpenResult;
    const allImages = kinds.every((k) => k === "image");
    if (allImages) {
      const images = await Promise.all(files.map((f) => engineImage(f, f.name)));
      result = await engine.call("open-images", { images }, images);
    } else {
      const data = await first.arrayBuffer();
      result = await engine.call("open", { data, kind: kinds[0]! }, [data]);
    }
    while (result.status !== "ok") {
      setLoading(null);
      const password = await askPassword(result);
      if (password === null) {
        await engine.call("close", {});
        showWelcome();
        return;
      }
      setLoading("Unlocking…");
      result = await engine.call("unlock", { password });
    }
    const merged = files.length > 1;
    state.name = allImages ? `${baseName(first.name)}.pdf` : merged ? `${baseName(first.name)}-merged.pdf` : first.name;
    state.size = merged || allImages ? 0 : first.size;
    state.handle = merged || allImages || kinds[0] !== "pdf" ? null : handle;
    state.id = session.newId();
    showDocument(result.info);
    addTab();
    if (!allImages && merged) await insertFiles(result.info.pageCount, files.slice(1));
    else if (!allImages) void announceSignatures(engine, toast).catch(console.error);
    scheduleAutosave(200);
  } catch (err) {
    console.error(err);
    toast(`Couldn't open “${first.name}”. ${errorText(err)}`);
    showWelcome();
  } finally {
    setLoading(null);
  }
}

/** Open a Word, Excel, PowerPoint, HTML, Markdown, text or e-book file as a new PDF. */
async function openConverted(file: File, kind: NonNullable<ReturnType<typeof sourceKind>>): Promise<void> {
  setLoading(`Converting ${file.name} to PDF…`);
  try {
    search.reset();
    annotator.reset();
    formLayer.reset();
    comments.clear();
    markupsList.clear();
    pageTree.clear();
    formatPanel.refresh();
    takeoff.clear();
    overlay.close();
    split.reset();
    viewer.clear();
    if (organizer.isOpen) setOrganize(false);
    let result: OpenResult;
    let notes: string[] = [];
    if (kind === "pptx") {
      const { readPptx } = await import("./pptx");
      const { deck, images, warnings } = await readPptx(await file.arrayBuffer());
      notes = warnings;
      result = await engine.call("open-slides", { deck, images }, images);
    } else {
      const prepared = await prepareForPdf(file, kind);
      result = await engine.call("open-reflow", prepared, [prepared.data]);
    }
    if (result.status !== "ok") throw new Error("conversion failed");
    state.name = `${baseName(file.name)}.pdf`;
    state.size = 0;
    state.handle = null;
    state.id = session.newId();
    showDocument(result.info);
    addTab();
    scheduleAutosave(200);
    if (notes.length) toast(`Converted. ${notes.join(" ")}`);
    else if (kind === "other-office") toast("Converted. This format keeps its text but not its layout or pictures.");
  } catch (err) {
    console.error(err);
    toast(`Couldn't convert “${file.name}”. ${err instanceof Error && err.message !== "conversion failed" ? err.message : "The file may be damaged or unsupported."}`);
    showWelcome();
  } finally {
    setLoading(null);
  }
}

function errorText(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return /password|browser can't/i.test(msg) ? msg : "The file may be damaged or in an unsupported format.";
}

async function chooseFiles(): Promise<void> {
  if (pickerWindow.showOpenFilePicker) {
    try {
      const handles = await pickerWindow.showOpenFilePicker({ multiple: true, types: OPEN_TYPES, id: "scottpdf-open" });
      const files = await Promise.all(handles.map((h) => h.getFile()));
      await openFiles(files, handles.length === 1 ? handles[0] : null);
    } catch (err) {
      if ((err as DOMException).name !== "AbortError") fileInput.click();
    }
  } else fileInput.click();
}

function showDocument(info: DocumentInfo): void {
  document.body.classList.add("has-doc");
  $("welcome").hidden = true;
  $<HTMLButtonElement>("toggle-sidebar").disabled = false;
  viewer.load(info);
  applyInfo(info, false);
  // Markup tools are always out while a document is open: no mode to switch on.
  if (!organizer.isOpen) setMarkup(true);
  $("scroller").focus({ preventScroll: true });
}

function showWelcome(): void {
  void renderRecent();
  state.id = "";
  state.info = null;
  state.name = "";
  state.size = 0;
  state.handle = null;
  search.close();
  if (organizer.isOpen) setOrganize(false);
  setMarkup(false);
  annotator.reset();
  comments.clear();
  markupsList.clear();
  pageTree.clear();
  formatPanel.refresh();
    takeoff.clear();
    overlay.close();
    split.reset();
  $<HTMLButtonElement>("toggle-sidebar").disabled = true;
  document.body.classList.remove("has-doc");
  $("demo-banner").hidden = true;
  $("welcome").hidden = false;
  $("doc-title").textContent = "";
  showSaveStatus(false);
  // Back at the start screen: a good moment to switch to a waiting new version.
  setTimeout(() => updateIfIdle(appHost), 0);
  document.title = "ScottPDF — free PDF editor, nothing uploaded";
}

let savedFlashTimer = 0;
let wasDirty = false;

/** The chip next to the title: "Unsaved changes" (click to save), or a brief "Saved". */
function showSaveStatus(dirty: boolean): void {
  const chip = $<HTMLButtonElement>("save-status");
  clearTimeout(savedFlashTimer);
  if (dirty) {
    chip.hidden = false;
    chip.className = "save-status unsaved";
    chip.innerHTML = "<span>Unsaved</span>";
    chip.title = session.enabled()
      ? "Your changes are kept in this browser, but aren't in the file until you save. Click to save (Ctrl+S)."
      : "Your changes aren't saved yet. Click to save (Ctrl+S).";
    chip.setAttribute("aria-label", "Unsaved changes. Save now.");
    $("save-btn").title = "Unsaved changes. Save (Ctrl+S)";
  } else if (wasDirty) {
    // Brief "Saved" on the Save button too, for narrow toolbars.
    const btn = $("save-btn");
    btn.classList.add("just-saved");
    btn.title = "Saved";
    setTimeout(() => {
      btn.classList.remove("just-saved");
      btn.title = "Save (Ctrl+S)";
    }, 3000);
    chip.hidden = false;
    chip.className = "save-status saved";
    chip.innerHTML = "<span>Saved</span>";
    chip.title = "All changes are saved.";
    chip.setAttribute("aria-label", "All changes saved");
    savedFlashTimer = window.setTimeout(() => (chip.hidden = true), 3000);
  } else chip.hidden = true;
  wasDirty = dirty;
}

$("save-status").addEventListener("click", () => {
  if (state.info?.history.dirty) void save();
});

/** Back to the start screen (recent files). With autosave on, the document's work is kept. */
async function goHome(): Promise<void> {
  if (!state.info) {
    showWelcome();
    return;
  }
  if (session.enabled()) await autosaveNow();
  else if (state.info.history.dirty && !(await confirmDialog("Leave without saving?", "Your changes to this document aren't saved. Turn on “Remember recent files” on the start screen to keep work between visits.", "Leave"))) return;
  await engine.call("close", {});
  viewer.clear();
  showWelcome();
  renderTabs();
}

$("home-btn").addEventListener("click", () => void goHome());

/** Bring the interface up to date with the document. */
/**
 * The pages an edit changes, so only those are drawn again (true: any page may have changed).
 * Redrawing every page on screen, and every thumbnail, after each measurement was most of
 * the wait before a new markup showed on a big drawing set.
 */
function pagesChanged(op: EditOp): true | number[] {
  switch (op.op) {
    case "annot-add":
    case "annot-add-many":
    case "annot-update":
    case "annot-order":
    case "measure":
    case "measure-label":
    case "measure-kind":
    case "measure-props":
    case "measure-cutout":
    case "legend-add":
    case "legend-update":
    case "field-add":
    case "field-delete":
      return [op.page];
    case "annot-update-many":
    case "annot-order-many":
    case "annot-delete":
    case "annot-rotate":
    case "measure-meta":
    case "annot-add-batch":
    case "measure-batch":
      return [...new Set(op.items.map((i) => i.page))];
    default:
      // Filling a field can recalculate fields on other pages, so those reload everything.
      return true;
  }
}

function applyInfo(info: DocumentInfo, reloadViews: boolean | number[] = true, markupsOnly = false): void {
  const before = state.info;
  state.info = info;
  invalidateFill();
  updatePageInfo();
  if (reloadViews) {
    const samePages =
      !!before && before.pageCount === info.pageCount && before.pages.every((p, i) => p.width === info.pages[i].width && p.height === info.pages[i].height && p.x0 === info.pages[i].x0 && p.y0 === info.pages[i].y0);
    if (samePages) {
      // Same pages, new content: redraw in place without rebuilding the view.
      const pages = Array.isArray(reloadViews) ? reloadViews : undefined;
      viewer.update(info);
      // Markups aren't part of the page text, so the text layer stays as it is.
      viewer.refresh(pages, !markupsOnly);
      void annotator.reload(pages);
      void formLayer.reload(pages);
      if (organizer.isOpen) organizer.load(info, organizer.selection);
      // A whole-document change (undo, replace, a tool) can change the text: search again.
      if (!pages) search.refresh();
    } else {
      search.refresh();
      annotator.reset();
      formLayer.reset();
      $("sidebar").classList.remove("open-mobile");
      viewer.load(info, { page: viewer.currentPage });
      if (organizer.isOpen) organizer.load(info, organizer.selection);
    }
    comments.refresh();
    markupsList.refresh();
    pageTree.refresh();
    formatPanel.refreshSoon();
    takeoff.refresh();
    split.documentChanged(info);
  }
  const h = info.history;
  const undo = $<HTMLButtonElement>("undo-btn");
  const redo = $<HTMLButtonElement>("redo-btn");
  undo.disabled = !h.canUndo;
  redo.disabled = !h.canRedo;
  undo.title = h.undoLabel ? `Undo ${h.undoLabel.toLowerCase()} (Ctrl+Z)` : "Undo (Ctrl+Z)";
  redo.title = h.redoLabel ? `Redo ${h.redoLabel.toLowerCase()} (Ctrl+Shift+Z)` : "Redo (Ctrl+Shift+Z)";
  const meaningful = info.title && info.title.length < 120 && !/^(untitled|document\d*|microsoft word - .*|\s*)$/i.test(info.title);
  const title = meaningful ? info.title! : state.name;
  $("doc-title").textContent = title;
  showSaveStatus(h.dirty);
  $("doc-title").title = state.name + (h.dirty ? " — unsaved changes" : "");
  document.title = `${h.dirty ? "• " : ""}${title} — ScottPDF`;
  $("save-btn").classList.toggle("attention", h.dirty);
  renderTabs();
  scheduleAutosave();
}

function askPassword(result: Exclude<OpenResult, { status: "ok" }>): Promise<string | null> {
  $("password-message").textContent =
    result.status === "wrong-password"
      ? "That password didn't work. Try again."
      : "Enter the password to open it. It stays on this device.";
  passwordInput.value = "";
  passwordDialog.showModal();
  passwordInput.focus();
  return new Promise((resolve) => {
    const done = (value: string | null) => {
      passwordDialog.close();
      $("password-form").removeEventListener("submit", onSubmit);
      $("password-cancel").removeEventListener("click", onCancel);
      passwordDialog.removeEventListener("cancel", onCancel);
      resolve(value);
    };
    const onSubmit = (e: Event) => {
      e.preventDefault();
      done(passwordInput.value);
    };
    const onCancel = (e: Event) => {
      e.preventDefault();
      done(null);
    };
    $("password-form").addEventListener("submit", onSubmit);
    $("password-cancel").addEventListener("click", onCancel);
    passwordDialog.addEventListener("cancel", onCancel);
  });
}

async function confirmDiscard(): Promise<boolean> {
  if (!state.info?.history.dirty) return true;
  // With autosave on, the work is safe in recent files; switching is fine.
  if (session.enabled() && state.id) {
    await autosaveNow();
    return true;
  }
  return confirmDialog("Discard unsaved changes?", `“${state.name}” has changes that haven't been saved.`, "Discard changes");
}

$("open-btn").addEventListener("click", () => void chooseFiles());
$("welcome-open").addEventListener("click", () => void chooseFiles());

/** Demo plans ship with the app (public/demo/) so people can try the tools without a file of their own. */
async function openDemo(name: string): Promise<void> {
  setLoading(`Opening ${name}…`);
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}demo/${name}`);
    if (!res.ok) throw new Error(`The demo file didn't load (${res.status}).`);
    const file = new File([await res.blob()], name, { type: "application/pdf" });
    setLoading(null);
    await openFiles([file]);
    if (state.info && state.name === name) $("demo-banner").hidden = false;
  } catch (err) {
    console.error(err);
    toast(`Couldn't open the demo. ${errorText(err)}`);
  } finally {
    setLoading(null);
  }
}
$("demo-save").addEventListener("click", () => $("save-copy-btn").click());
$("demo-close").addEventListener("click", () => ($("demo-banner").hidden = true));
for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-demo]")) {
  btn.addEventListener("click", () => void openDemo(btn.dataset.demo!));
}
fileInput.addEventListener("change", () => {
  const files = Array.from(fileInput.files ?? []);
  fileInput.value = "";
  void openFiles(files);
});

// ---- Editing ------------------------------------------------------------------

let busyDepth = 0;
async function busy<T>(label: string, fn: () => Promise<T>): Promise<T> {
  busyDepth++;
  const timer = setTimeout(() => setLoading(label), 150);
  try {
    return await fn();
  } finally {
    clearTimeout(timer);
    if (--busyDepth === 0) setLoading(null);
  }
}

async function edit(op: EditOp, label = "Working…"): Promise<(DocumentInfo & { createdId?: number; count?: number; report?: unknown }) | null> {
  if (!state.info) return null;
  try {
    const transfer = op.op === "insert-file" ? [op.data] : [];
    const info = await busy(label, () => engine.call("edit", op, transfer));
    applyInfo(info, pagesChanged(op), MARKUP_ONLY.has(op.op));
    return info;
  } catch (err) {
    console.error(err);
    toast(err instanceof Error ? err.message : "That didn't work.");
    return null;
  }
}

async function undo(): Promise<void> {
  if (!state.info?.history.canUndo) return;
  const label = state.info.history.undoLabel;
  applyInfo(await busy("Undoing…", () => engine.call("undo", {})));
  if (label) toast(`Undid ${label.toLowerCase()}.`);
}

async function redo(): Promise<void> {
  if (!state.info?.history.canRedo) return;
  const label = state.info.history.redoLabel;
  applyInfo(await busy("Redoing…", () => engine.call("redo", {})));
  if (label) toast(`Redid ${label.toLowerCase()}.`);
}

async function insertFiles(at: number, files: File[]): Promise<void> {
  let pos = at;
  for (const file of files) {
    const kind = await kindOf(file);
    if (!kind) {
      toast(`Skipped “${file.name}”: not a PDF or image.`);
      continue;
    }
    const before = state.info?.pageCount ?? 0;
    let data: ArrayBuffer;
    try {
      data = kind === "image" ? await engineImage(file, file.name) : await file.arrayBuffer();
    } catch (err) {
      toast(`Skipped “${file.name}”: ${errorText(err)}`);
      continue;
    }
    try {
      const info = await busy(`Adding ${file.name}…`, () => engine.call("edit", { op: "insert-file", at: pos, data, kind }, [data]));
      applyInfo(info);
      pos += info.pageCount - before;
    } catch (err) {
      if (/password/i.test(String(err))) {
        const password = await askPassword({ status: "needs-password" });
        if (password !== null) {
          const again = await file.arrayBuffer();
          try {
            const info = await busy(`Adding ${file.name}…`, () => engine.call("edit", { op: "insert-file", at: pos, data: again, kind, password }, [again]));
            applyInfo(info);
            pos += info.pageCount - before;
            continue;
          } catch {
            /* fall through */
          }
        }
      }
      toast(`Couldn't add “${file.name}”. ${errorText(err)}`);
    }
  }
  if (pos > at) toast(`Added ${pos - at} page${pos - at === 1 ? "" : "s"}.`);
}

let insertAt = 0;
function pickInsertFiles(at: number): void {
  insertAt = at;
  insertInput.click();
}
insertInput.addEventListener("change", () => {
  const files = Array.from(insertInput.files ?? []);
  insertInput.value = "";
  void insertFiles(insertAt, files);
});

// ---- Saving -------------------------------------------------------------------

async function writeHandle(handle: FileSystemFileHandleLike, data: ArrayBuffer): Promise<boolean> {
  try {
    if (handle.queryPermission && (await handle.queryPermission({ mode: "readwrite" })) !== "granted") {
      if (!handle.requestPermission || (await handle.requestPermission({ mode: "readwrite" })) !== "granted") return false;
    }
    const w = await handle.createWritable();
    await w.write(data);
    await w.close();
    return true;
  } catch (err) {
    console.error(err);
    return false;
  }
}

/** Ask where to save. Returns a handle, "download" when the browser can't ask, or null if cancelled. */
async function pickSaveTarget(name: string): Promise<FileSystemFileHandleLike | "download" | null> {
  if (!pickerWindow.showSaveFilePicker) return "download";
  try {
    return await pickerWindow.showSaveFilePicker({ suggestedName: name, types: PDF_TYPES, id: "scottpdf-save" });
  } catch (err) {
    return (err as DOMException).name === "AbortError" ? null : "download";
  }
}

async function save(): Promise<void> {
  if (!state.info) return;
  if (!state.handle) return saveAs();
  const { data, info } = await busy("Saving…", () => engine.call("save", {}));
  if (await writeHandle(state.handle, data)) {
    state.size = data.byteLength;
    applyInfo(info, false);
    toast(`Saved “${state.handle.name}”.`);
  } else {
    toast("Couldn't write to the original file. Choose where to save it.");
    state.handle = null;
    await saveAs();
  }
}

async function saveAs(): Promise<void> {
  if (!state.info) return;
  const target = await pickSaveTarget(state.name);
  if (!target) return;
  const { data, info } = await busy("Saving…", () => engine.call("save", {}));
  if (target === "download") download(data, state.name);
  else if (!(await writeHandle(target, data))) {
    toast("Couldn't save there. Downloading instead.");
    download(data, state.name);
  } else {
    state.handle = target;
    state.name = target.name;
  }
  state.size = data.byteLength;
  applyInfo(info, false);
}

/** Save a copy (compressed, protected…) without changing where Save writes. Returns its size. */
async function saveCopy(opts: SaveOptions, name: string, markSaved: boolean): Promise<number | null> {
  const target = await pickSaveTarget(name);
  if (!target) return null;
  const { data, info } = await busy("Saving…", () => engine.call("save", { ...opts, markSaved }));
  const size = data.byteLength;
  if (target === "download") download(data, name);
  else if (!(await writeHandle(target, data))) download(data, name);
  applyInfo(info, false);
  return size;
}

$("save-btn").addEventListener("click", () => void save());
const saveMore = $("save-more");
const saveMenu = $("save-menu");
function setSaveMenu(open: boolean): void {
  saveMenu.hidden = !open;
  saveMore.setAttribute("aria-expanded", String(open));
  if (open) saveMenu.querySelector<HTMLElement>(".menu-item")?.focus();
}
saveMore.addEventListener("click", () => setSaveMenu(saveMenu.hidden));
document.addEventListener("pointerdown", (e) => {
  if (!saveMenu.hidden && !(e.target as HTMLElement).closest(".split")) setSaveMenu(false);
});
saveMenu.addEventListener("keydown", (e) => {
  const items = Array.from(saveMenu.querySelectorAll<HTMLElement>(".menu-item"));
  const i = items.indexOf(document.activeElement as HTMLElement);
  if (e.key === "Escape") {
    setSaveMenu(false);
    saveMore.focus();
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
  }
});
$("save-as-btn").addEventListener("click", () => {
  setSaveMenu(false);
  void saveAs();
});
$("save-copy-btn").addEventListener("click", () => {
  setSaveMenu(false);
  if (!state.info) return;
  void saveCopy({}, `${state.name.replace(/\.pdf$/i, "")} copy.pdf`, false).catch((err) => {
    console.error(err);
    toast("Couldn't save the copy.");
  });
});
$("undo-btn").addEventListener("click", () => void undo());
$("redo-btn").addEventListener("click", () => void redo());

/** Set while reloading to update: the work is already kept, so no "Leave site?" warning. */
let reloadingForUpdate = false;

window.addEventListener("beforeunload", (e) => {
  if (state.info?.history.dirty && !reloadingForUpdate) {
    e.preventDefault();
    e.returnValue = "";
  }
});

// ---- Organize and tools -------------------------------------------------------

function setOrganize(on: boolean): void {
  if (on && !state.info) return;
  document.body.classList.toggle("organizing", on);
  $("organize-btn").setAttribute("aria-pressed", String(on));
  if (on) {
    search.close();
    setMarkup(false);
    organizer.open(state.info!, viewer.currentPage);
  } else if (organizer.isOpen) {
    const sel = organizer.selection;
    organizer.close();
    setMarkup(true);
    if (sel.length) viewer.goTo(sel[0]);
    $("scroller").focus({ preventScroll: true });
  }
}
$("organize-btn").addEventListener("click", () => setOrganize(!organizer.isOpen));

const toolContext: ToolContext = {
  engine,
  info: () => state.info!,
  fileName: () => state.name,
  fileSize: () => state.size,
  currentPage: () => viewer.currentPage,
  selection: () => (organizer.isOpen ? organizer.selection : []),
  edit,
  saveCopy,
  insertFiles,
  busy,
  progress,
  toast,
  goTo: (page) => viewer.goTo(page),
  overlay: (file) => overlay.open(file),
  split: () => split.open(viewer.currentPage),
  visualSearch: () => {
    setMarkup(true);
    annotator.select(null);
    annotator.setTool("vsearch");
    setHint("Visual search: drag a box around the symbol to find · Esc to cancel");
    toast("Drag a box around the symbol you want to find.");
  },
};

const overlay = new Overlay(viewer, { toast: (m) => toast(m), info: () => state.info });

// Menus on small screens open just below the toolbar, however many rows it has.
new ResizeObserver(() => {
  document.documentElement.style.setProperty("--toolbar-bottom", `${document.querySelector(".toolbar")!.getBoundingClientRect().bottom}px`);
}).observe(document.querySelector(".toolbar")!);

const toolsBtn = $("tools-btn");
const toolsMenu = $("tools-menu");
function setMenu(open: boolean): void {
  if (open) {
    buildToolsMenu(toolsMenu, toolContext, (tool) => {
      setMenu(false);
      void tool.run(toolContext).catch((err) => {
        console.error(err);
        toast(err instanceof Error ? err.message : "That didn't work.");
      });
    });
  }
  toolsMenu.hidden = !open;
  toolsBtn.setAttribute("aria-expanded", String(open));
  if (open) {
    placeToolsMenu();
    toolsMenu.scrollTop = 0;
    // Phones would pop the keyboard up; focus the filter only with a real keyboard around.
    if (matchMedia("(hover: hover)").matches) toolsMenu.querySelector<HTMLElement>(".menu-find")?.focus();
    else toolsMenu.querySelector<HTMLElement>(".menu-item")?.focus();
  }
}
/** The wide Pages & file box opens under its button, kept on screen (phones: the usual full-width menu). */
function placeToolsMenu(): void {
  if (matchMedia("(max-width: 900px)").matches) {
    toolsMenu.style.left = toolsMenu.style.top = "";
    return;
  }
  const r = toolsBtn.getBoundingClientRect();
  toolsMenu.style.top = `${r.bottom + 6}px`;
  toolsMenu.style.left = `${Math.max(12, Math.min(r.left, innerWidth - toolsMenu.offsetWidth - 12))}px`;
}
window.addEventListener("resize", () => {
  if (!toolsMenu.hidden) placeToolsMenu();
});
toolsBtn.addEventListener("click", () => setMenu(toolsMenu.hidden));
document.addEventListener("pointerdown", (e) => {
  if (!toolsMenu.hidden && !(e.target as HTMLElement).closest(".menu-wrap")) setMenu(false);
});
toolsMenu.addEventListener("keydown", (e) => {
  const items = Array.from(toolsMenu.querySelectorAll<HTMLElement>(".menu-item:not([hidden])"));
  const i = items.indexOf(document.activeElement as HTMLElement);
  if (e.key === "Escape") {
    setMenu(false);
    toolsBtn.focus();
  } else if (e.key === "ArrowDown") {
    e.preventDefault();
    items[(i + 1) % items.length]?.focus();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    items[(i - 1 + items.length) % items.length]?.focus();
  } else if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && i >= 0 && !(e.target instanceof HTMLInputElement)) {
    // Across the cards: the first tool of the next (or previous) group.
    e.preventDefault();
    const cards = Array.from(toolsMenu.querySelectorAll<HTMLElement>(".tools-group:not([hidden])"));
    const at = cards.findIndex((c) => c.contains(items[i]));
    const next = cards[(at + (e.key === "ArrowRight" ? 1 : cards.length - 1)) % cards.length];
    next?.querySelector<HTMLElement>(".menu-item:not([hidden])")?.focus();
  }
});

// ---- Drag and drop ------------------------------------------------------------

let dragDepth = 0;
const dropOverlay = $("drop-overlay");
const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
window.addEventListener("dragenter", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  $("drop-target").textContent = organizer.isOpen ? "Drop to add these pages" : "Drop to open";
  dropOverlay.hidden = false;
});
window.addEventListener("dragover", (e) => {
  if (hasFiles(e)) e.preventDefault();
});
window.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) dropOverlay.hidden = true;
});
window.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.hidden = true;
  const files = Array.from(e.dataTransfer!.files);
  if (organizer.isOpen && state.info) {
    const sel = organizer.selection;
    void insertFiles(sel.length ? sel[sel.length - 1] + 1 : state.info.pageCount, files);
  } else void openFiles(files);
});

// Opened as the system's PDF app (installed PWA with file handling).
interface LaunchParams {
  files: FileSystemFileHandleLike[];
}
const launchQueue = (window as unknown as { launchQueue?: { setConsumer(cb: (p: LaunchParams) => void): void } }).launchQueue;
launchQueue?.setConsumer(async (params) => {
  if (!params.files.length) return;
  const files = await Promise.all(params.files.map((h) => h.getFile()));
  void openFiles(files, params.files.length === 1 ? params.files[0] : null);
});

// ---- Toolbar ------------------------------------------------------------------

function updatePageControls(page: number, count: number): void {
  if (document.activeElement !== pageInput) pageInput.value = String(page + 1);
  const label = state.info?.labels?.[page];
  pageInput.title = label && label !== String(page + 1) ? `Sheet ${label} · type a page or sheet number` : "Type a page number";
  pageInput.style.width = `${Math.max(2, String(count).length) + 1}ch`;
  $("page-count").textContent = `/ ${count}`;
  $<HTMLButtonElement>("prev-page").disabled = page <= 0;
  $<HTMLButtonElement>("next-page").disabled = page >= count - 1;
  updatePageInfo();
}

const PAPER_NAMES: [number, number, string][] = [
  [8.5, 11, "Letter"], [8.5, 14, "Legal"], [11, 17, "Tabloid"], [18, 24, "ARCH C"], [22, 34, "ANSI D"], [24, 36, "ARCH D"], [30, 42, "ARCH E1"], [34, 44, "ANSI E"], [36, 48, "ARCH E"],
  [210 / 25.4, 297 / 25.4, "A4"], [297 / 25.4, 420 / 25.4, "A3"], [420 / 25.4, 594 / 25.4, "A2"], [594 / 25.4, 841 / 25.4, "A1"], [841 / 25.4, 1189 / 25.4, "A0"],
];

/** "36 × 24 in (ARCH D)", or millimetres for A sizes. */
function paperText(width: number, height: number): string {
  const w = width / 72;
  const h = height / 72;
  const lo = Math.min(w, h);
  const hi = Math.max(w, h);
  const named = PAPER_NAMES.find(([a, b]) => Math.abs(a - lo) < 0.06 && Math.abs(b - hi) < 0.06);
  if (named && named[2].startsWith("A") && !named[2].startsWith("ARCH")) return `${Math.round(w * 25.4)} × ${Math.round(h * 25.4)} mm (${named[2]})`;
  const fmt = (n: number) => String(Math.round(n * 10) / 10);
  return `${fmt(w)} × ${fmt(h)} in${named ? ` (${named[2]})` : ""}`;
}

/** The facts under the page: sheet, page number, paper size and scale (click the scale to change it). */
function updatePageInfo(): void {
  const info = state.info;
  if (!info) return;
  const page = Math.min(viewer.currentPage, info.pageCount - 1);
  const size = info.pages[page];
  const label = info.labels?.[page];
  const parts = [label && label !== String(page + 1) ? label : "", `Page ${page + 1} of ${info.pageCount}`, size ? paperText(size.width, size.height) : ""];
  $("page-info-text").textContent = parts.filter(Boolean).join(" · ");
  const scale = info.scales[page];
  const btn = $("page-info-scale");
  btn.textContent = scale ? `Scale ${scale.label}` : "No scale set";
  btn.classList.toggle("unset", !scale);
  btn.title = scale ? "Change this page's scale" : "Set this page's scale so measurements are in real units";
}
$("page-info-scale").addEventListener("click", () => $("scale-btn").click());

function updateZoomControls(zoom: number, mode: ZoomMode): void {
  $("zp-level").textContent = `${Math.round(zoom * 100)}%`;
  $("zp-fit").setAttribute("aria-pressed", String(mode === "fit-page"));
  if (mode === "custom") {
    const preset = Array.from(zoomSelect.options).find((o) => Math.abs(Number(o.value) - zoom) < 0.001);
    if (preset) {
      zoomSelect.value = preset.value;
    } else {
      zoomCustom.textContent = `${Math.round(zoom * 100)}%`;
      zoomSelect.value = "custom";
    }
  } else {
    zoomSelect.value = mode;
  }
}

const sets: SetsPanel = new SetsPanel($("sets"), {
  async openFile(file, handle, page) {
    if (window.matchMedia("(max-width: 720px)").matches) {
      $("sidebar").classList.remove("open-mobile");
      $("toggle-sidebar").setAttribute("aria-pressed", "false");
    }
    const show = () => void requestAnimationFrame(() => viewer.goTo(Math.min(page, (state.info?.pageCount ?? 1) - 1)));
    if (state.info && state.name === file.name) return show();
    const tab = openTabs.find((t) => t.name === file.name);
    if (tab) {
      await autosaveNow();
      await openStored(tab.id);
    } else await openFiles([file], handle);
    if (state.name === file.name) show();
  },
  openNames: () => [...new Set([...openTabs.map((t) => t.name), ...(state.info ? [state.name] : [])])],
  currentName: () => (state.info ? state.name : ""),
  busy: (label, fn) => busy(label, fn),
  toast: (m) => toast(m),
});

/** A sheet number that isn't in this file: look for it in the sets. */
function openSheetFromSets(text: string): void {
  const hit = sets.findSheet(text);
  if (hit) void sets.openSheet(hit.file, hit.sheet.page);
  else toast(`No sheet matches “${text}”.`);
}

pageInput.addEventListener("change", () => {
  const text = pageInput.value.trim();
  const n = /^\d+$/.test(text) ? parseInt(text, 10) : NaN;
  if (Number.isFinite(n)) viewer.goTo(n - 1);
  else if (text && state.info?.labels) {
    // A sheet number or name: A-201, a201, "floor plan"…
    const want = text.toLowerCase().replace(/[\s-]/g, "");
    const flat = state.info.labels.map((l) => l.toLowerCase().replace(/[\s-]/g, ""));
    const i = flat.findIndex((l) => l.startsWith(want)) >= 0 ? flat.findIndex((l) => l.startsWith(want)) : flat.findIndex((l) => l.includes(want));
    if (i >= 0) viewer.goTo(i);
    else openSheetFromSets(text);
  } else if (text) openSheetFromSets(text);
  pageInput.value = String(viewer.currentPage + 1);
});
pageInput.addEventListener("focus", () => pageInput.select());
pageInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    pageInput.dispatchEvent(new Event("change"));
    $("scroller").focus({ preventScroll: true });
  }
});
$("prev-page").addEventListener("click", () => viewer.previous());
$("next-page").addEventListener("click", () => viewer.next());
$("zoom-in").addEventListener("click", () => viewer.zoomIn());
$("zp-in").addEventListener("click", () => viewer.zoomIn());
$("zp-out").addEventListener("click", () => viewer.zoomOut());
$("zp-level").addEventListener("click", () => viewer.setZoom(1));
$("zp-fit").addEventListener("click", () => {
  viewer.setMode("fit-page");
  rememberZoomMode("fit-page");
});
$("zoom-out").addEventListener("click", () => viewer.zoomOut());
zoomSelect.addEventListener("change", () => {
  const v = zoomSelect.value;
  if (v === "fit-width" || v === "fit-page") {
    viewer.setMode(v);
    rememberZoomMode(v); // documents open this way from now on
  } else if (v !== "custom") viewer.setZoom(Number(v));
});

// Phones and tablets start with the sidebar closed, so the page gets the room.
const touchFirst = matchMedia("(pointer: coarse) and (max-width: 1100px), (max-height: 500px) and (max-width: 1000px)").matches;
if (touchFirst) {
  document.body.classList.add("sidebar-collapsed");
  $("toggle-sidebar").setAttribute("aria-pressed", "false");
}
$("toggle-sidebar").addEventListener("click", () => {
  if (window.matchMedia("(max-width: 720px)").matches) {
    // On phones the sidebar slides over the page.
    document.body.classList.remove("sidebar-collapsed");
    const open = $("sidebar").classList.toggle("open-mobile");
    $("toggle-sidebar").setAttribute("aria-pressed", String(open));
    return;
  }
  const collapsed = document.body.classList.toggle("sidebar-collapsed");
  $("toggle-sidebar").setAttribute("aria-pressed", String(!collapsed));
});
// Close the phone sidebar after choosing a page or bookmark.
$("sidebar").addEventListener("click", (e) => {
  if ((e.target as HTMLElement).closest(".thumb, .outline-item, .set-sheet") && window.matchMedia("(max-width: 720px)").matches) {
    $("sidebar").classList.remove("open-mobile");
    $("toggle-sidebar").setAttribute("aria-pressed", "false");
  }
});

const tabs = [
  { tab: $("tab-pages"), panel: $("thumbs") },
  { tab: $("tab-outline"), panel: $("outline") },
  { tab: $("tab-comments"), panel: $("comments") },
  { tab: $("tab-takeoff"), panel: $("takeoff") },
  { tab: $("tab-sets"), panel: $("sets") },
];
for (const { tab, panel } of tabs) {
  tab.addEventListener("click", () => {
    for (const t of tabs) {
      t.tab.setAttribute("aria-selected", String(t.tab === tab));
      t.panel.hidden = t.panel !== panel;
    }
    if (panel.id === "comments") comments.refresh();
    if (panel.id === "takeoff") takeoff.refresh();
    if (panel.id === "sets") sets.render();
  });
}

// The sidebar keeps one width for every tab (so the page doesn't jump); drag its edge to change it.
{
  const KEY = "scottpdf.sidebarWidth";
  const setWidth = (w: number | null) => {
    if (w === null) document.documentElement.style.removeProperty("--sidebar-w");
    else document.documentElement.style.setProperty("--sidebar-w", `${Math.round(Math.min(Math.max(w, 180), Math.min(640, innerWidth * 0.6)))}px`);
  };
  const saved = Number(localStorage.getItem(KEY));
  if (saved) setWidth(saved);
  const grip = document.createElement("div");
  grip.className = "sidebar-resizer";
  grip.setAttribute("role", "separator");
  grip.setAttribute("aria-orientation", "vertical");
  grip.setAttribute("aria-label", "Resize the side panel");
  grip.title = "Drag to resize · double-click to reset";
  $("sidebar").append(grip);
  grip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const left = $("sidebar").getBoundingClientRect().left;
    document.body.classList.add("resizing-sidebar");
    const move = (ev: PointerEvent) => setWidth(ev.clientX - left);
    const up = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      grip.removeEventListener("pointercancel", up);
      document.body.classList.remove("resizing-sidebar");
      localStorage.setItem(KEY, String(parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sidebar-w"))));
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
    grip.addEventListener("pointercancel", up);
  });
  grip.addEventListener("dblclick", () => {
    setWidth(null);
    localStorage.removeItem(KEY);
  });
}

// ---- Keyboard shortcuts -------------------------------------------------------

window.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement;
  if (document.querySelector("dialog[open], .context-menu")) return;
  if (mod && key === "o" && !e.shiftKey) {
    e.preventDefault();
    void chooseFiles();
    return;
  }
  if (!state.info) return;
  if (mod && key === "s") {
    e.preventDefault();
    void (e.shiftKey ? saveAs() : save());
  } else if (mod && key === "z" && !typing) {
    e.preventDefault();
    void (e.shiftKey ? redo() : undo());
  } else if (mod && key === "y" && !typing) {
    e.preventDefault();
    void redo();
  } else if (e.altKey && !mod && e.code === "KeyL") {
    e.preventDefault();
    markupsList.toggle();
  } else if (e.altKey && !mod && e.code === "KeyF") {
    e.preventDefault();
    formatPanel.toggle();
  } else if (mod && e.shiftKey && key === "o") {
    e.preventDefault();
    setOrganize(!organizer.isOpen);
  } else if (organizer.isOpen) {
    return; // the organizer handles its own keys
  } else if (mod && key === "f") {
    e.preventDefault();
    search.open();
  } else if (e.key === "F3") {
    e.preventDefault();
    if (!search.isOpen) search.open();
    else if (e.shiftKey) search.previous();
    else search.next();
  } else if (mod && e.shiftKey && (e.code === "Equal" || e.code === "Minus" || e.code === "NumpadAdd" || e.code === "NumpadSubtract") && state.info) {
    e.preventDefault();
    viewer.rotateView(e.code === "Equal" || e.code === "NumpadAdd" ? 90 : -90);
  } else if (mod && (e.key === "=" || e.key === "+")) {
    e.preventDefault();
    viewer.zoomIn();
  } else if (mod && e.key === "-") {
    e.preventDefault();
    viewer.zoomOut();
  } else if (mod && e.key === "0") {
    e.preventDefault();
    viewer.setMode("fit-page");
  } else if (mod && e.key === "1") {
    e.preventDefault();
    viewer.setZoom(1);
  } else if (mod && e.key === "2") {
    e.preventDefault();
    viewer.setMode("fit-width");
  } else if (!typing && !mod) {
    if (e.key === "Home") {
      e.preventDefault();
      viewer.goTo(0);
    } else if (e.key === "End") {
      e.preventDefault();
      viewer.goTo(viewer.pageCount - 1);
    } else if (e.key === "ArrowRight" || e.key === "n" || e.key === "j") {
      e.preventDefault();
      viewer.next();
    } else if (e.key === "ArrowLeft" || e.key === "p" || e.key === "k") {
      e.preventDefault();
      viewer.previous();
    }
  }
});

// ---- Feedback -----------------------------------------------------------------

function progress(label: string): Progress {
  const ctrl = new AbortController();
  const wrap = $("progress");
  const stop = $<HTMLButtonElement>("progress-stop");
  $("progress-text").textContent = label;
  $("progress-detail").textContent = "";
  ($("progress-fill") as HTMLElement).style.width = "0";
  stop.disabled = false;
  wrap.hidden = false;
  const onStop = () => {
    stop.disabled = true;
    $("progress-detail").textContent = "Stopping…";
    ctrl.abort();
  };
  const onKey = (e: KeyboardEvent) => e.key === "Escape" && onStop();
  stop.addEventListener("click", onStop);
  document.addEventListener("keydown", onKey);
  stop.focus();
  return {
    signal: ctrl.signal,
    update(done, total, detail) {
      ($("progress-fill") as HTMLElement).style.width = `${total ? (100 * done) / total : 0}%`;
      if (detail !== undefined && !ctrl.signal.aborted) $("progress-detail").textContent = detail;
    },
    close() {
      stop.removeEventListener("click", onStop);
      document.removeEventListener("keydown", onKey);
      wrap.hidden = true;
    },
  };
}

function setLoading(text: string | null): void {
  $("loading").hidden = text === null;
  if (text) $("loading-text").textContent = text;
}

let toastTimer = 0;
function toast(message: string, action?: { label: string; run: () => void }): void {
  const el = $("toast");
  el.textContent = message;
  if (action) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "toast-action";
    b.textContent = action.label;
    b.addEventListener("click", () => {
      el.hidden = true;
      action.run();
    });
    el.append(" ", b);
  }
  // Sit above whatever is docked at the bottom (the Markups list, the organizer's tips line,
  // the tool rail on phones, where it runs along the bottom.
  let bottom = 24;
  for (const id of ["markups-dock", "organizer", "tool-rail"]) {
    const dock = document.getElementById(id);
    const edge = id === "organizer" ? dock?.querySelector(".org-tip") : dock;
    if (!dock || dock.hidden || !edge) continue;
    if (id === "tool-rail" && dock.offsetWidth < dock.offsetHeight) continue;
    const top = edge.getBoundingClientRect().top;
    if (top > 0 && top < innerHeight) bottom = Math.max(bottom, innerHeight - top + 12);
  }
  el.style.bottom = `${bottom}px`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), action ? 10000 : 5000);
}

engine.whenReady().catch((err) => {
  console.error(err);
  toast("The PDF engine couldn't start in this browser.");
});

// ---- Offline support ----------------------------------------------------------

const appHost: AppHost = {
  toast,
  async keepWork() {
    if (!state.info) return true;
    if (session.enabled()) {
      await autosaveNow();
      return true;
    }
    return !state.info.history.dirty;
  },
  openDocuments: () => ({ ids: [...new Set([...openTabs.map((t) => t.id), ...(state.id ? [state.id] : [])])], current: state.id || null }),
  async reopen(ids, current) {
    const stored = await session.list();
    openTabs = ids.map((id) => ({ id, name: stored.find((d) => d.id === id)?.name ?? "Document" })).filter((t) => stored.some((d) => d.id === t.id));
    const target = current && openTabs.some((t) => t.id === current) ? current : openTabs[openTabs.length - 1]?.id;
    if (target) await openStored(target);
    renderTabs();
  },
  confirm: confirmDialog,
  allowReload: () => (reloadingForUpdate = true),
  hasOpenDocument: () => !!state.info,
  canKeepWorkQuietly: () => !state.info || session.enabled() || !state.info.history.dirty,
};

watchForUpdates(appHost, () => {
  $("update-btn").hidden = false;
  // Applied automatically when it can't disturb anything; the button is for anyone who wants it now.
});
$("update-btn").addEventListener("click", () => void updateNow(appHost));
onInstallAvailability((available) => ($("install-btn").hidden = !available));
$("install-btn").addEventListener("click", () => void install(appHost));
void afterStart(appHost);

$("labels-btn").addEventListener("click", () => void editLabelDefaults());
$("scale-btn").addEventListener("click", async () => {
  if (!state.info) return;
  const page = viewer.currentPage;
  const res = await chooseScale(state.info.scales[page], null);
  if (res) await setScale(page, res);
});


// ---- Recent files, autosave and tabs ---------------------------------------------

let autosaveTimer = 0;
function scheduleAutosave(delay = 1500): void {
  if (!session.enabled() || !state.info || !state.id) return;
  clearTimeout(autosaveTimer);
  autosaveTimer = window.setTimeout(() => void autosaveNow(), delay);
}

/** What autosave last stored for the open document: its base file and edit log. */
let autosaveCache: { id: string; baseVersion: number; base: ArrayBuffer; log: HistoryEntry[] } | null = null;

let storageKept = false;

async function autosaveNow(): Promise<void> {
  clearTimeout(autosaveTimer);
  if (!session.enabled() || !state.info || !state.id) return;
  if (!storageKept) {
    storageKept = true;
    void keepStorage();
  }
  const id = state.id;
  const name = state.name;
  const handle = state.handle;
  try {
    // After the pages on screen are drawn: saving can wait a moment, the markup just drawn can't.
    await engine.idle();
    // Store the original file once and the edits as a log: cheap, and undo/redo survive a reload.
    let h = await engine.call("history-log", { since: autosaveCache?.id === id ? autosaveCache.log.length : 0 });
    if (!autosaveCache || autosaveCache.id !== id || autosaveCache.baseVersion !== h.baseVersion) {
      const b = await engine.call("base-bytes", {});
      if (!b) return;
      autosaveCache = { id, baseVersion: b.version, base: b.bytes, log: [] };
      if (h.from !== 0) h = await engine.call("history-log", { since: 0 });
    }
    autosaveCache.log = autosaveCache.log.slice(0, h.from).concat(h.entries);
    const info = state.info;
    const first = info.pages[0];
    const scale = 160 / Math.max(first.width, first.height);
    const r = await engine.call("render", { page: 0, scale });
    const c = document.createElement("canvas");
    c.width = r.width;
    c.height = r.height;
    c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(r.pixels), r.width, r.height), 0, 0);
    await session.put({
      id,
      name,
      updated: Date.now(),
      pages: info.pageCount,
      size: autosaveCache.base.byteLength,
      thumb: c.toDataURL("image/jpeg", 0.7),
      data: autosaveCache.base,
      log: autosaveCache.log,
      pos: h.pos,
      savedLog: h.savedLog,
      format: session.FORMAT,
      dirty: info.history.dirty,
      handle: handle ?? undefined,
    });
  } catch (err) {
    console.warn("Autosave failed", err);
  }
}

async function openStored(id: string): Promise<void> {
  $("demo-banner").hidden = true;
  const doc = await session.get(id);
  if (!doc) {
    toast("That file is no longer in recent files.");
    void renderRecent();
    return;
  }
  setLoading(`Opening ${doc.name}…`);
  try {
    search.reset();
    annotator.reset();
    formLayer.reset();
    comments.clear();
    markupsList.clear();
    pageTree.clear();
    formatPanel.refresh();
    takeoff.clear();
    overlay.close();
    split.reset();
    viewer.clear();
    if (organizer.isOpen) setOrganize(false);
    if ((doc.format ?? 1) > session.FORMAT) toast("This work was saved by a newer ScottPDF. Press Update (or reload) to get the newest version.");
    const data = doc.data.slice(0);
    let result = await engine.call(
      "open",
      doc.log ? { data, kind: "pdf", replay: { log: doc.log, pos: doc.pos ?? doc.log.length, savedLog: doc.savedLog ?? null } } : { data, kind: "pdf", dirty: doc.dirty },
      [data],
    );
    while (result.status !== "ok") {
      setLoading(null);
      const password = await askPassword(result);
      if (password === null) {
        await engine.call("close", {});
        showWelcome();
        return;
      }
      result = await engine.call("unlock", { password });
    }
    state.id = doc.id;
    state.name = doc.name;
    state.size = doc.dirty ? 0 : doc.size;
    state.handle = (doc.handle as FileSystemFileHandleLike) ?? null;
    showDocument(result.info);
    addTab();
    if (doc.dirty) toast("Restored with your unsaved changes.");
    else void announceSignatures(engine, toast).catch(console.error);
  } catch (err) {
    console.error(err);
    toast(`Couldn't reopen “${doc.name}”.`);
    showWelcome();
  } finally {
    setLoading(null);
  }
}

type RecentDoc = Awaited<ReturnType<typeof session.list>>[number];

/** The recent files shown, for their menus. */
const recentItems = new Map<string, RecentDoc>();

async function renderRecent(): Promise<void> {
  $<HTMLInputElement>("remember").checked = session.enabled();
  const items = await session.list();
  recentItems.clear();
  for (const d of items) recentItems.set(d.id, d);
  $("recent").hidden = !items.length;
  $("recent-list").replaceChildren(
    ...items.map((d) => {
      const b = document.createElement("div");
      b.className = "recent-item";
      b.dataset.id = d.id;
      b.tabIndex = 0;
      b.setAttribute("role", "button");
      b.setAttribute("aria-label", `Open ${d.name}`);
      b.innerHTML =
        `<div class="recent-thumb"><img alt="" loading="lazy"></div><strong></strong><span class="recent-meta"></span>` +
        `<button class="recent-more" type="button" aria-haspopup="menu" aria-expanded="false" title="More" aria-label="More actions for this file">` +
        `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg></button>`;
      b.querySelector("img")!.src = d.thumb;
      b.querySelector("strong")!.textContent = d.name;
      b.querySelector("strong")!.title = d.name;
      const meta = b.querySelector(".recent-meta")!;
      const when = document.createElement("span");
      when.className = "recent-when";
      when.textContent = `${d.pages} page${d.pages === 1 ? "" : "s"} · ${session.ago(d.updated)}`;
      meta.append(when);
      if (d.dirty) {
        const span = document.createElement("span");
        span.className = "recent-dirty";
        span.textContent = "Unsaved";
        span.title = "Has changes not saved to the file yet. They're kept here.";
        meta.append(span);
      }
      const more = b.querySelector<HTMLButtonElement>(".recent-more")!;
      more.addEventListener("click", (e) => {
        e.stopPropagation();
        const r = more.getBoundingClientRect();
        more.setAttribute("aria-expanded", "true");
        showMenu(r.left, r.bottom + 4, recentMenu(d), "File actions");
        const reset = () => more.setAttribute("aria-expanded", "false");
        setTimeout(() => document.addEventListener("pointerdown", reset, { once: true }), 0);
      });
      const go = () => void openStored(d.id);
      b.addEventListener("click", go);
      b.addEventListener("keydown", (e) => {
        if (e.target !== b) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          go();
        } else if (e.key === "Delete") void forgetRecent(d);
      });
      return b;
    }),
  );
}

async function forgetRecent(d: RecentDoc): Promise<void> {
  if (d.dirty && !(await confirmDialog(`Remove ${d.name}?`, "It has changes that aren't saved to a file. Removing it from recent files deletes them.", "Remove"))) return;
  await session.remove(d.id);
  openTabs = openTabs.filter((t) => t.id !== d.id);
  renderTabs();
  void renderRecent();
}

/** Right-click (or ⋯) on a recent file. */
function recentMenu(d: RecentDoc): MenuEntry[] {
  return [
    { label: "Open", run: () => openStored(d.id) },
    {
      label: "Rename…",
      run: async () => {
        const v = await openForm({
          title: "Rename",
          description: "The name used here and when you save. The file on your computer isn't renamed.",
          fields: [{ kind: "text", key: "name", label: "Name", value: d.name, required: true }],
          submitLabel: "Rename",
        });
        const name = String(v?.name ?? "").trim();
        if (!name) return;
        const full = await session.get(d.id);
        if (!full) return;
        await session.put({ ...full, name: /\.pdf$/i.test(name) ? name : `${name}.pdf` });
        const tab = openTabs.find((t) => t.id === d.id);
        if (tab) tab.name = name;
        renderTabs();
        void renderRecent();
      },
    },
    {
      label: "Discard unsaved changes…",
      disabled: !d.dirty,
      run: async () => {
        const full = await session.get(d.id);
        if (!full) return;
        const saved = full.savedLog;
        if (!full.log || typeof saved !== "number") {
          toast("These changes can't be separated from the file. Open it and use Undo instead.");
          return;
        }
        if (!(await confirmDialog(`Discard changes to ${d.name}?`, "This goes back to the last time it was saved (or to the original file). Edits after that are deleted.", "Discard"))) return;
        await session.put({ ...full, log: full.log.slice(0, saved), pos: saved, dirty: false });
        toast(`Discarded unsaved changes to ${d.name}.`);
        void renderRecent();
      },
    },
    "-",
    { label: "Remove from recent", danger: true, hint: "Del", run: () => forgetRecent(d) },
  ];
}

$("recent-clear").addEventListener("click", async () => {
  const items = await session.list();
  const unsaved = items.filter((d) => d.dirty).length;
  if (
    !(await confirmDialog(
      "Clear recent files?",
      unsaved ? `${unsaved} of them ${unsaved === 1 ? "has" : "have"} changes that aren't saved to a file. Clearing deletes those changes.` : "They're removed from this list. Your files themselves aren't touched.",
      "Clear all",
    ))
  )
    return;
  await session.clearAll();
  openTabs = openTabs.filter((t) => t.id === state.id);
  renderTabs();
  void renderRecent();
});
$("remember").addEventListener("change", (e) => {
  const on = (e.target as HTMLInputElement).checked;
  session.setEnabled(on);
  if (!on) {
    openTabs = openTabs.filter((t) => t.id === state.id);
    renderTabs();
  }
  void renderRecent();
});
void renderRecent();

/** Tabs: documents opened in this window. Switching keeps each one's work via autosave. */
let openTabs: { id: string; name: string }[] = [];

function addTab(): void {
  if (!state.id) return;
  const existing = openTabs.find((t) => t.id === state.id);
  if (existing) existing.name = state.name;
  else openTabs.push({ id: state.id, name: state.name });
  renderTabs();
}

function renderTabs(): void {
  const bar = $("tabbar");
  const show = session.enabled() && openTabs.length > 1;
  bar.hidden = !show;
  if (!show) return;
  const cur = openTabs.find((t) => t.id === state.id);
  if (cur) cur.name = state.name;
  bar.replaceChildren(
    ...openTabs.map((t) => {
      const el = document.createElement("div");
      el.className = "doc-tab" + (t.id === state.id ? " active" : "");
      el.setAttribute("role", "tab");
      el.setAttribute("aria-selected", String(t.id === state.id));
      el.tabIndex = 0;
      el.addEventListener("keydown", (e) => {
        if ((e.key === "Enter" || e.key === " ") && e.target === el) {
          e.preventDefault();
          el.click();
        }
      });
      el.title = t.id === state.id ? t.name : `${t.name} — switch to it (your work and undo history are kept)`;
      el.innerHTML = `<span></span><button aria-label="Close tab" title="Close">×</button>`;
      el.querySelector("span")!.textContent = (t.id === state.id && state.info?.history.dirty ? "• " : "") + t.name;
      el.addEventListener("click", async () => {
        if (t.id === state.id) return;
        await autosaveNow();
        await openStored(t.id);
      });
      el.dataset.id = t.id;
      el.querySelector("button")!.addEventListener("click", (e) => {
        e.stopPropagation();
        void closeTabs([t.id]);
      });
      el.querySelector("button")!.addEventListener("pointerdown", (e) => e.stopPropagation());
      dragTab(el, bar);
      return el;
    }),
  );
}

/** Close tabs; if the one showing goes, show its neighbour (or the start screen). */
async function closeTabs(ids: string[]): Promise<void> {
  const closing = new Set(ids);
  const curIndex = openTabs.findIndex((t) => t.id === state.id);
  if (closing.has(state.id)) {
    await autosaveNow();
    const rest = openTabs.filter((t) => !closing.has(t.id));
    // The nearest tab that stays, preferring the right.
    const after = openTabs.slice(curIndex + 1).find((t) => !closing.has(t.id));
    const before = openTabs.slice(0, curIndex).reverse().find((t) => !closing.has(t.id));
    openTabs = rest;
    const next = after ?? before;
    if (next) await openStored(next.id);
    else {
      await engine.call("close", {});
      viewer.clear();
      showWelcome();
    }
  } else openTabs = openTabs.filter((t) => !closing.has(t.id));
  renderTabs();
}

function tabMenu(id: string): MenuEntry[] | null {
  const i = openTabs.findIndex((t) => t.id === id);
  if (i < 0) return null;
  const move = (to: number) => {
    const [t] = openTabs.splice(i, 1);
    openTabs.splice(to, 0, t);
    renderTabs();
  };
  return [
    ...(id !== state.id
      ? [{ label: "Switch to this document", run: async () => { await autosaveNow(); await openStored(id); } }]
      : [{ label: "Save", hint: "Ctrl+S", disabled: !state.info?.history.dirty, run: () => save() }]),
    "-",
    { label: "Move left", disabled: i === 0, run: () => move(i - 1) },
    { label: "Move right", disabled: i === openTabs.length - 1, run: () => move(i + 1) },
    "-",
    { label: "Close", run: () => closeTabs([id]) },
    { label: "Close other tabs", disabled: openTabs.length < 2, run: () => closeTabs(openTabs.filter((t) => t.id !== id).map((t) => t.id)) },
    { label: "Close tabs to the right", disabled: i === openTabs.length - 1, run: () => closeTabs(openTabs.slice(i + 1).map((t) => t.id)) },
  ];
}

/** Drag a tab sideways to reorder (mouse, pen or finger). */
function dragTab(el: HTMLElement, bar: HTMLElement): void {
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const startX = e.clientX;
    let dragging = false;
    const tabsEls = () => [...bar.querySelectorAll<HTMLElement>(".doc-tab")];
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (!dragging && Math.abs(dx) < 6) return;
      if (!dragging) {
        dragging = true;
        el.setPointerCapture(ev.pointerId);
        el.classList.add("dragging");
      }
      el.style.transform = `translateX(${dx}px)`;
    };
    const up = (ev: PointerEvent) => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      if (!dragging) return;
      // Suppress the click that follows a drag.
      el.addEventListener("click", (c) => c.stopImmediatePropagation(), { capture: true, once: true });
      el.classList.remove("dragging");
      el.style.transform = "";
      const from = openTabs.findIndex((t) => t.id === el.dataset.id);
      // Where the dragged tab's centre now falls among the others.
      const r = el.getBoundingClientRect();
      const centre = r.left + r.width / 2 + (ev.clientX - startX);
      let to = 0;
      for (const other of tabsEls()) {
        if (other === el) continue;
        const o = other.getBoundingClientRect();
        if (centre > o.left + o.width / 2) to++;
      }
      if (from >= 0 && to !== from) {
        const [t] = openTabs.splice(from, 1);
        openTabs.splice(to, 0, t);
      }
      renderTabs();
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  });
}

window.addEventListener("pagehide", () => void autosaveNow());
document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && void autosaveNow());

// ---- Print ----------------------------------------------------------------------------

async function printDoc(): Promise<void> {
  if (!state.info) return;
  const info = state.info;
  const route = printRoute();
  const current = viewer.currentPage;
  const selected = organizer.isOpen ? organizer.selection : [];
  const next =
    route === "pdf"
      ? "Next, your computer's print window opens: choose the printer, copies, paper and two-sided there. For drawings at true scale, set Scale to “Actual size”."
      : route === "share"
        ? "Next, the share sheet opens: tap Print to choose your printer and copies."
        : "Next, your device's print window opens: choose the printer, copies and paper there. Each page prints at its own size and orientation.";
  const v = await openForm({
    title: "Print",
    fields: [
      {
        kind: "select",
        key: "which",
        label: "Pages",
        value: selected.length > 1 ? "selected" : "all",
        options: [
          ["all", `All pages (${info.pageCount})`],
          ["current", `Current page (${current + 1})`],
          ...(selected.length ? ([["selected", `Selected in Organize (${formatRanges(selected)})`]] as [string, string][]) : []),
          ["custom", "Custom range"],
        ],
      },
      { kind: "text", key: "range", label: "Custom range", placeholder: "e.g. 1-3, 5, 8-" },
      { kind: "checkbox", key: "markup", label: "Print comments and markup", value: true, hint: "Form entries always print." },
      { kind: "note", text: next },
    ],
    submitLabel: route === "share" ? "Continue" : "Print…",
    validate: (v) => {
      try {
        printPagesFrom(v);
        return null;
      } catch (e) {
        return (e as Error).message;
      }
    },
  });
  if (!v) return;
  function printPagesFrom(v: FormValues): number[] {
    const range = String(v.range ?? "").trim();
    if (range || v.which === "custom") {
      if (!range) throw new Error("Type the pages to print, like 1-3, 5.");
      return parseRanges(range, info.pageCount);
    }
    if (v.which === "current") return [current];
    if (v.which === "selected") return selected;
    return Array.from({ length: info.pageCount }, (_, i) => i);
  }
  const pages = printPagesFrom(v);
  try {
    const open = await busy("Preparing pages to print…", () =>
      preparePrint(engine, { pages, markup: !!v.markup, name: state.name }, route),
    );
    if (route === "share") {
      // Sharing needs a fresh tap.
      const go = await openForm({
        title: "Ready to print",
        fields: [{ kind: "note", text: `${pages.length} page${pages.length === 1 ? "" : "s"} ready. In the share sheet, tap Print.` }],
        submitLabel: "Print…",
      });
      if (!go) return;
    }
    await open();
  } catch (err) {
    console.error(err);
    toast("Printing didn't work. Try fewer pages, or save and print from another app.");
  }
}
$("print-btn").addEventListener("click", () => void printDoc());

// ---- View modes ------------------------------------------------------------------------

$("rotate-view-btn").addEventListener("click", () => viewer.rotateView(90));

const snapBtn = $("snap-btn");
snapBtn.setAttribute("aria-pressed", String(annotator.snapper.enabled));
// Which snaps are on: ▾ beside the button, or right-click / long-press it.
function snapMenu(): MenuEntry[] {
  const s = annotator.snapper.settings;
  const item = (key: keyof SnapSettings, label: string, hint?: string): MenuEntry => ({
    label: `${s[key] ? "✓" : "\u2003"} ${label}`,
    hint,
    run: () => {
      annotator.snapper.setSetting(key, !s[key]);
      if (key === "scans" || key === "showScans") annotator.updateScanLines();
    },
  });
  return [
    item("ends", "Endpoints and corners"),
    item("mids", "Midpoints"),
    item("intersections", "Intersections"),
    item("centers", "Centres of circles"),
    item("perpendicular", "Perpendicular"),
    item("lines", "Anywhere on a line"),
    "-",
    item("ortho", "Ortho: horizontal and vertical only", "Shift: 15°"),
    "-",
    item("scans", "Lines in scanned drawings"),
    item("showScans", "Show lines found in scans"),
  ];
}
{
  const wrap = document.createElement("div");
  wrap.className = "tool-family";
  snapBtn.replaceWith(wrap);
  snapBtn.classList.add("family-main");
  const more = document.createElement("button");
  more.type = "button";
  more.className = "family-more";
  more.title = "What to snap to";
  more.setAttribute("aria-label", "Snap settings");
  more.setAttribute("aria-haspopup", "menu");
  more.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>';
  more.addEventListener("click", (e) => {
    e.stopPropagation();
    const r = wrap.getBoundingClientRect();
    // Below the button on the Markup bar; above it on a phone's bottom tool rail.
    showMenu(r.left, wrap.closest("#tool-rail") ? r.top - 4 : r.bottom + 4, snapMenu(), "Snap settings");
  });
  const label = document.createElement("span");
  label.className = "rail-label";
  label.textContent = "Snap";
  snapBtn.append(label);
  wrap.append(snapBtn, more);
  // Phones: Snap is the last button on the bottom tool rail, after My tools, so the Markup
  // bar above the pages only needs a row when the tool in hand has settings.
  const phone = matchMedia("(max-width: 720px)");
  const placeSnap = () => {
    if (phone.matches) $("tool-rail").append(wrap);
    else $("tool-chip").after(wrap);
  };
  placeSnap();
  phone.addEventListener("change", placeSnap);
}
snapBtn.addEventListener("click", () => {
  const on = !annotator.snapper.enabled;
  annotator.snapper.setEnabled(on);
  annotator.updateScanLines();
  snapBtn.setAttribute("aria-pressed", String(on));
  toast(on ? "Snapping on: lines and measurements stick to corners, ends and lines in the drawing." : "Snapping off.");
});

$("spread-btn").addEventListener("click", () => {
  const on = !viewer.spread;
  viewer.setSpread(on);
  $("spread-btn").setAttribute("aria-pressed", String(on));
});

let endPresenting: (() => void) | null = null;

async function present(): Promise<void> {
  if (!state.info || endPresenting) return;
  const page = viewer.currentPage;
  const prevMode = viewer.mode;
  const prevZoom = viewer.zoom;
  const hadSidebarCollapsed = document.body.classList.contains("sidebar-collapsed");
  document.body.classList.add("presenting", "sidebar-collapsed");
  try {
    await document.documentElement.requestFullscreen?.();
  } catch {
    /* full screen not allowed (iPhone): present in the window, with the Exit button */
  }
  setTimeout(() => {
    viewer.setMode("fit-page");
    viewer.goTo(page);
  }, 150);
  // The Exit button fades when the pointer rests, and comes back when it moves.
  let idleTimer = 0;
  const wake = () => {
    document.body.classList.remove("present-idle");
    clearTimeout(idleTimer);
    idleTimer = window.setTimeout(() => document.body.classList.add("present-idle"), 2500);
  };
  wake();
  // Tap or click the right part of the page for the next page, the left part for the previous one.
  const tap = (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest("button, a, input, select, textarea, .form-layer > *")) return;
    if (e.clientX > innerWidth / 3) viewer.goTo(Math.min(viewer.currentPage + 1, state.info!.pageCount - 1));
    else viewer.goTo(Math.max(viewer.currentPage - 1, 0));
  };
  const cleanup = () => {
    endPresenting = null;
    clearTimeout(idleTimer);
    document.body.classList.remove("presenting", "present-idle");
    if (!hadSidebarCollapsed) document.body.classList.remove("sidebar-collapsed");
    document.removeEventListener("fullscreenchange", onFullscreen);
    document.removeEventListener("pointermove", wake);
    document.removeEventListener("pointerdown", wake);
    $("scroller").removeEventListener("click", tap);
    if (prevMode === "custom") viewer.setZoom(prevZoom);
    else viewer.setMode(prevMode);
  };
  const onFullscreen = () => {
    if (!document.fullscreenElement) cleanup();
  };
  document.addEventListener("fullscreenchange", onFullscreen);
  document.addEventListener("pointermove", wake);
  document.addEventListener("pointerdown", wake);
  $("scroller").addEventListener("click", tap);
  endPresenting = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else cleanup();
  };
}
$("present-exit").addEventListener("click", () => endPresenting?.());
$("present-btn").addEventListener("click", () => void present());

// ---- Bookmarks editor ------------------------------------------------------------------

function toInput(entries: OutlineEntry[]): OutlineInput[] {
  return entries.filter((e) => e.page !== null).map((e) => ({ title: e.title, page: e.page!, children: toInput(e.children) }));
}

function renderOutlineEditor(entries: OutlineEntry[], container: HTMLElement): void {
  const tree = toInput(entries);
  const commit = () => void edit({ op: "outline-set", items: tree });
  const tools = document.createElement("div");
  tools.className = "outline-tools";
  const add = document.createElement("button");
  add.className = "btn small";
  add.textContent = "+ Bookmark this page";
  add.addEventListener("click", async () => {
    const v = await openForm({ title: "Add bookmark", fields: [{ kind: "text", key: "t", label: "Name", value: `Page ${viewer.currentPage + 1}`, required: true }], submitLabel: "Add" });
    if (!v) return;
    tree.push({ title: String(v.t), page: viewer.currentPage, children: [] });
    tree.sort((a, b) => a.page - b.page);
    commit();
  });
  tools.append(add);
  const list = (items: OutlineInput[], parent: OutlineInput[] | null): HTMLUListElement => {
    const ul = document.createElement("ul");
    items.forEach((item, i) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "outline-item";
      btn.innerHTML = `<span></span><span class="outline-page">${item.page + 1}</span>`;
      btn.querySelector("span")!.textContent = item.title;
      btn.addEventListener("click", () => viewer.goTo(item.page));
      const acts = document.createElement("div");
      acts.className = "outline-actions";
      const act = (label: string, title: string, fn: () => void | Promise<void>) => {
        const b = document.createElement("button");
        b.textContent = label;
        b.title = title;
        b.setAttribute("aria-label", title);
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          void fn();
        });
        acts.append(b);
      };
      act("✎", "Rename", async () => {
        const v = await openForm({ title: "Rename bookmark", fields: [{ kind: "text", key: "t", label: "Name", value: item.title, required: true }], submitLabel: "Rename" });
        if (v) {
          item.title = String(v.t);
          commit();
        }
      });
      if (i > 0) act("↑", "Move up", () => {
        [items[i - 1], items[i]] = [items[i], items[i - 1]];
        commit();
      });
      if (i > 0) act("→", "Make it a sub-bookmark of the one above", () => {
        items.splice(i, 1);
        items[i - 1].children.push(item);
        commit();
      });
      if (parent) act("←", "Move out one level", () => {
        items.splice(i, 1);
        const pi = parent.findIndex((p) => p.children === items);
        parent.splice(pi + 1, 0, item);
        commit();
      });
      act("✕", "Delete", () => {
        items.splice(i, 1, ...item.children);
        commit();
      });
      li.append(btn, acts);
      if (item.children.length) li.append(list(item.children, items));
      ul.append(li);
    });
    return ul;
  };
  container.replaceChildren(tools);
  if (!tree.length) {
    const p = document.createElement("p");
    p.className = "sidebar-empty";
    p.textContent = "No bookmarks yet. Add one for the page you're on.";
    container.append(p);
  } else container.append(list(tree, null));
}

// ---- Help --------------------------------------------------------------------------------

const SHORTCUTS: [string, string][] = [
  ["Ctrl+O", "Open"],
  ["Ctrl+S / Ctrl+Shift+S", "Save / Save as"],
  ["Ctrl+P", "Print"],
  ["Ctrl+Z / Ctrl+Shift+Z", "Undo / Redo"],
  ["Ctrl+F, F3", "Find, next match"],
  ["Ctrl+= / Ctrl+- / Ctrl+0 / Ctrl+1 / Ctrl+2", "Zoom in / out / fit page / actual size / fit width"],
  ["Ctrl+Shift+= / Ctrl+Shift+-", "Rotate the view clockwise / counterclockwise (the file isn't changed)"],
  ["Shift (while drawing)", "Lock lines to 15° angles"],
  ["Alt (while drawing)", "Draw without snapping"],
  ["Shift-click / drag a box", "Select several markups"],
  ["Arrow keys", "Nudge selected markups (Shift: 10 pt)"],
  ["Ctrl+C / Ctrl+X / Ctrl+V", "Copy, cut and paste markups (pastes at the pointer, on any page or document)"],
  ["Ctrl+Shift+V", "Paste markups in the same place"],
  ["Ctrl+D", "Duplicate selected markups"],
  ["Double-click a markup", "Edit its text"],
  ["←/→, J/K, Home/End", "Previous / next page, first / last"],
  ["Alt+L", "Markups list (a sortable table of every markup)"],
  ["Alt+F", "Format panel (colour, label and price of the selected markup)"],
  ["Ctrl+Shift+O", "Organize pages"],
  ["Del", "Delete selected markup or pages"],
  ["Esc", "Back to Select, close panels"],
  ["F5", "Present full screen"],
  ["?", "This help"],
];

async function showHelp(whatsNew = false): Promise<void> {
  const dialog = document.createElement("dialog");
  dialog.className = "tool-dialog";
  dialog.classList.add("help-dialog");
  dialog.innerHTML = `<h2>ScottPDF ${VERSION}</h2>
    <p class="dialog-desc">Free and open source. Everything runs on your device; files are never uploaded. ${isInstalled() ? "You're using the installed app." : ""}</p>
    <div class="help-actions">${isInstalled() ? "" : `<button class="btn" data-act="install">Install as an app</button>`}<button class="btn" data-act="new">What's new</button><a class="btn" href="https://github.com/scott-jeffers/scott-pdf" target="_blank" rel="noopener">Source code</a></div>
    <label class="theme-choice">Appearance <select data-act="theme"><option value="dark">Dark</option><option value="light">Light</option><option value="system">Match system</option></select></label>
    <h3>Keyboard shortcuts</h3><dl class="shortcuts"></dl>
    <p class="dialog-desc" style="margin-top:16px">On a Mac, use ⌘ instead of Ctrl. Tips: drop files on the window to open them, right-click almost anything for options, and use Tools for page numbers, compression, redaction, OCR and more.</p>
    <div class="whats-new" hidden>${whatsNewHtml()}</div>
    <div class="dialog-actions"><button class="btn primary" data-act="close">Close</button></div>`;
  dialog.querySelector('[data-act="install"]')?.addEventListener("click", () => {
    dialog.close();
    void install(appHost);
  });
  dialog.querySelector('[data-act="new"]')!.addEventListener("click", () => {
    const wn = dialog.querySelector<HTMLElement>(".whats-new")!;
    wn.hidden = !wn.hidden;
    if (!wn.hidden) wn.scrollIntoView({ block: "start", behavior: "smooth" });
  });
  const themeSelect = dialog.querySelector<HTMLSelectElement>('[data-act="theme"]')!;
  themeSelect.value = themePref();
  themeSelect.addEventListener("change", () => setThemePref(themeSelect.value as ThemePref));
  const dl = dialog.querySelector("dl")!;
  for (const [k, d] of SHORTCUTS) {
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = d;
    dl.append(dt, dd);
  }
  document.body.append(dialog);
  dialog.querySelector('[data-act="close"]')!.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove());
  dialog.showModal();
  if (whatsNew) dialog.querySelector<HTMLButtonElement>('[data-act="new"]')!.click();
}
onThemeChange((_, dark) => {
  const label = dark ? "Switch to light mode" : "Switch to dark mode";
  $("theme-btn").title = label;
  $("theme-btn").setAttribute("aria-label", label);
});
$("theme-btn").addEventListener("click", () => setThemePref(document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark"));

$("help-btn").addEventListener("click", () => void showHelp());

// Sidebar foot: the look, the privacy promise, and what's new.
const lookSelect = $<HTMLSelectElement>("look-select");
onThemeChange((pref) => (lookSelect.value = pref));
lookSelect.addEventListener("change", () => setThemePref(lookSelect.value as ThemePref));
$("whats-new-link").textContent = `Version ${VERSION} · what's new`;
$("whats-new-link").addEventListener("click", () => void showHelp(true));

window.addEventListener("keydown", (e) => {
  if (document.querySelector("dialog[open], .context-menu")) return;
  const t = e.target as HTMLElement;
  const typing = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.isContentEditable;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === "p" && state.info) {
    e.preventDefault();
    void printDoc();
  } else if (e.key === "F5" && state.info) {
    e.preventDefault();
    void present();
  } else if (e.key === "?" && !typing) {
    e.preventDefault();
    void showHelp();
  } else if (e.key === "Escape" && endPresenting) {
    endPresenting();
  } else if (document.body.classList.contains("presenting") && !typing && (e.key === " " || e.key === "PageDown")) {
    e.preventDefault();
    viewer.next();
  } else if (document.body.classList.contains("presenting") && !typing && e.key === "PageUp") {
    e.preventDefault();
    viewer.previous();
  }
});

// First-run tip, once per device.
try {
  if (!localStorage.getItem("scottpdf.welcomed")) {
    localStorage.setItem("scottpdf.welcomed", "1");
    setTimeout(() => toast(matchMedia("(hover: none)").matches ? "Welcome! Tap ? any time for tips." : "Welcome! Press ? any time for shortcuts and tips."), 1500);
  }
} catch {
  /* storage unavailable */
}


// ---- Links and images ------------------------------------------------------------------

/** Copy part of a page to the clipboard as a sharp PNG (downloaded if the clipboard refuses). */
async function snapshot(page: number, rect: { x: number; y: number; width: number; height: number }): Promise<void> {
  // About 300 dpi, but no more than ~4000 pixels on the longer side.
  const scale = Math.max(1, Math.min(300 / 72, 4000 / Math.max(rect.width, rect.height)));
  const png = (async () => {
    const r = await engine.call("render", { page, scale, clip: rect });
    const canvas = document.createElement("canvas");
    canvas.width = r.width;
    canvas.height = r.height;
    canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(r.pixels), r.width, r.height), 0, 0);
    return new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't make the picture."))), "image/png"));
  })();
  try {
    // Safari needs the clipboard write to start right away, with a promise for the data.
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    toast("Copied as a picture. Paste it anywhere.");
  } catch {
    try {
      download(await png, `${baseName(state.name || "page")} page ${page + 1} snapshot.png`, "image/png");
      toast("Your browser blocked the clipboard, so the picture was downloaded instead.");
    } catch (err) {
      toast(`Couldn't copy that area. ${err instanceof Error ? err.message : ""}`);
    }
  }
}

async function addLinkDialog(page: number, rect: { x: number; y: number; width: number; height: number }): Promise<void> {
  if (!state.info) return;
  const v = await openForm({
    title: "Add link",
    fields: [
      { kind: "select", key: "kind", label: "Link to", value: "web", options: [["web", "A web address"], ["page", "A page in this document"]] },
      { kind: "text", key: "url", label: "Web address", placeholder: "https://" },
      { kind: "number", key: "page", label: "Page", value: 1, min: 1, max: state.info.pageCount },
    ],
    submitLabel: "Add link",
    onChange: (v, form) => {
      form.querySelector<HTMLElement>('[data-field="url"]')!.hidden = v.kind !== "web";
      form.querySelector<HTMLElement>('[data-field="page"]')!.hidden = v.kind !== "page";
    },
    validate: (v) => (v.kind === "web" && !/^(https?:\/\/|mailto:)\S+/i.test(String(v.url).trim()) ? "Enter a web address starting with https://" : null),
  });
  if (!v) return;
  await edit({ op: "link-add", page, rect, uri: v.kind === "web" ? String(v.url).trim() : null, target: v.kind === "page" ? Number(v.page) - 1 : null });
}

async function pickImage(page: number, x: number, y: number): Promise<void> {
  document.querySelector(".image-editor")?.remove();
  const images = await engine.call("images", { page });
  const hit = [...images].reverse().find((im) => x >= im.x && x <= im.x + im.width && y >= im.y && y <= im.y + im.height);
  if (!hit) {
    toast("There's no image there. Click on a picture on the page.");
    return;
  }
  const layer = viewer.pageLayer(page);
  if (!layer) return;
  const box = document.createElement("div");
  box.className = "image-editor";
  box.tabIndex = 0;
  const place = (r: { x: number; y: number; width: number; height: number }) =>
    Object.assign(box.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });
  let rect = { x: hit.x, y: hit.y, width: hit.width, height: hit.height };
  place(rect);
  box.innerHTML = `<span class="annot-handle se" data-corner="se"></span><div class="image-actions"><button class="btn small" data-a="replace">Replace…</button><button class="btn small" data-a="delete">Delete</button><button class="btn small" data-a="done">Done</button></div>`;
  layer.append(box);
  box.focus();
  const original = { ...rect };
  const commit = async () => {
    box.remove();
    const moved = Math.abs(rect.x - original.x) + Math.abs(rect.y - original.y) + Math.abs(rect.width - original.width) + Math.abs(rect.height - original.height) > 1;
    if (!moved) return;
    const png = await engine.call("image-png", { page, index: hit.index });
    await edit({ op: "image-place", page, rect, data: png, opacity: 1, replace: original });
  };
  box.addEventListener("pointerdown", (e) => {
    e.stopPropagation(); // keep the page from treating this as a new pick
    const t = e.target as HTMLElement;
    if (t.closest(".image-actions")) return;
    e.preventDefault();
    box.setPointerCapture(e.pointerId);
    const start = { x: e.clientX, y: e.clientY, rect: { ...rect } };
    const corner = t.dataset.corner;
    const k = viewer.scale;
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - start.x) / k;
      const dy = (ev.clientY - start.y) / k;
      if (corner) {
        const w = Math.max(10, start.rect.width + dx);
        rect = { ...start.rect, width: w, height: (w * start.rect.height) / start.rect.width }; // keep proportions
      } else rect = { ...start.rect, x: start.rect.x + dx, y: start.rect.y + dy };
      place(rect);
    };
    const up = () => {
      box.removeEventListener("pointermove", move);
      box.removeEventListener("pointerup", up);
    };
    box.addEventListener("pointermove", move);
    box.addEventListener("pointerup", up);
  });
  box.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Delete" || e.key === "Backspace") box.querySelector<HTMLElement>('[data-a="delete"]')!.click();
    else if (e.key === "Enter") void commit();
    else if (e.key === "Escape") box.remove();
  });
  box.querySelector('[data-a="done"]')!.addEventListener("click", () => void commit());
  box.querySelector('[data-a="delete"]')!.addEventListener("click", async () => {
    box.remove();
    await edit({ op: "image-delete", page, rect: original });
  });
  box.querySelector('[data-a="replace"]')!.addEventListener("click", () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      box.remove();
      const bmp = await createImageBitmap(file);
      // Fit the new picture inside the old one's box, keeping its proportions.
      const kk = Math.min(rect.width / bmp.width, rect.height / bmp.height);
      const w = bmp.width * kk;
      const h = bmp.height * kk;
      await edit({ op: "image-place", page, rect: { x: rect.x + (rect.width - w) / 2, y: rect.y + (rect.height - h) / 2, width: w, height: h }, data: await file.arrayBuffer(), opacity: 1, replace: original });
    });
    input.click();
  });
}

// ---- Measurement properties (depth, slope) ------------------------------------

/** Ask for a measurement's depth (areas → volume) and slope. Lengths come back in the page's units. */
async function measurePropsDialog(
  page: number,
  m: { kind: string; depth?: number; slopeText?: string },
  creating = false,
  at?: Pt,
): Promise<{ depth: number | null; slope: number | null; slopeText: string | null } | null> {
  const scale = scaleFor(page, at);
  const areaLike = m.kind === "area" || m.kind === "volume";
  const depthNow = m.depth ? formatLength(m.depth / scale.unitsPerPoint, scale) : "";
  const v = await openForm({
    title: creating ? "Volume" : "Measurement properties",
    description: creating ? "How deep is this area? The volume is the area times the depth." : undefined,
    fields: [
      ...(areaLike
        ? [{ kind: "text" as const, key: "depth", label: "Depth", value: depthNow, placeholder: scale.unit === "ft" ? `e.g. 4" or 0' 6"` : `e.g. 0.15 ${scale.unit}`, hint: areaLike && !creating ? "Leave empty for a flat area." : undefined, required: creating }]
        : []),
      { kind: "text", key: "slope", label: "Slope", value: m.slopeText ?? "", placeholder: "e.g. 6:12, 8% or 30°", hint: "The true length or area of a sloped surface drawn in plan. Leave empty for flat." },
    ],
    submitLabel: creating ? "Measure" : "Save",
    validate: (vals) => {
      const d = String(vals.depth ?? "").trim();
      if (d && parseLength(d, scale) === null) return "Type the depth as a length, like 6\" or 0.5.";
      const sl = String(vals.slope ?? "").trim();
      if (sl && !parseSlope(sl)) return "Type the slope as rise:run (6:12), a percentage (8%) or an angle (30°).";
      return null;
    },
  });
  if (!v) return null;
  const d = String(v.depth ?? "").trim();
  const depthPts = d ? parseLength(d, scale) : null;
  const sl = parseSlope(String(v.slope ?? ""));
  return { depth: depthPts !== null ? depthPts * scale.unitsPerPoint : null, slope: sl && sl.factor > 1 ? sl.factor : null, slopeText: sl && sl.factor > 1 ? sl.text : null };
}

async function editMeasureProps(a: AnnotData): Promise<void> {
  if (!a.measure) return;
  const props = await measurePropsDialog(a.page, a.measure, false, a.vertices?.[0] ?? a.line?.[0] ?? [a.rect.x + a.rect.width / 2, a.rect.y + a.rect.height / 2]);
  if (!props) return;
  if (await edit({ op: "measure-props", page: a.page, id: a.id, ...props })) await annotator.reload([a.page]);
}

// ---- Viewports: regions of a sheet at their own scale ----------------------------

function viewportIndexAt(page: number, pt: Pt | undefined): number {
  const list = state.info?.viewports?.[page] ?? [];
  if (!pt) return -1;
  for (let i = list.length - 1; i >= 0; i--) {
    const r = list[i].rect;
    if (pt[0] >= r.x && pt[0] <= r.x + r.width && pt[1] >= r.y && pt[1] <= r.y + r.height) return i;
  }
  return -1;
}

/** The scale measurements use at a point: its viewport's, else the page's. */
/** Edit label: what a measurement's label shows and how its numbers are written. */
async function editMeasureLabel(a: AnnotData): Promise<void> {
  const m = a.measure;
  if (!m) return;
  const kind = m.kind;
  const pts: Pt[] = a.line ? [...a.line] : a.vertices ?? [];
  if (kind === "radius" || kind === "diameter") {
    const r = a.rect.width / 2;
    pts.splice(0, pts.length, [a.rect.x + r, a.rect.y + r], [a.rect.x + 2 * r, a.rect.y + r]);
  }
  const scale = scaleFor(a.page, pts[0]);
  // Older measurements: an area's label also gave its perimeter.
  const legacy = !m.format ? { area: "{value}\n{perimeter}", volume: "{value}\n{area} × {depth}" }[kind as string] : undefined;
  const template = legacy ? m.template.replaceAll("{value}", legacy) : m.template;
  const current: LabelSettings = { template, format: m.format ?? labelDefaults(kind).format };
  const extras: MeasureExtras = { depth: m.depth, slope: m.slope, slopeText: m.slopeText };
  const res = await labelDialog({
    kind,
    unit: scale.unit,
    settings: current,
    title: "Edit label",
    forDefaults: false,
    preview: (s) => {
      const v = measureOf(kind as MeasureKind, pts, scale, extras, s.format);
      return labelText(s.template, v.text, v.parts, scale === DEFAULT_SCALE, kind === "distance");
    },
  });
  if (!res) return;
  const settings = { template: res.template, format: res.format };
  if (res.makeDefault) saveLabelDefaults(kind, settings);
  await edit({ op: "measure-label", page: a.page, id: a.id, ...settings });
}

/** Edit legend: rows, names, order, columns, units and text size. */
async function editLegend(a: AnnotData): Promise<void> {
  if (!a.legend) return;
  const rows = await engine.call("legend-rows", { page: a.page, id: a.id });
  const scale = state.info?.scales[a.page];
  const sheet = state.info?.labels?.[a.page]?.trim();
  const res = await legendDialog(a.contents || "Legend", a.legend, rows, {
    sheet: sheet || `Page ${a.page + 1}`,
    scale: scale && scale !== DEFAULT_SCALE && !/no scale/i.test(scale.label) ? scale.label : undefined,
    file: state.name || undefined,
  });
  if (res) await edit({ op: "legend-update", page: a.page, id: a.id, title: res.title, options: res.options });
}

/** Labels for new measurements: the defaults for the measuring tool in use (or last used). */
async function editLabelDefaults(): Promise<void> {
  let kind = kindOfTool(annotator.tool);
  if (!kind) {
    try {
      kind = kindOfTool(JSON.parse(localStorage.getItem("scottpdf.toolFamilies") ?? "{}").measure ?? "") ;
    } catch {
      kind = null;
    }
  }
  kind ??= "area";
  const page = viewer.currentPage;
  // Defaults are for every page: with no scale set here, show them as they'd be in feet.
  const here = scaleFor(page);
  const scale = here === DEFAULT_SCALE ? { unitsPerPoint: 1 / 18, unit: "ft", label: "" } : here;
  // A sample to preview with: a 12' × 10' 6" room, or a 12' 4 1/2" line, at this page's scale.
  const ft = (f: number) => f / UNIT_FEET[scale.unit] / scale.unitsPerPoint;
  const sample: Pt[] =
    kind === "area" || kind === "volume"
      ? [[0, 0], [ft(12), 0], [ft(12), ft(10.5)], [0, ft(10.5)]]
      : kind === "angle"
        ? [[ft(10), 0], [0, 0], [ft(5), ft(5)]]
        : [[0, 0], [ft(12.375), 0]];
  const extras: MeasureExtras = kind === "volume" ? { depth: (4 / 12) / UNIT_FEET[scale.unit] } : {};
  const res = await labelDialog({
    kind,
    unit: scale.unit,
    settings: labelDefaults(kind),
    title: `Labels for new ${KIND_NAMES[kind]} measurements`,
    description: "Measurements already on the page keep their own labels: change one with Edit label (double-click it).",
    forDefaults: true,
    submitLabel: "Use for new measurements",
    preview: (s) => {
      const v = measureOf(kind as MeasureKind, sample, scale, extras, s.format);
      return labelText(s.template, v.text, v.parts, false, kind === "distance");
    },
  });
  if (!res) return;
  saveLabelDefaults(kind, { template: res.template, format: res.format });
  toast(`New ${KIND_NAMES[kind]} measurements will use these labels.`);
}

function scaleFor(page: number, pt?: Pt): PageScale {
  return scaleAt(state.info?.scales[page] ?? DEFAULT_SCALE, state.info?.viewports?.[page], pt);
}

async function addViewport(page: number, rect: { x: number; y: number; width: number; height: number }): Promise<void> {
  if (!state.info) return;
  const n = (state.info.viewports?.[page]?.length ?? 0) + 1;
  const res = await chooseScale(state.info.scales[page], null, { name: `Viewport ${n}`, title: "New viewport" });
  if (!res?.scale) return;
  const ok = await edit({ op: "viewport-add", page, viewport: { name: res.name || `Viewport ${n}`, rect, scale: res.scale } });
  if (ok) toast(`${res.name || "Viewport"} set to ${res.scale.label}. Measurements that start inside it use that scale.`);
}

async function editViewport(page: number, index: number): Promise<void> {
  const v = state.info?.viewports?.[page]?.[index];
  if (!v) return;
  const res = await chooseScale(v.scale, null, { name: v.name, title: "Viewport" });
  if (!res?.scale) return;
  await edit({ op: "viewport-update", page, index, viewport: { ...v, name: res.name || v.name, scale: res.scale } });
}

function viewportMenu(page: number, index: number): MenuEntry[] | null {
  const v = state.info?.viewports?.[page]?.[index];
  if (!v) return null;
  return [
    { label: "Name and scale…", run: () => editViewport(page, index) },
    { label: "Delete viewport", danger: true, run: () => edit({ op: "viewport-delete", page, index }).then(() => undefined) },
  ];
}

$("pages").addEventListener("click", (e) => {
  const tag = (e.target as HTMLElement).closest<HTMLElement>(".viewport-tag");
  if (tag) void editViewport(Number(tag.dataset.page), Number(tag.dataset.index));
});

// ---- Takeoff panel ---------------------------------------------------------------

const NEW_TYPE = "__new";

/**
 * What the Markup bar's Type picker is for: the one selected measurement that can
 * take a type, or else the measuring tool in use (whose type is sticky).
 */
function typeTarget(): { kinds: TakeoffKind[]; mark: AnnotData | null } {
  const sel = annotator.selections;
  if (sel.length === 1 && sel[0].measure && TAKEOFF_KINDS.includes(sel[0].measure.kind)) {
    return { kinds: [sel[0].measure.kind as TakeoffKind], mark: sel[0] };
  }
  return { kinds: sel.length ? [] : typeKinds(annotator.tool), mark: null };
}

/** A selected measurement shows its Type in place of line style and fill (which its type decides). */
function measurementFields(): void {
  for (const el of document.querySelectorAll<HTMLElement>('.style-field[data-for="dash"], .style-field[data-for="fill"]')) el.hidden = true;
  document.querySelector<HTMLElement>('.style-field[data-for="type"]')!.hidden = false;
}

/** Fill in the Type picker (and show it) for the tool or selected measurement. */
function showTypePicker(): void {
  if (!typesReady) return;
  const field = document.querySelector<HTMLElement>('.style-field[data-for="type"]')!;
  const sel = $<HTMLSelectElement>("style-type");
  const { kinds, mark } = typeTarget();
  field.hidden = !kinds.length;
  if (!kinds.length) return;
  if (mark) measurementFields();
  const types = kinds.flatMap((k) => takeoff.itemsOf(k));
  const current = mark ? types.find((t) => t.name === mark.measure!.subject)?.id ?? (mark.measure!.subject ? "?" : "") : takeoff.current?.id ?? "";
  sel.replaceChildren(
    new Option("No type", ""),
    ...(current === "?" ? [new Option(mark!.measure!.subject!, "?")] : []),
    ...types.map((t) => new Option(kinds.length > 1 ? `${t.name} (${TYPE_KIND_NAMES[t.kind]})` : t.name, t.id)),
    new Option("New type…", NEW_TYPE),
  );
  sel.value = current;
  sel.disabled = !!mark && !mark.editable;
  const t = types.find((x) => x.id === current);
  field.style.setProperty("--type-color", t ? toHex(t.color) : "transparent");
  field.classList.toggle("typed", !!t);
}

$("style-type").addEventListener("change", async (e) => {
  const sel = e.target as HTMLSelectElement;
  const { kinds, mark } = typeTarget();
  if (!kinds.length) return;
  let item: TakeoffItem | null = null;
  if (sel.value === NEW_TYPE) {
    item = await takeoff.editItem(null, { kind: kinds[0] });
    if (!item) return showTypePicker();
  } else if (sel.value === "?") return;
  else item = kinds.flatMap((k) => takeoff.itemsOf(k)).find((t) => t.id === sel.value) ?? null;
  if (mark) {
    await takeoff.setType([{ page: mark.page, id: mark.id }], item);
    return showTypePicker();
  }
  const tool = annotator.tool;
  // A volume type picked with Dynamic fill stays with Dynamic fill; anything else goes with its own tool.
  if (item && !typeKinds(tool).includes(item.kind)) annotator.setTool(`m-${item.kind}` as ToolId);
  takeoff.useType(annotator.tool, item);
  if (item) {
    await annotator.setStyle({ color: item.color });
    refreshStyle();
  }
  showTypePicker();
  const hint = (coarsePointer.matches && TOUCH_HINTS[annotator.tool]) || TOOL_HINTS[annotator.tool] || "";
  setHint(item ? `Type: ${item.name} · ${hint}` : hint, annotator.tool);
});

const TAKEOFF_KINDS = ["distance", "perimeter", "area", "volume", "count"];

const takeoff: TakeoffPanel = new TakeoffPanel(engine, $("takeoff"), {
  edit: async (op) => {
    const r = await edit(op);
    if (r) await annotator.reload();
    return r;
  },
  reveal: (page, id) => {
    if (!document.body.classList.contains("marking")) setMarkup(true);
    void annotator.reveal(page, id);
  },
  start: (item: TakeoffItem | null) => {
    if (!item) {
      if (annotator.tool.startsWith("m-")) annotator.setTool("select");
      return;
    }
    if (!document.body.classList.contains("marking")) setMarkup(true);
    annotator.select(null);
    annotator.setTool(`m-${item.kind}` as ToolId);
    void annotator.setStyle({ color: item.color });
    showTypePicker();
    setHint(`Type: ${item.name} · ${(coarsePointer.matches && TOUCH_HINTS[annotator.tool]) || TOOL_HINTS[annotator.tool] || ""}`);
    if (window.matchMedia("(max-width: 720px)").matches) {
      $("sidebar").classList.remove("open-mobile");
      $("toggle-sidebar").setAttribute("aria-pressed", "false");
    }
  },
  fileName: () => state.name,
  toast: (m) => toast(m),
  spaces: (page) => state.info?.spaces?.[page] ?? [],
  currency: () => {
    try {
      return localStorage.getItem("scottpdf.currency") || "$";
    } catch {
      return "$";
    }
  },
});

typesReady = true;

// ---- Visual search -----------------------------------------------------------------

async function runVisualSearch(page: number, rect: { x: number; y: number; width: number; height: number }): Promise<void> {
  const info = state.info;
  if (!info) return;
  const items = takeoff.itemsOf("count");
  const v = await openForm({
    title: "Visual search",
    description: "Find every copy of the symbol you boxed. Matches can be counted (they total in the Takeoff tab) or boxed so you can review them.",
    fields: [
      { kind: "select", key: "where", label: "Search", value: info.pageCount > 1 ? "all" : "this", options: [["this", `This page (${page + 1})`], ...(info.pageCount > 1 ? ([["all", `All ${info.pageCount} pages`]] as [string, string][]) : [])] },
      { kind: "select", key: "match", label: "How alike", value: "0.75", options: [["0.85", "Very close"], ["0.75", "Close (recommended)"], ["0.65", "Loose (more matches, some wrong)"]] },
      { kind: "checkbox", key: "turned", label: "Include copies turned 90°, 180° or 270°", value: true },
      { kind: "checkbox", key: "mirrored", label: "Include mirrored copies (doors swung the other way)", value: true },
      { kind: "select", key: "mark", label: "Mark matches with", value: "count", options: [["count", "Count markers"], ["box", "Boxes to review"]] },
      ...(items.length ? [{ kind: "select" as const, key: "item", label: "Takeoff item", value: items[0].id, options: [["", "None"] as [string, string], ...items.map((i) => [i.id, i.name] as [string, string])] }] : []),
    ],
    submitLabel: "Search",
    onChange: (vals, form) => {
      const f = form.querySelector<HTMLElement>('[data-field="item"]');
      if (f) f.hidden = vals.mark !== "count";
    },
  });
  if (!v) return;
  const pages = v.where === "all" ? Array.from({ length: info.pageCount }, (_, i) => i) : [page];
  const prog = progress("Searching for the symbol…");
  let matches;
  try {
    matches = await visualSearch(engine, info, { page, rect }, {
      pages,
      rotations: !!v.turned,
      mirrors: !!v.mirrored,
      threshold: Number(v.match),
      signal: prog.signal,
      progress: (done, total) => prog.update(done, total, `${done} of ${total} page${total === 1 ? "" : "s"}`),
    });
  } catch (e) {
    prog.close();
    toast(e instanceof Error ? e.message : String(e));
    return;
  }
  const stopped = prog.signal.aborted;
  prog.close();
  if (!matches.length) {
    toast(stopped ? "Stopped before finding any matches." : "No copies found. Try “Loose”, or box the symbol more tightly.");
    return;
  }
  const item = v.mark === "count" ? items.find((i) => i.id === v.item) ?? null : null;
  const color: [number, number, number] = item?.color ?? [0.9, 0.3, 0.1];
  const author = authorName() || undefined;
  const label = `Visual search (${matches.length})`;
  if (v.mark === "count") {
    await edit({
      op: "measure-batch",
      label,
      items: matches.map((m) => ({ page: m.page, kind: "count", points: [[m.rect.x + m.rect.width / 2, m.rect.y + m.rect.height / 2]], label: item?.name ?? "Count", color, width: 1, author, value: 1, unit: "items", subject: item?.name, cost: item?.cost })),
    });
  } else {
    const pad = 2;
    await edit({
      op: "annot-add-batch",
      label,
      items: matches.map((m) => ({ page: m.page, spec: { type: "Square", rect: { x: m.rect.x - pad, y: m.rect.y - pad, width: m.rect.width + pad * 2, height: m.rect.height + pad * 2 }, color: [0.1, 0.45, 0.9], borderWidth: 1.5, opacity: 1, contents: "Visual search match", author } })),
    });
  }
  const onPages = new Set(matches.map((m) => m.page)).size;
  toast(`${stopped ? "Stopped early: " : ""}found ${matches.length} cop${matches.length === 1 ? "y" : "ies"}${pages.length > 1 ? ` on ${onPages} page${onPages === 1 ? "" : "s"}` : ""}${v.mark === "count" ? ", counted in the Takeoff tab" : ""}.`);
}

// ---- Spaces --------------------------------------------------------------------

const SPACE_COLORS: [number, number, number][] = [[0.45, 0.3, 0.75], [0.1, 0.5, 0.75], [0.75, 0.45, 0.1], [0.15, 0.55, 0.35], [0.75, 0.2, 0.45], [0.35, 0.45, 0.55]];

async function spaceDialog(title: string, name: string, color: [number, number, number]): Promise<{ name: string; color: [number, number, number] } | null> {
  const v = await openForm({
    title,
    description: "Measurements and counts inside a space are totalled by space in the Takeoff tab and its Excel export.",
    fields: [
      { kind: "text", key: "name", label: "Name", value: name, placeholder: "e.g. Room 101, Kitchen, Level 2", required: true },
      { kind: "color", key: "color", label: "Colour", value: "#" + color.map((c) => Math.round(c * 255).toString(16).padStart(2, "0")).join("") },
    ],
    submitLabel: "Save space",
  });
  if (!v) return null;
  return { name: String(v.name).trim(), color: fromHex(String(v.color)) };
}

async function addSpace(page: number, points: Pt[]): Promise<void> {
  if (!state.info) return;
  const n = state.info.spaces?.[page]?.length ?? 0;
  const r = await spaceDialog("New space", `Space ${n + 1}`, SPACE_COLORS[n % SPACE_COLORS.length]);
  if (r) await edit({ op: "space-add", page, space: { points, ...r } });
}

function spaceMenu(page: number, index: number): MenuEntry[] | null {
  const sp = state.info?.spaces?.[page]?.[index];
  if (!sp) return null;
  return [
    {
      label: "Rename…",
      run: async () => {
        const r = await spaceDialog("Space", sp.name, sp.color);
        if (r) await edit({ op: "space-update", page, index, space: { ...sp, ...r } });
      },
    },
    { label: "Delete space", danger: true, run: () => edit({ op: "space-delete", page, index }).then(() => undefined) },
  ];
}

$("pages").addEventListener("click", (e) => {
  const tag = (e.target as HTMLElement).closest<HTMLElement>(".space-tag");
  if (!tag) return;
  const page = Number(tag.dataset.page);
  const index = Number(tag.dataset.index);
  const sp = state.info?.spaces?.[page]?.[index];
  if (!sp) return;
  void spaceDialog("Space", sp.name, sp.color).then((r) => r && edit({ op: "space-update", page, index, space: { ...sp, ...r } }));
});

const split = new SplitView({ engine, info: () => state.info, name: () => state.name, toast: (m) => toast(m) });

// ---- Sign & seal -------------------------------------------------------------------

const SEAL_KEY = "scottpdf.seal";

function savedSeal(): ArrayBuffer | null {
  try {
    const b64 = localStorage.getItem(SEAL_KEY);
    if (!b64) return null;
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  } catch {
    return null;
  }
}

/** A professional seal placed on the page, then a digital ID signature beside it covering the sheet. */
async function signAndSeal(page: number, rect: { x: number; y: number; width: number; height: number }): Promise<void> {
  const have = savedSeal();
  const v = await openForm({
    title: "Sign & seal",
    description:
      "Place your professional seal (an image of your stamp) and sign with your digital ID. The seal becomes part of the page, so the signature shows if anything on the sheet changes afterwards.",
    fields: [
      { kind: "select", key: "use", label: "Seal", value: have ? "saved" : "new", options: [...(have ? ([["saved", "My saved seal"]] as [string, string][]) : []), ["new", "Choose a seal image…"], ["none", "No seal, signature only"]] },
      { kind: "file", key: "file", label: "Seal image (PNG or JPEG)", accept: "image/png,image/jpeg" },
      { kind: "checkbox", key: "remember", label: "Remember this seal in this browser", value: true },
    ],
    submitLabel: "Next: sign",
    onChange: (vals, form) => {
      showFieldEl(form, "file", vals.use === "new");
      showFieldEl(form, "remember", vals.use === "new");
    },
    validate: (vals) => (vals.use === "new" && !(vals.file as File[]).length ? "Choose your seal image, or pick “No seal”." : null),
  });
  if (!v) return;
  let seal: ArrayBuffer | null = null;
  if (v.use === "saved") seal = have;
  else if (v.use === "new") {
    seal = await (v.file as File[])[0].arrayBuffer();
    if (v.remember) {
      try {
        let bin = "";
        const bytes = new Uint8Array(seal);
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        localStorage.setItem(SEAL_KEY, btoa(bin));
      } catch {
        toast("The seal is too big to remember in this browser, but it will still be placed.");
      }
    }
  }
  // Seal on the left (or top, in a tall box); the signature fills the rest.
  let sigRect = rect;
  if (seal) {
    const { width, height } = await imageSize(seal);
    const wide = rect.width >= rect.height;
    const slot = wide ? { x: rect.x, y: rect.y, width: Math.min(rect.height, rect.width * 0.5), height: rect.height } : { x: rect.x, y: rect.y, width: rect.width, height: Math.min(rect.width, rect.height * 0.6) };
    const k = Math.min(slot.width / width, slot.height / height);
    const w = width * k;
    const h = height * k;
    const placed = await edit({ op: "image-place", page, rect: { x: slot.x + (slot.width - w) / 2, y: slot.y + (slot.height - h) / 2, width: w, height: h }, data: seal.slice(0), opacity: 1 });
    if (!placed) return;
    sigRect = wide ? { x: rect.x + slot.width + 4, y: rect.y, width: rect.width - slot.width - 4, height: rect.height } : { x: rect.x, y: rect.y + slot.height + 4, width: rect.width, height: rect.height - slot.height - 4 };
    if (sigRect.width < 30 || sigRect.height < 14) sigRect = rect;
  }
  const made = await edit({ op: "field-add", page, field: { kind: "signature", rect: sigRect } });
  const id = made?.createdId;
  if (id === undefined) return;
  const field = (await engine.call("widgets", { page })).find((w) => w.id === id);
  if (!field) return toast("The signature field was added; click it to sign.");
  await digitalSign(field, signingHost);
}

function showFieldEl(form: HTMLFormElement, key: string, show: boolean): void {
  const el = form.querySelector<HTMLElement>(`[data-field="${key}"]`);
  if (el) el.hidden = !show;
}
