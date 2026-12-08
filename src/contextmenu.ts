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
  document.body.append(menu);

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
    if (e.shiftKey) return;
    if (performance.now() - lastLongPress < 700) {
      e.preventDefault();
      return;
    }
    if (open(e.target as HTMLElement, e.clientX, e.clientY)) e.preventDefault();
  });

  let press: { id: number; x: number; y: number; timer: number } | null = null;
  const cancel = () => {
    if (press) clearTimeout(press.timer);
    press = null;
  };
  root.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch") return;
    cancel();
    const target = e.target as HTMLElement;
    const { clientX: x, clientY: y } = e;
    press = {
      id: e.pointerId,
      x,
      y,
      timer: window.setTimeout(() => {
        press = null;
        // Leave long-presses on page text to the browser's text selection.
        if (target.closest(".text-layer") && !target.closest(".annot-box")) return;
        open(target, x, y, true);
      }, 550),
    };
  });
  root.addEventListener("pointermove", (e) => {
    if (press && e.pointerId === press.id && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) cancel();
  });
  root.addEventListener("pointerup", cancel);
  root.addEventListener("pointercancel", cancel);
}
