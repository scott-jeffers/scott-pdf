// Recent files and autosave, kept in this browser's own storage (IndexedDB).
// Nothing here leaves the device.

import type { HistoryEntry } from "./engine/protocol";

export interface StoredDoc {
  id: string;
  name: string;
  updated: number;
  pages: number;
  size: number;
  /** Small JPEG of the first page, as a data URL. */
  thumb: string;
  /**
   * With `log`: the file as opened, and the edits are replayed onto it
   * (which also brings back undo/redo). Without (older saves): the document
   * with its edits.
   */
  data: ArrayBuffer;
  log?: HistoryEntry[];
  /** How many logged edits are applied (the rest can be redone). */
  pos?: number;
  savedLog?: number | null;
  /** Storage format: 1 = whole PDF, 2 = original file + edit log. */
  format?: number;
  /** Unsaved changes at the time of the autosave. */
  dirty: boolean;
  /** Where Save writes (Chrome/Edge), if known. */
  handle?: unknown;
}

/** The newest stored-work format this version writes and reads. */
export const FORMAT = 2;

const DB = "scottpdf";
const STORE = "docs";
const KEEP = 12;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req.result);
    t.onerror = () => reject(t.error);
  });
}

export function enabled(): boolean {
  try {
    return localStorage.getItem("scottpdf.remember") !== "off";
  } catch {
    return false;
  }
}

export function setEnabled(on: boolean): void {
  try {
    localStorage.setItem("scottpdf.remember", on ? "on" : "off");
  } catch {
    /* storage unavailable */
  }
  if (!on) void clearAll();
}

export async function list(): Promise<Omit<StoredDoc, "data">[]> {
  if (!enabled()) return [];
  try {
    const all = await tx("readonly", (s) => s.getAll() as IDBRequest<StoredDoc[]>);
    return all.sort((a, b) => b.updated - a.updated).map(({ data: _data, ...rest }) => rest);
  } catch {
    return [];
  }
}

export async function get(id: string): Promise<StoredDoc | undefined> {
  try {
    return await tx("readonly", (s) => s.get(id) as IDBRequest<StoredDoc | undefined>);
  } catch {
    return undefined;
  }
}

export async function put(doc: StoredDoc): Promise<void> {
  if (!enabled()) return;
  try {
    await tx("readwrite", (s) => s.put(doc));
    const all = await list();
    for (const old of all.slice(KEEP)) await remove(old.id);
  } catch (err) {
    // Usually storage is full; recent files are a convenience, so carry on.
    console.warn("Couldn't store recent file", err);
  }
}

export async function remove(id: string): Promise<void> {
  try {
    await tx("readwrite", (s) => s.delete(id));
  } catch {
    /* ignore */
  }
}

export async function clearAll(): Promise<void> {
  try {
    await tx("readwrite", (s) => s.clear());
  } catch {
    /* ignore */
  }
}

export function newId(): string {
  return crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function ago(t: number): string {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString();
}
