// ScottPDF as an installed app: the Install button, updates the person
// chooses (with their work saved and reopened), permanent storage, and the
// version / What's new screen.

import { registerSW } from "virtual:pwa-register";
import { RELEASES } from "./changelog";

export const VERSION = __APP_VERSION__;

export interface AppHost {
  toast(message: string): void;
  /** Save the open document's work to this browser; false if it can't be kept (e.g. Remember is off). */
  keepWork(): Promise<boolean>;
  /** Documents open now (ids in recent files) and which one is showing. */
  openDocuments(): { ids: string[]; current: string | null };
  /** Reopen documents after an update. */
  reopen(ids: string[], current: string | null): Promise<void>;
  confirm(title: string, text: string, ok: string): Promise<boolean>;
  /** The page is about to reload on purpose (work already kept): don't warn about leaving. */
  allowReload(): void;
  /** A document is open on screen. */
  hasOpenDocument(): boolean;
  /** The open work can be kept without asking (autosave on, or nothing unsaved). */
  canKeepWorkQuietly(): boolean;
}

// ---- Install ---------------------------------------------------------------------

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let installPrompt: InstallPrompt | null = null;
const installListeners = new Set<() => void>();

export function isInstalled(): boolean {
  return matchMedia("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
}

/** How this browser installs web apps, for when there's no install prompt to show. */
export function installHelp(): string {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua)) return "In Safari, tap the Share button, then “Add to Home Screen”.";
  if (/Android/.test(ua)) return "In Chrome, open the ⋮ menu and choose “Install app” (or “Add to Home screen”).";
  if (/Edg\//.test(ua)) return "In Edge, open the … menu, then Apps › “Install ScottPDF”.";
  if (/Chrome\//.test(ua)) return "In Chrome, click the install icon at the right of the address bar, or open the ⋮ menu › “Cast, save and share” › “Install page as app”.";
  if (/Firefox\//.test(ua)) return "Firefox doesn't install web apps. ScottPDF works fully in this tab (and offline once loaded), or open scottpdf.com in Chrome or Edge to install it.";
  if (/Safari\//.test(ua)) return "In Safari on a Mac (macOS 14 or later), choose File › “Add to Dock”.";
  return "Open scottpdf.com in Chrome or Edge to install it as an app.";
}

/** Show the install dialog: the browser's own prompt when it offers one, else instructions. */
export async function install(host: AppHost): Promise<void> {
  if (isInstalled()) {
    host.toast("ScottPDF is already installed. You're using the app now.");
    return;
  }
  if (installPrompt) {
    const p = installPrompt;
    installPrompt = null;
    await p.prompt();
    const { outcome } = await p.userChoice;
    if (outcome === "accepted") host.toast("Installed. Open ScottPDF from your Start menu, Dock or app list, or open PDFs with it.");
    installListeners.forEach((f) => f());
    return;
  }
  await host.confirm(
    "Install ScottPDF",
    `${installHelp()}\n\nIt's the same app as this page: no installer, no admin rights, works offline, and your recent files and work are shared.`,
    "OK",
  );
}

/** Call `fn` when the browser starts or stops offering to install. */
export function onInstallAvailability(fn: (available: boolean) => void): void {
  const run = () => fn(!isInstalled());
  installListeners.add(run);
  run();
}

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPrompt = e as InstallPrompt;
  installListeners.forEach((f) => f());
});
window.addEventListener("appinstalled", () => {
  installPrompt = null;
  installListeners.forEach((f) => f());
});

// ---- Updates ---------------------------------------------------------------------

const RESTORE = "scottpdf.afterUpdate";
let applyUpdate: ((reload?: boolean) => Promise<void>) | null = null;

/**
 * Watch for new versions. When one is ready, `onReady` shows the Update button;
 * nothing changes until the person presses it.
 */
let updateWaiting = false;

/**
 * Keep the app up to date without getting in the way. A new version is
 * switched to automatically at a moment that can't disturb work: straight
 * away if no document is open (e.g. at launch), when the person goes back to
 * the start screen, or while ScottPDF is in the background (its work saved
 * and reopened). Until then, `onReady` shows an Update button for anyone who
 * wants it sooner.
 */
export function watchForUpdates(host: AppHost, onReady: () => void): void {
  let lastCheck = Date.now();
  applyUpdate = registerSW({
    immediate: true,
    onNeedRefresh() {
      updateWaiting = true;
      if (!host.hasOpenDocument()) void updateNow(host, true);
      else onReady();
    },
    onOfflineReady() {
      host.toast("ScottPDF is ready to work offline.");
    },
    onRegisteredSW(_url, reg) {
      if (!reg) return;
      const check = () => {
        lastCheck = Date.now();
        void reg.update().catch(() => {});
      };
      // Look for a new version every hour, and when coming back to the app after a while.
      setInterval(check, 60 * 60 * 1000);
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && Date.now() - lastCheck > 10 * 60 * 1000) check();
      });
    },
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && updateWaiting && host.canKeepWorkQuietly()) void updateNow(host, true);
  });
}

