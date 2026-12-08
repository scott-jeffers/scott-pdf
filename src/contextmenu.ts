// A small right-click menu: keyboard-navigable, closes on outside click,
// scroll, Escape or window blur. One menu at a time.

export interface MenuItem {
  label: string;
  /** Shown on the right, e.g. a shortcut. */
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  run(): void | Promise<void>;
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
  const buttons: HTMLButtonElement[] = [];
  for (const entry of items) {
    if (entry === "-") {
      const sep = document.createElement("div");
      sep.className = "context-sep";
      sep.setAttribute("role", "separator");
      menu.append(sep);
      continue;
    }
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.className = entry.danger ? "danger" : "";
    b.disabled = !!entry.disabled;
    const text = document.createElement("span");
    text.textContent = entry.label;
    b.append(text);
    if (entry.hint) {
      const hint = document.createElement("small");
      hint.textContent = entry.hint;
      b.append(hint);
    }
    b.addEventListener("click", () => {
      close();
      void Promise.resolve(entry.run()).catch((err) => console.error(err));
    });
    menu.append(b);
    buttons.push(b);
  }
  // Inside an open dialog the menu must be in the dialog too, or it sits under it.
  (document.querySelector<HTMLDialogElement>("dialog[open]") ?? document.body).append(menu);

  // Keep the menu on screen.
  const r = menu.getBoundingClientRect();
  const left = Math.max(4, Math.min(x, innerWidth - r.width - 4));
  const top = y + r.height > innerHeight - 4 ? Math.max(4, y - r.height) : y;
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  const previous = document.activeElement as HTMLElement | null;
  const enabled = () => buttons.filter((b) => !b.disabled);
  enabled()[0]?.focus({ preventScroll: true });

  const onKey = (e: KeyboardEvent) => {
    const list = enabled();
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      previous?.focus({ preventScroll: true });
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
  const onDown = (e: Event) => {
    if (!menu.contains(e.target as Node)) close();
  };
  const onScroll = (e: Event) => {
    if (!menu.contains(e.target as Node)) close();
  };
  const close = () => {
    if (current?.el !== menu) return;
    current = null;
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
