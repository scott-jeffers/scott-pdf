// The tool rail: markup tools are always on screen, down the left (along the
// bottom on phones). Each family of tools is one labelled button showing the
// tool used last; clicking it picks that tool and opens a flyout naming every
// tool in the family. The original tool buttons move into those flyouts, so
// everything wired to them keeps working. The bar along the top (the Markup
// bar) keeps only the settings for the tool in hand.

export interface Family {
  id: string;
  label: string;
  /** The word under the family's button on the rail. */
  short: string;
  tools: string[];
  /** Other controls (by element id) that belong in the menu, after the tools. */
  extras?: string[];
}

export const FAMILIES: Family[] = [
  { id: "comment", label: "Comment", short: "Comment", tools: ["note", "text", "callout", "link", "legend"] },
  { id: "textmark", label: "Highlight", short: "Highlight", tools: ["highlighter", "highlight", "underline", "strikeout", "squiggly"] },
  { id: "draw", label: "Draw", short: "Draw", tools: ["line", "arrow", "rect", "ellipse", "polygon", "polyline", "cloud", "ink"] },
  {
    id: "measure",
    label: "Measure",
    short: "Measure",
    tools: ["m-distance", "m-perimeter", "m-area", "m-count", "m-angle", "m-radius", "m-diameter", "m-arc", "m-volume", "m-cutout", "m-fill", "m-space", "m-viewport", "m-scale"],
    extras: ["scale-btn", "labels-btn"],
  },
  { id: "stamp", label: "Stamp & sign", short: "Sign", tools: ["stamp", "sign", "initials", "seal"] },
  { id: "edit", label: "Edit page", short: "Edit", tools: ["edit-text", "add-text", "edit-image", "snapshot", "redact"] },
  { id: "forms", label: "Form fields", short: "Forms", tools: ["field-text", "field-check", "field-radio", "field-combo", "field-date", "field-list", "field-sig", "field-button"] },
];

const KEY = "scottpdf.toolFamilies";

/** A tool's name for menus: its tooltip without the how-to in brackets. */
const nameOf = (b: HTMLElement) => (b.getAttribute("aria-label") ?? b.title ?? "").replace(/\s*\(.*\)\s*$/, "");

/** A tool's name, e.g. "Measure area", from its button. */
export function toolName(tool: string): string {
  const b = document.querySelector<HTMLElement>(`.tool-btn[data-tool="${tool}"]`);
  return b ? nameOf(b) : "";
}

const phoneRail = () => matchMedia("(max-width: 720px)").matches;

/**
 * Put a family's flyout beside the rail button that opened it: to its right on
 * a computer, above it on a phone (where the rail runs along the bottom). Kept
 * on screen; the list scrolls if it can't fit.
 */
export function placeFlyout(menu: HTMLElement, r: DOMRect): void {
  menu.style.maxHeight = "";
  if (phoneRail()) {
    const w = menu.offsetWidth;
    menu.style.left = `${Math.max(6, Math.min(r.left, innerWidth - w - 6))}px`;
    menu.style.maxHeight = `${Math.max(160, r.top - 12)}px`;
    menu.style.top = `${Math.max(6, r.top - 6 - menu.offsetHeight)}px`;
    return;
  }
  menu.style.left = `${r.right + 6}px`;
  menu.style.maxHeight = `${Math.max(160, innerHeight - 12 - Math.min(r.top, innerHeight - 200))}px`;
  const h = menu.offsetHeight;
  menu.style.top = `${Math.max(6, Math.min(r.top, innerHeight - h - 6))}px`;
}

let openMenu: { menu: HTMLElement; more: HTMLElement } | null = null;

function closeMenus(): void {
  if (!openMenu) return;
  openMenu.menu.hidden = true;
  openMenu.more.setAttribute("aria-expanded", "false");
  openMenu = null;
}

/**
 * Group the bar's tool buttons into families on the rail. `pick` selects a tool.
 * Returns a function to call whenever the active tool changes.
 */