/** Call when nothing is open (e.g. back at the start screen): a waiting update is applied then. */
export function updateIfIdle(host: AppHost): void {
  if (updateWaiting && !host.hasOpenDocument()) void updateNow(host, true);
}

/** Save everything, switch to the new version, and come back to the same documents. */
export async function updateNow(host: AppHost, quiet = false): Promise<void> {
  if (!applyUpdate) return;
  const kept = await host.keepWork();
  if (!kept && quiet) return; // never drop unsaved work without asking
  if (!kept && !(await host.confirm("Update now?", "This document has changes that can't be kept through the update (Remember recent files is off). Save it first, or update and lose the unsaved changes.", "Update anyway"))) return;
  const { ids, current } = host.openDocuments();
  try {
    sessionStorage.setItem(RESTORE, JSON.stringify({ ids: kept ? ids : ids.filter((i) => i !== current), current: kept ? current : null, from: VERSION }));
  } catch {
    /* private mode: reopen from Recent instead */
  }
  host.allowReload();
  // The new version reloads the page when it takes over; if a browser doesn't
  // signal that, reload anyway.
  navigator.serviceWorker?.addEventListener("controllerchange", () => location.reload(), { once: true });
  setTimeout(() => location.reload(), 4000);
  updateWaiting = false;
  await applyUpdate(true);
}

/** After an update: reopen the documents and say what changed. */
export async function afterStart(host: AppHost): Promise<void> {
  let restore: { ids: string[]; current: string | null; from: string } | null = null;
  try {
    restore = JSON.parse(sessionStorage.getItem(RESTORE) ?? "null");
    sessionStorage.removeItem(RESTORE);
  } catch {
    restore = null;
  }
  const last = localStorage.getItem("scottpdf.version");
  try {
    localStorage.setItem("scottpdf.version", VERSION);
  } catch {
    /* storage unavailable */
  }
  if (restore?.ids.length) await host.reopen(restore.ids, restore.current);
  if (last && last !== VERSION) host.toast(`Updated to ScottPDF ${VERSION}${restore?.current ? ". Your work is right where you left it" : ""}. See What's new in Help.`);
}

// ---- Storage -----------------------------------------------------------------------

/**
 * Ask the browser to keep ScottPDF's storage (recent files, autosaved work)
 * even when the disk is low. Chrome and Edge grant it quietly for installed or
 * regularly used apps; Firefox may ask.
 */
export async function keepStorage(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

// ---- What's new ------------------------------------------------------------------------

export function whatsNewHtml(): string {
  const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
  return RELEASES.map(
    (r) => `<h3>${esc(r.version)} <small>${esc(r.date)}</small></h3><ul>${r.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`,
  ).join("");
}
