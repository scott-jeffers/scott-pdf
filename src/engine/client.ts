// Typed access to the engine worker from the UI thread.
//
// Calls run one at a time in the worker. Page renders go through a queue
// that the viewer can reorder and cancel, so the pages on screen are always
// drawn first and pages scrolled past are never drawn at all.

import type { CallName, EngineCalls, Request, Response } from "./protocol";

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

/** `bitmap`: hand back an ImageBitmap where the browser can make one in the worker. `cache`: remember the page's own drawing, so redrawing it after a markup changes is quick. */
type RenderOptions = { bitmap?: boolean; cache?: boolean; skip?: number[] };

interface RenderJob {
  key: string;
  page: number;
  scale: number;
  priority: number;
  clip?: { x: number; y: number; width: number; height: number };
  opts: RenderOptions;
  resolve: (r: EngineCalls["render"]["result"]) => void;
  reject: (e: Error) => void;
}

export class RenderCancelled extends Error {
  constructor() {
    super("Render cancelled");
  }
}

export class Engine {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private ready: Promise<void>;
  private renderQueue: RenderJob[] = [];
  private renderBusy = false;

  constructor() {
    this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    this.ready = new Promise((resolve, reject) => {
      const onFirst = (e: MessageEvent) => {
        if (e.data && e.data.ready) {
          this.worker.removeEventListener("message", onFirst);
          resolve();
        }
      };
      this.worker.addEventListener("message", onFirst);
      this.worker.addEventListener("error", (e) => reject(new Error(e.message || "The PDF engine failed to load.")));
    });
    this.worker.addEventListener("message", (e: MessageEvent<Response>) => {
      const msg = e.data;
      if (!msg || typeof msg.id !== "number") return;
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error));
    });
  }

  /** Stop the engine (used for one-off engines such as batch processing). */
  terminate(): void {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error("Engine stopped"));
    this.pending.clear();
  }

  whenReady(): Promise<void> {
    return this.ready;
  }

  async call<K extends CallName>(call: K, args: EngineCalls[K]["args"], transfer: Transferable[] = []): Promise<EngineCalls[K]["result"]> {
    await this.ready;
    const id = this.nextId++;
    const request: Request<K> = { id, call, args };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage(request, transfer);
    });
  }

  /**
   * Ask for a page bitmap. A second request with the same key replaces the
   * first. Lower priority numbers are drawn first.
   */
  requestRender(key: string, page: number, scale: number, priority: number, clip?: RenderJob["clip"], opts: RenderOptions = {}): Promise<EngineCalls["render"]["result"]> {
    this.cancelRender(key);
    return new Promise((resolve, reject) => {
      this.renderQueue.push({ key, page, scale, priority, clip, opts, resolve, reject });
      void this.pump();
    });
  }

  /**
   * Resolves once no page is waiting to be drawn. Work that can wait (lists, autosave)
   * goes after the page redraws, so a new markup shows as soon as it can.
   */
  async idle(): Promise<void> {
    while (this.renderBusy || this.renderQueue.length) await new Promise<void>((r) => this.idlers.push(r));
  }
  private idlers: (() => void)[] = [];

  cancelRender(key: string): void {
    const i = this.renderQueue.findIndex((j) => j.key === key);
    if (i >= 0) this.renderQueue.splice(i, 1)[0].reject(new RenderCancelled());
  }

  cancelAllRenders(): void {
    for (const job of this.renderQueue.splice(0)) job.reject(new RenderCancelled());
  }

  private async pump(): Promise<void> {
    if (this.renderBusy) return;
    this.renderBusy = true;
    try {
      while (this.renderQueue.length) {
        this.renderQueue.sort((a, b) => a.priority - b.priority);
        const job = this.renderQueue.shift()!;
        try {
          job.resolve(await this.call("render", { page: job.page, scale: job.scale, clip: job.clip, ...job.opts }));
        } catch (err) {
          job.reject(err as Error);
        }
      }
    } finally {
      this.renderBusy = false;
      for (const r of this.idlers.splice(0)) r();
    }
  }
}
