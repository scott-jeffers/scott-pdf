import "./styles.css";
import { registerSW } from "virtual:pwa-register";
import { Engine } from "./engine/client";
import type { DocumentInfo, OpenResult } from "./engine/protocol";
import { Search } from "./search";
import { Viewer, type ZoomMode } from "./viewer";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const engine = new Engine();
const viewer = new Viewer(
  engine,
  { scroller: $("scroller"), pages: $("pages"), thumbs: $("thumbs"), outline: $("outline") },
  { onPageChange: updatePageControls, onZoomChange: updateZoomControls },
);

const search = new Search(engine, viewer, {
  bar: $("searchbar"),
  input: $<HTMLInputElement>("search-input"),
  count: $("search-count"),
  prev: $<HTMLButtonElement>("search-prev"),
  next: $<HTMLButtonElement>("search-next"),
  close: $<HTMLButtonElement>("search-close"),
  toggle: $("search-toggle"),
});

const fileInput = $<HTMLInputElement>("file-input");
const pageInput = $<HTMLInputElement>("page-input");
const zoomSelect = $<HTMLSelectElement>("zoom-select");
const zoomCustom = $<HTMLOptionElement>("zoom-custom");
const passwordDialog = $<HTMLDialogElement>("password-dialog");
const passwordInput = $<HTMLInputElement>("password-input");

let currentName = "";

// ---- Opening files ----------------------------------------------------------

async function openFile(file: File): Promise<void> {
  if (!looksLikePdf(file)) {
    toast(`“${file.name}” doesn't look like a PDF.`);
    return;
  }
  setLoading(`Opening ${file.name}…`);
  try {
    const data = await file.arrayBuffer();
    search.reset();
    viewer.clear();
    let result = await engine.call("open", { data }, [data]);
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
    currentName = file.name;
    showDocument(result.info);
  } catch (err) {
    console.error(err);
    toast(`Couldn't open “${file.name}”. The file may be damaged.`);
    showWelcome();
  } finally {
    setLoading(null);
  }
}

function looksLikePdf(file: File): boolean {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name) || file.type === "";
}

function showDocument(info: DocumentInfo): void {
  document.body.classList.add("has-doc");
  $("welcome").hidden = true;
  $<HTMLButtonElement>("toggle-sidebar").disabled = false;
  const title = info.title && info.title.length < 120 ? info.title : currentName;
  $("doc-title").textContent = title;
  $("doc-title").title = currentName;
  document.title = `${title} — ScottPDF`;
  viewer.load(info);
  $("scroller").focus({ preventScroll: true });
}

function showWelcome(): void {
  currentName = "";
  search.close();
  $<HTMLButtonElement>("toggle-sidebar").disabled = true;
  document.body.classList.remove("has-doc");
  $("welcome").hidden = false;
  $("doc-title").textContent = "";
  document.title = "ScottPDF — free PDF editor, nothing uploaded";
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

const chooseFile = () => fileInput.click();
$("open-btn").addEventListener("click", chooseFile);
$("welcome-open").addEventListener("click", chooseFile);
fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  fileInput.value = "";
  if (file) void openFile(file);
});

// Drag and drop anywhere in the window.
let dragDepth = 0;
const dropOverlay = $("drop-overlay");
const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
window.addEventListener("dragenter", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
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
  const file = e.dataTransfer!.files[0];
  if (file) void openFile(file);
});

// Opened as the system's PDF app (installed PWA with file handling).
interface LaunchParams {
  files: FileSystemFileHandle[];
}
const launchQueue = (window as unknown as { launchQueue?: { setConsumer(cb: (p: LaunchParams) => void): void } }).launchQueue;
launchQueue?.setConsumer(async (params) => {
  const handle = params.files[0];
  if (handle) void openFile(await handle.getFile());
});

// ---- Toolbar ------------------------------------------------------------------

function updatePageControls(page: number, count: number): void {
  if (document.activeElement !== pageInput) pageInput.value = String(page + 1);
  pageInput.style.width = `${Math.max(2, String(count).length) + 1}ch`;
  $("page-count").textContent = `/ ${count}`;
  $<HTMLButtonElement>("prev-page").disabled = page <= 0;
  $<HTMLButtonElement>("next-page").disabled = page >= count - 1;
}

function updateZoomControls(zoom: number, mode: ZoomMode): void {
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

pageInput.addEventListener("change", () => {
  const n = parseInt(pageInput.value, 10);
  if (Number.isFinite(n)) viewer.goTo(n - 1);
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
$("zoom-out").addEventListener("click", () => viewer.zoomOut());
zoomSelect.addEventListener("change", () => {
  const v = zoomSelect.value;
  if (v === "fit-width" || v === "fit-page") viewer.setMode(v);
  else if (v !== "custom") viewer.setZoom(Number(v));
});

$("toggle-sidebar").addEventListener("click", () => {
  const collapsed = document.body.classList.toggle("sidebar-collapsed");
  $("toggle-sidebar").setAttribute("aria-pressed", String(!collapsed));
});

const tabs = [
  { tab: $("tab-pages"), panel: $("thumbs") },
  { tab: $("tab-outline"), panel: $("outline") },
];
for (const { tab, panel } of tabs) {
  tab.addEventListener("click", () => {
    for (const t of tabs) {
      t.tab.setAttribute("aria-selected", String(t.tab === tab));
      t.panel.hidden = t.panel !== panel;
    }
  });
}

// ---- Keyboard shortcuts -------------------------------------------------------

window.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;
  if (mod && e.key.toLowerCase() === "o") {
    e.preventDefault();
    chooseFile();
    return;
  }
  if (!viewer.pageCount) return;
  if (mod && e.key.toLowerCase() === "f") {
    e.preventDefault();
    search.open();
  } else if (e.key === "F3") {
    e.preventDefault();
    if (!search.isOpen) search.open();
    else if (e.shiftKey) search.previous();
    else search.next();
  } else if (mod && (e.key === "=" || e.key === "+")) {
    e.preventDefault();
    viewer.zoomIn();
  } else if (mod && e.key === "-") {
    e.preventDefault();
    viewer.zoomOut();
  } else if (mod && e.key === "0") {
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

function setLoading(text: string | null): void {
  $("loading").hidden = text === null;
  if (text) $("loading-text").textContent = text;
}

let toastTimer = 0;
function toast(message: string): void {
  const el = $("toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), 5000);
}

engine.whenReady().catch((err) => {
  console.error(err);
  toast("The PDF engine couldn't start in this browser.");
});

// ---- Offline support ----------------------------------------------------------

registerSW({
  immediate: true,
  onOfflineReady() {
    toast("ScottPDF is ready to work offline.");
  },
});
