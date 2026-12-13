// The Markup bar, grouped: each family of tools is one button showing the tool
// used last (click to use it again) and a ▾ menu listing the whole family with
// names. The original tool buttons move into those menus, so everything wired to
// them keeps working. Keeps the bar to one row on laptops and phones.

export interface Family {
  id: string;
  label: string;
  tools: string[];
  /** Other controls (by element id) that belong in the menu, after the tools. */
  extras?: string[];
}

export const FAMILIES: Family[] = [
  { id: "edit", label: "Edit page", tools: ["edit-text", "add-text", "edit-image", "snapshot", "redact"] },
  { id: "textmark", label: "Highlight", tools: ["highlighter", "highlight", "underline", "strikeout", "squiggly"] },
  { id: "comment", label: "Comment", tools: ["note", "text", "callout", "link", "legend"] },
  { id: "draw", label: "Draw", tools: ["line", "arrow", "rect", "ellipse", "polygon", "polyline", "cloud", "ink"] },
  { id: "stamp", label: "Stamp & sign", tools: ["stamp", "sign", "initials", "seal"] },
  { id: "forms", label: "Form fields", tools: ["field-text", "field-check", "field-radio", "field-combo", "field-date", "field-list", "field-sig", "field-button"] },
  {
    id: "measure",
    label: "Measure",
    tools: ["m-distance", "m-perimeter", "m-area", "m-count", "m-angle", "m-radius", "m-diameter", "m-arc", "m-volume", "m-cutout", "m-fill", "m-space", "m-viewport", "m-scale"],
    extras: ["scale-btn", "labels-btn"],
  },
];

const KEY = "scottpdf.toolFamilies";

/** A tool's name for menus: its tooltip without the how-to in brackets. */
const nameOf = (b: HTMLElement) => (b.getAttribute("aria-label") ?? b.title ?? "").replace(/\s*\(.*\)\s*$/, "");

let openMenu: { menu: HTMLElement; more: HTMLElement } | null = null;

function closeMenus(): void {
  if (!openMenu) return;
  openMenu.menu.hidden = true;
  openMenu.more.setAttribute("aria-expanded", "false");
  openMenu = null;
}

/**
 * Group the bar's tool buttons into families. `pick` selects a tool. Returns a
 * function to call whenever the active tool changes.
 */
export function groupTools(bar: HTMLElement, pick: (tool: string) => void): (tool: string) => void {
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
  const select = bar.querySelector<HTMLElement>('[data-tool="select"]');

  let anchor: Element | null = select;
  for (const fam of FAMILIES) {
    const buttons = fam.tools.map((t) => bar.querySelector<HTMLElement>(`.tool-btn[data-tool="${t}"]`)).filter((b): b is HTMLElement => !!b);
    if (!buttons.length) continue;
    const wrap = document.createElement("div");
    wrap.className = "tool-family";
    wrap.dataset.family = fam.id;
    const main = document.createElement("button");
    main.type = "button";
    main.className = "icon-btn family-main";
    main.setAttribute("aria-pressed", "false");
    const more = document.createElement("button");
    more.type = "button";
    more.className = "family-more";
    more.setAttribute("aria-haspopup", "menu");
    more.setAttribute("aria-expanded", "false");
    more.setAttribute("aria-label", `More ${fam.label.toLowerCase()} tools`);
    more.title = `${fam.label} tools`;
    more.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>';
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
      main.innerHTML = b.querySelector("svg")?.outerHTML ?? "";
      const name = nameOf(b);
      main.title = `${name} · click again or ▾ for all ${fam.label.toLowerCase()} tools`;
      main.setAttribute("aria-label", name);
      main.dataset.tool = b.dataset.tool;
    };
    showCurrent();
    const toggleMenu = (e: Event) => {
      e.stopPropagation();
      const wasOpen = openMenu?.menu === menu;
      closeMenus();
      if (wasOpen) return;
      menu.hidden = false;
      more.setAttribute("aria-expanded", "true");
      openMenu = { menu, more };
      // Below the family, kept on screen (phones too).
      const r = wrap.getBoundingClientRect();
      const w = menu.offsetWidth;
      menu.style.left = `${Math.max(6, Math.min(r.left, innerWidth - w - 6))}px`;
      menu.style.top = `${r.bottom + 4}px`;
      // Never past the bottom of the screen (the list scrolls instead).
      menu.style.maxHeight = `${Math.max(160, innerHeight - r.bottom - 12)}px`;
      menu.querySelector<HTMLElement>('[aria-checked="true"], .tool-item')?.focus();
    };
    // Click: use the family's tool. Click again while it's in use (or ▾): the whole family.
    main.addEventListener("click", (e) => {
      if (main.getAttribute("aria-pressed") === "true") return toggleMenu(e);
      closeMenus();
      pick(current().dataset.tool!);
    });
    more.addEventListener("click", toggleMenu);
    menu.addEventListener("keydown", (e) => {
      const items = Array.from(menu.querySelectorAll<HTMLElement>(".tool-item"));
      const i = items.indexOf(document.activeElement as HTMLElement);
      if (e.key === "Escape") {
        closeMenus();
        more.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
      }
    });
    wrap.append(main, more);
    document.body.append(menu);
    anchor?.after(wrap);
    anchor = wrap;
    families.push({ fam, main, menu, wrap });
    (wrap as HTMLElement & { refresh?: () => void }).refresh = showCurrent;
  }
  // The snap switch sits right after the families.
  const snap = bar.querySelector("#snap-btn");
  if (snap && anchor) anchor.after(snap);
  const sep = document.createElement("span");
  sep.className = "org-sep";
  (snap ?? anchor)?.after(sep);

  document.addEventListener("pointerdown", (e) => {
    // Any other ▾ (the Tool Chest's, Snap's) opens its own menu, so this one closes.
    const t = e.target as HTMLElement;
    if (openMenu && !t.closest(".tool-menu") && !openMenu.more.contains(t)) closeMenus();
  });
  window.addEventListener("resize", closeMenus);
  bar.addEventListener("scroll", closeMenus);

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
