// Every dialog can be dragged by its title (or its empty edges), so it can be
// moved off the part of the drawing you need to see. Installed once for the
// whole page: it works for dialogs built by openForm and for hand-built ones.
//
// A dialog that has been moved remembers its spot (by title) for the rest of
// the session, so the next time it opens it comes back where you left it.
// Double-click the title to put it back in the middle.

/** Keep at least this much of a dialog on screen. */
const KEEP = 48;
const MARGIN = 8;

const spots = new Map<string, { left: number; top: number }>();

function titleOf(d: HTMLDialogElement): HTMLElement | null {
  return d.querySelector<HTMLElement>(":scope > h2, :scope > form > h2");
}

function keyOf(d: HTMLDialogElement): string {
  return titleOf(d)?.textContent?.trim() || d.id || d.className;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Pin the dialog's top-left corner at (left, top), kept within reach. */
function place(d: HTMLDialogElement, left: number, top: number, fit = false): void {
  const w = d.offsetWidth;
  const h = d.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // At least KEEP px stays visible sideways and the title always stays on
  // screen. With fit, the whole dialog stays on screen if it can.
  left = fit ? clamp(left, MARGIN, Math.max(MARGIN, vw - w - MARGIN)) : clamp(left, KEEP - w, vw - KEEP);
  const lowest = fit ? Math.min(vh - KEEP, vh - h - MARGIN) : vh - KEEP;
  top = clamp(top, MARGIN, Math.max(MARGIN, lowest));
  d.style.margin = "0";
  d.style.inset = "auto";
  d.style.left = `${Math.round(left)}px`;
  d.style.top = `${Math.round(top)}px`;
  d.dataset.moved = "";
}

/** Re-clamp a moved dialog where it is now. One that was fully on screen stays so. */
function placeAt(d: HTMLDialogElement): void {
  const r = d.getBoundingClientRect();
  place(d, r.left, r.top, "fits" in d.dataset);
}

/** Note whether the dialog sits fully on screen, so growing doesn't push it off. */
function noteFit(d: HTMLDialogElement): void {
  const r = d.getBoundingClientRect();
  if (r.left >= MARGIN - 1 && r.right <= window.innerWidth - MARGIN + 1 && r.bottom <= window.innerHeight - MARGIN + 1) d.dataset.fits = "";
  else delete d.dataset.fits;
}

function recenter(d: HTMLDialogElement): void {
  d.style.removeProperty("margin");
  d.style.removeProperty("inset");
  d.style.removeProperty("left");
  d.style.removeProperty("top");
  delete d.dataset.moved;
  delete d.dataset.fits;
}

/** A moved dialog that grows (fields shown, rows added) slides up to stay on screen. */
const resized = new ResizeObserver((entries) => {
  for (const e of entries) {
    const d = e.target as HTMLDialogElement;
    if (!d.open || !("moved" in d.dataset)) continue;
    placeAt(d);
  }
});

function isHandle(d: HTMLDialogElement, target: Element, x: number, y: number): boolean {
  const title = titleOf(d);
  if (title && title.contains(target)) return true;
  // The dialog's own padding, but not the backdrop (which also targets the dialog).
  if (target === d) {
    const r = d.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }
  return false;
}

export function installDialogDragging(): void {
  document.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !(e.target instanceof Element)) return;
    const d = e.target.closest("dialog");
    if (!(d instanceof HTMLDialogElement) || !d.open) return;
    if (!isHandle(d, e.target, e.clientX, e.clientY)) return;

    const r = d.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    const startX = e.clientX;
    const startY = e.clientY;
    const id = e.pointerId;
    let dragging = false;

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      // A small dead zone so a click on the title doesn't nudge the dialog.
      if (!dragging && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 3) return;
      if (!dragging) {
        dragging = true;
        d.classList.add("dragging");
        try {
          d.setPointerCapture(id);
        } catch {
          /* pointer already gone */
        }
      }
      ev.preventDefault();
      place(d, ev.clientX - dx, ev.clientY - dy);
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      d.classList.remove("dragging");
      if (dragging) {
        const r = d.getBoundingClientRect();
        spots.set(keyOf(d), { left: r.left, top: r.top });
        noteFit(d);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    // Stop text selection starting in the title.
    e.preventDefault();
  });

  document.addEventListener("dblclick", (e) => {
    if (!(e.target instanceof Element)) return;
    const d = e.target.closest("dialog");
    if (!(d instanceof HTMLDialogElement) || !d.open) return;
    if (!titleOf(d)?.contains(e.target)) return;
    recenter(d);
    spots.delete(keyOf(d));
  });

  // When a dialog opens, put it back where it was last moved to. Mutation
  // callbacks run before the next paint, so it never flashes in the middle.
  const opened = (d: HTMLDialogElement) => {
    resized.observe(d);
    const spot = spots.get(keyOf(d));
    if (spot) {
      // Reopened: same spot, but slid back fully on screen if it would run off.
      place(d, spot.left, spot.top, true);
      noteFit(d);
    }
    else if ("moved" in d.dataset) recenter(d);
  };
  new MutationObserver((records) => {
    for (const rec of records) {
      if (rec.type === "attributes") {
        const d = rec.target;
        if (d instanceof HTMLDialogElement && d.open) opened(d);
      } else {
        for (const n of rec.removedNodes) if (n instanceof HTMLDialogElement) resized.unobserve(n);
      }
    }
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });

  window.addEventListener("resize", () => {
    for (const d of document.querySelectorAll<HTMLDialogElement>("dialog[open][data-moved]")) placeAt(d);
  });
}