export function groupTools(bar: HTMLElement, rail: HTMLElement, pick: (tool: string) => void): (tool: string) => void {
  let last: Record<string, string> = {};
  try {
    last = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, string>;
  } catch {
    last = {};
  }
  // The freehand Highlighter is now the family's main tool (text highlight is still in its menu).
  try {
    if (!localStorage.getItem("scottpdf.highlighterFirst")) {
      if (last.textmark === "highlight") delete last.textmark;
      localStorage.setItem("scottpdf.highlighterFirst", "1");
    }
  } catch {
    /* storage unavailable */
  }
  const save = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(last));
    } catch {
      /* storage unavailable */
    }
  };
  const families: { fam: Family; main: HTMLButtonElement; menu: HTMLElement; wrap: HTMLElement }[] = [];
  // Old separators go; families bring their own spacing.
  for (const sep of Array.from(bar.querySelectorAll(":scope > .org-sep"))) sep.remove();
  // Select heads the rail, labelled like the families.
  const select = bar.querySelector<HTMLElement>('[data-tool="select"]');
  if (select) {
    select.classList.add("rail-btn");
    const word = document.createElement("span");
    word.className = "rail-label";
    word.textContent = "Select";
    select.append(word);
    rail.append(select);
  }

  let anchor: Element | null = select;
  for (const fam of FAMILIES) {
    const buttons = fam.tools.map((t) => bar.querySelector<HTMLElement>(`.tool-btn[data-tool="${t}"]`)).filter((b): b is HTMLElement => !!b);
    if (!buttons.length) continue;
    const wrap = document.createElement("div");
    wrap.className = "tool-family";
    wrap.dataset.family = fam.id;
    const main = document.createElement("button");
    main.type = "button";
    main.className = "icon-btn family-main rail-btn";
    main.setAttribute("aria-expanded", "false");
    main.setAttribute("aria-pressed", "false");
    const menu = document.createElement("div");
    menu.className = "tool-menu";
    menu.dataset.family = fam.id;
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", fam.label);
    menu.hidden = true;
    const head = document.createElement("div");
    head.className = "menu-heading";
    head.textContent = fam.label;
    menu.append(head);
    for (const b of buttons) {
      // Each tool becomes a named menu item (the button itself, so its wiring stays).
      b.classList.add("tool-item");
      b.setAttribute("role", "menuitemradio");
      if (!b.querySelector(".tool-name")) {
        const name = document.createElement("span");
        name.className = "tool-name";
        name.textContent = nameOf(b);
        b.append(name);
      }
      b.addEventListener("click", () => {
        last[fam.id] = b.dataset.tool!;
        save();
        closeMenus();
      });
      menu.append(b);
    }
    for (const id of fam.extras ?? []) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.classList.add("tool-item", "tool-action");
      if (!el.querySelector(".tool-name")) {
        const name = document.createElement("span");
        name.className = "tool-name";
        name.textContent = nameOf(el) || el.textContent?.trim() || "";
        el.replaceChildren(...Array.from(el.childNodes).filter((n) => n.nodeName.toLowerCase() === "svg"), name);
      }
      el.addEventListener("click", () => closeMenus());
      menu.append(el);
    }
    const current = () => buttons.find((b) => b.dataset.tool === last[fam.id]) ?? buttons[0];
    const showCurrent = () => {
      const b = current();
      main.innerHTML = (b.querySelector("svg")?.outerHTML ?? "") + `<span class="rail-label">${fam.short}</span>`;
      const name = nameOf(b);
      main.title = `${fam.label}: ${name} and the other ${fam.label.toLowerCase()} tools`;
      main.setAttribute("aria-label", `${fam.label}: ${name}`);
      main.setAttribute("aria-haspopup", "menu");
      main.dataset.tool = b.dataset.tool;
    };
    showCurrent();
    const toggleMenu = (e: Event) => {
      e.stopPropagation();
      const wasOpen = openMenu?.menu === menu;
      closeMenus();
      if (wasOpen) return;
      menu.hidden = false;
      main.setAttribute("aria-expanded", "true");
      openMenu = { menu, more: main };
      placeFlyout(menu, wrap.getBoundingClientRect());
      menu.querySelector<HTMLElement>('[aria-checked="true"], .tool-item')?.focus({ preventScroll: true });
    };
    // Click: use the family's tool (the one used last) and show the whole family beside it.
    // Click again: put the list away.
    main.addEventListener("click", (e) => {
      if (openMenu?.menu === menu) {
        e.stopPropagation();
        closeMenus();
        return;
      }
      if (main.getAttribute("aria-pressed") !== "true") pick(current().dataset.tool!);
      toggleMenu(e);
    });
    menu.addEventListener("keydown", (e) => {
      const items = Array.from(menu.querySelectorAll<HTMLElement>(".tool-item"));
      const i = items.indexOf(document.activeElement as HTMLElement);
      if (e.key === "Escape") {
        closeMenus();
        main.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
      }
    });
    wrap.append(main);
    document.body.append(menu);
    if (anchor) anchor.after(wrap);
    else rail.append(wrap);
    anchor = wrap;
    families.push({ fam, main, menu, wrap });
    (wrap as HTMLElement & { refresh?: () => void }).refresh = showCurrent;
  }
  // The bar starts with the tool in hand, then the snap switch, then that tool's settings.
  // (On phones main.ts moves the snap switch to the end of the rail.)
  const chip = bar.querySelector("#tool-chip");
  const snap = bar.querySelector("#snap-btn");
  if (snap && chip) chip.after(snap);
  const sep = document.createElement("span");
  sep.className = "org-sep";
  (snap ?? chip)?.after(sep);

  document.addEventListener("pointerdown", (e) => {
    // Anything else (another family, the Tool Chest, Snap's ▾) closes this one.
    const t = e.target as HTMLElement;
    if (openMenu && !t.closest(".tool-menu") && !openMenu.more.contains(t)) closeMenus();
  });
  window.addEventListener("resize", closeMenus);
  rail.addEventListener("scroll", closeMenus);

  return (tool: string) => {
    for (const { fam, main, menu, wrap } of families) {
      const inFamily = fam.tools.includes(tool);
      if (inFamily) {
        if (last[fam.id] !== tool) {
          last[fam.id] = tool;
          save();
        }
        (wrap as HTMLElement & { refresh?: () => void }).refresh?.();
      }
      main.setAttribute("aria-pressed", String(inFamily));
      for (const item of menu.querySelectorAll<HTMLElement>(".tool-btn")) item.setAttribute("aria-checked", String(item.dataset.tool === tool));
    }
  };
}
