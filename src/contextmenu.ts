// A small right-click menu: keyboard-navigable, closes on outside click,
// scroll, Escape or window blur. One menu at a time. An item can open a
// submenu (on hover, click, or the right arrow key).

export interface MenuItem {
  label: string;
  /** Shown on the right, e.g. a shortcut. */
  hint?: string;
  /** Shown on the right in plain text, e.g. the current choice of a submenu. */
  value?: string;
  /** A colour square before the label (a CSS colour); null draws an empty, dashed one. */
  swatch?: string | null;
  /** A check column before the label: true ticks it, false leaves it blank. */
  checked?: boolean;
  /** A small icon before the label. */
  icon?: "plus";
  danger?: boolean;
  disabled?: boolean;
  /** Items opened to the side of this one; it has no action of its own. */
  submenu?: MenuEntry[];
  run?(): void | Promise<void>;
}

export type MenuEntry = MenuItem | "-";

let current: { el: HTMLElement; close(): void } | null = null;

export function closeMenu(): void {
  current?.close();
}

export function showMenu(x: number, y: number, entries: MenuEntry[], label = "Actions"): void {
  closeMenu();
  const items = entries.filter((e, i, a) => e !== "-" || (i > 0 && i < a.length - 1 && a[i - 1] !== "-"));
  if (!items.some((e) => e !== "-")) return;

  const menu = document.createElement("div");
  menu.className = "context-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", label);
  const buttons = fill(menu, items);
  // Inside an open dialog the menu must be in the dialog too, or it sits under it.
  const host = document.querySelector<HTMLDialogElement>("dialog[open]") ?? document.body;
  host.append(menu);

  // Keep the menu on screen.
  const r = menu.getBoundingClientRect();
  const left = Math.max(4, Math.min(x, innerWidth - r.width - 4));
  const top = y + r.height > innerHeight - 4 ? Math.max(4, y - r.height) : y;
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  const previous = document.activeElement as HTMLElement | null;
  const enabled = (list: HTMLButtonElement[]) => list.filter((b) => !b.disabled);
  enabled(buttons)[0]?.focus({ preventScroll: true });

  // The open submenu, if any, and the item it hangs from.
  let sub: { el: HTMLElement; buttons: HTMLButtonElement[]; from: HTMLButtonElement } | null = null;
  const closeSub = () => {
    if (!sub) return;
    sub.from.setAttribute("aria-expanded", "false");
    sub.from.classList.remove("open");
    sub.el.remove();
    sub = null;
  };
  const openSub = (b: HTMLButtonElement, entries: MenuEntry[], focus: boolean) => {
    if (sub?.from === b) {
      if (focus) enabled(sub.buttons)[0]?.focus({ preventScroll: true });
      return;
    }
    closeSub();
    const el = document.createElement("div");
    el.className = "context-menu context-submenu";
    el.setAttribute("role", "menu");
    el.setAttribute("aria-label", b.dataset.label ?? "");
    const list = fill(el, entries);
    host.append(el);
    // Beside the item, on whichever side has room; level with it, kept on screen.
    const br = b.getBoundingClientRect();
    const mr = menu.getBoundingClientRect();
    const sr = el.getBoundingClientRect();
    const right = mr.right - 2;
    const sx = right + sr.width <= innerWidth - 4 ? right : Math.max(4, mr.left - sr.width + 2);
    const sy = Math.max(4, Math.min(br.top - 5, innerHeight - sr.height - 4));
    el.style.left = `${sx}px`;
    el.style.top = `${sy}px`;
    b.setAttribute("aria-expanded", "true");
    b.classList.add("open");
    sub = { el, buttons: list, from: b };
    if (focus) enabled(list)[0]?.focus({ preventScroll: true });
  };

  /** Fill a menu with its entries' buttons, and wire them up. */
  function fill(el: HTMLElement, entries: MenuEntry[]): HTMLButtonElement[] {
    const out: HTMLButtonElement[] = [];
    for (const entry of entries) {
      if (entry === "-") {
        const sep = document.createElement("div");
        sep.className = "context-sep";
        sep.setAttribute("role", "separator");
        el.append(sep);
        continue;
      }
      const b = itemButton(entry);
      const inSub = el !== menu;
      if (entry.submenu) {
        const kids = entry.submenu;
        b.addEventListener("click", () => openSub(b, kids, true));
        b.addEventListener("pointerenter", (e) => {
          if (e.pointerType !== "touch" && !b.disabled) openSub(b, kids, false);
        });
      } else {
        b.addEventListener("click", () => {
          close();
          if (entry.run) void Promise.resolve(entry.run()).catch((err) => console.error(err));
        });
        // Pointing at another item of the main menu puts its submenu away.
        if (!inSub) b.addEventListener("pointerenter", (e) => e.pointerType !== "touch" && closeSub());
      }
      // The item pointed at is the one the arrow keys go on from.
      b.addEventListener("pointerenter", (e) => e.pointerType !== "touch" && !b.disabled && b.focus({ preventScroll: true }));
      el.append(b);
      out.push(b);
    }
    return out;
  }

  const onKey = (e: KeyboardEvent) => {
    const inSub = !!sub && sub.el.contains(document.activeElement);
    const list = enabled(inSub ? sub!.buttons : buttons);
    const at = document.activeElement as HTMLButtonElement;
    const i = list.indexOf(at);
    if (e.key === "Escape" || (e.key === "ArrowLeft" && inSub)) {
      e.preventDefault();
      e.stopPropagation();
      if (inSub) {
        const from = sub!.from;
        closeSub();
        from.focus({ preventScroll: true });
        return;
      }
      close();
      previous?.focus({ preventScroll: true });
    } else if (e.key === "ArrowRight" && !inSub && at?.getAttribute("aria-haspopup") === "menu") {
      e.preventDefault();
      at.click();
    } else if (e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey)) {
      e.preventDefault();
      list[(i + 1) % list.length]?.focus();
    } else if (e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey)) {
      e.preventDefault();
      list[(i - 1 + list.length) % list.length]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      list[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      list[list.length - 1]?.focus();
    }
  };
  const inside = (t: EventTarget | null) => menu.contains(t as Node) || !!sub?.el.contains(t as Node);
  const onDown = (e: Event) => {
    if (!inside(e.target)) close();
  };
  const onScroll = (e: Event) => {
    if (!inside(e.target)) close();
  };
  const close = () => {
    if (current?.el !== menu) return;
    current = null;
    closeSub();
    menu.remove();
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("blur", close);
    window.removeEventListener("resize", close);
  };
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("scroll", onScroll, true);
  window.addEventListener("blur", close);
  window.addEventListener("resize", close);
  current = { el: menu, close };
}

const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const CHEVRON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
const PLUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';

/** One menu item's button: [check] [swatch or icon] label … hint, value or ▸. */
function itemButton(entry: MenuItem): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = entry.danger ? "danger" : "";
  b.disabled = !!entry.disabled;
  b.dataset.label = entry.label;
  if (entry.checked !== undefined) {
    b.setAttribute("role", "menuitemradio");
    b.setAttribute("aria-checked", String(entry.checked));
  } else b.setAttribute("role", "menuitem");
  if (entry.submenu) {
    b.setAttribute("aria-haspopup", "menu");
    b.setAttribute("aria-expanded", "false");
  }
  const main = document.createElement("span");
  main.className = "ctx-main";
  if (entry.checked !== undefined) {
    const c = document.createElement("i");
    c.className = "ctx-check";
    if (entry.checked) c.innerHTML = CHECK;
    main.append(c);
  }
  if (entry.swatch !== undefined) {
    const sw = document.createElement("i");
    sw.className = "ctx-swatch" + (entry.swatch === null ? " empty" : "");
    if (entry.swatch) sw.style.background = entry.swatch;
    main.append(sw);
  } else if (entry.icon === "plus") {
    const ic = document.createElement("i");
    ic.className = "ctx-icon";
    ic.innerHTML = PLUS;
    main.append(ic);
  }
  const text = document.createElement("span");
  text.textContent = entry.label;
  main.append(text);
  b.append(main);
  if (entry.hint || entry.value || entry.submenu) {
    const side = document.createElement("small");
    side.className = entry.value ? "ctx-value" : "";
    const t = document.createElement("span");
    t.textContent = entry.hint ?? entry.value ?? "";
    side.append(t);
    if (entry.submenu) side.insertAdjacentHTML("beforeend", CHEVRON);
    b.append(side);
  }
  return b;
}

/**
 * Open menus on right-click, and on a long press for touch screens (iOS has
 * no contextmenu event). `build` returns null to leave the browser's own menu.
 * Shift + right-click always shows the browser's menu.
 */
export function installContextMenu(root: HTMLElement, build: (target: HTMLElement, x: number, y: number) => MenuEntry[] | null, label?: (target: HTMLElement) => string): void {
  /** When a long press last opened a menu (its contextmenu event follows on Android). */
  let lastLongPress = 0;
  const open = (target: HTMLElement, x: number, y: number, longPress = false): boolean => {
    const entries = build(target, x, y);
    if (!entries) return false;
    if (longPress) lastLongPress = performance.now();
    showMenu(x, y, entries, label?.(target));
    return true;
  };
  root.addEventListener("contextmenu", (e) => {
    // Right-click is always the app's own menu, never the browser's.
    e.preventDefault();
    if (performance.now() - lastLongPress < 700) return;
    const target = e.target as HTMLElement;
    if (open(target, e.clientX, e.clientY)) return;
    // Typing boxes get cut, copy and paste.
    const field = editableAt(target);
    if (field) showMenu(e.clientX, e.clientY, editMenu(field), "Edit");
  });

  /*
   * Touch: press and hold, then let go, for the menu (the same everywhere: pages,
   * markups, tabs, tools, fields). Moving the finger before letting go cancels it,
   * so holding then dragging moves things instead. A short buzz says it's ready.
   */
  let press: { id: number; x: number; y: number; timer: number; armed: boolean; target: HTMLElement; mark: HTMLElement | null } | null = null;
  const cancel = () => {
    if (!press) return;
    clearTimeout(press.timer);
    press.mark?.classList.remove("press-armed");
    press = null;
  };
  root.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch") return;
    // A second finger means pinch or pan.
    if (press) return cancel();
    const target = e.target as HTMLElement;
    // Long-presses on page text are the browser's text selection; Organize has its own.
    if ((target.closest(".text-layer span") && !target.closest(".annot-box")) || target.closest(".org-card")) return;
    const p = { id: e.pointerId, x: e.clientX, y: e.clientY, timer: 0, armed: false, target, mark: null as HTMLElement | null };
    p.timer = window.setTimeout(() => {
      p.armed = true;
      p.mark = target.closest<HTMLElement>(".annot-box, .doc-tab, .thumb, .ff-frame, .viewport-tag, .space-tag, button, .menu-item, .page") ?? null;
      p.mark?.classList.add("press-armed");
      navigator.vibrate?.(8);
    }, 450);
    press = p;
  });
  root.addEventListener("pointermove", (e) => {
    if (press && e.pointerId === press.id && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) cancel();
  });
  root.addEventListener("pointerup", (e) => {
    const p = press;
    if (!p || e.pointerId !== p.id) return;
    cancel();
    if (!p.armed) return;
    if (open(p.target, p.x, p.y, true)) {
      // The tap that ends the hold isn't a click on what's underneath.
      const swallow = (c: Event) => {
        c.stopPropagation();
        c.preventDefault();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 500);
    }
  });
  root.addEventListener("pointercancel", cancel);
}

type Editable = HTMLInputElement | HTMLTextAreaElement;

function editableAt(t: HTMLElement): Editable | null {
  const el = t.closest<HTMLElement>("input, textarea");
  if (el instanceof HTMLTextAreaElement) return el;
  if (el instanceof HTMLInputElement && /^(text|search|email|url|tel|password|number|)$/.test(el.type)) return el;
  return null;
}

/** Cut, copy, paste and select all for a text box (undoable with Ctrl+Z). */
function editMenu(el: Editable): MenuEntry[] {
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? 0;
  const picked = el.value.slice(start, end);
  const secret = el instanceof HTMLInputElement && el.type === "password";
  const ro = el.readOnly || el.disabled;
  const restore = () => {
    el.focus();
    el.setSelectionRange?.(start, end);
  };
  return [
    {
      label: "Cut",
      hint: "Ctrl+X",
      disabled: !picked || ro || secret,
      run: async () => {
        await navigator.clipboard.writeText(picked).catch(() => {});
        restore();
        document.execCommand("delete");
      },
    },
    { label: "Copy", hint: "Ctrl+C", disabled: !picked || secret, run: () => navigator.clipboard.writeText(picked).catch(() => {}) },
    {
      label: "Paste",
      hint: "Ctrl+V",
      disabled: ro,
      run: async () => {
        let text: string | null = null;
        try {
          text = await navigator.clipboard.readText();
        } catch {
          text = null;
        }
        restore();
        if (text === null) return;
        if (!document.execCommand("insertText", false, text)) {
          el.setRangeText(text, start, end, "end");
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }
      },
    },
    "-",
    {
      label: "Select all",
      hint: "Ctrl+A",
      disabled: !el.value,
      run: () => {
        el.focus();
        el.select();
      },
    },
  ];
}
