// The Comments panel: every markup in the document as a list, with replies,
// review status, filtering and export (CSV, XFDF) and XFDF import.

import type { Engine } from "./engine/client";
import type { AnnotData, EditOp } from "./engine/protocol";
import { css, typeName, markupName } from "./annotate";
import { download, baseName } from "./util";
import { parseXfdf, toCsv, toXfdf } from "./xfdf";

export interface CommentsHost {
  edit(op: EditOp): Promise<unknown>;
  reveal(page: number, id: number): void;
  author(): string;
  setAuthor(name: string): void;
  fileName(): string;
  toast(msg: string): void;
  openList(): void;
}

const STATUSES = ["", "Accepted", "Rejected", "Cancelled", "Completed"];

export class CommentsPanel {
  private all: AnnotData[] = [];
  private timer = 0;
  private filterText = "";
  private filterType = "";
  private listEl: HTMLElement;
  private countEl: HTMLElement;

  constructor(
    private engine: Engine,
    private root: HTMLElement,
    private host: CommentsHost,
  ) {
    root.innerHTML = `
      <div class="cm-head">
        <label class="cm-author">Your name <input type="text" id="cm-author" placeholder="Shown on your comments" autocomplete="name" /></label>
        <div class="cm-filters">
          <input type="search" id="cm-filter" placeholder="Filter comments" aria-label="Filter comments" />
          <select id="cm-type" aria-label="Type"><option value="">All types</option></select>
        </div>
        <div class="cm-count-row"><span class="cm-count" id="cm-count"></span><button class="link" id="cm-table" title="Every markup as a sortable table under the pages (Alt+L)">Open markups list</button></div>
      </div>
      <div class="cm-list" id="cm-list"></div>
      <div class="cm-foot">
        <button class="btn small" id="cm-csv" title="Export a summary for spreadsheets">Export CSV</button>
        <button class="btn small" id="cm-xfdf" title="Export comments for Acrobat, Bluebeam and others">Export XFDF</button>
        <button class="btn small" id="cm-import" title="Import comments from an XFDF file">Import…</button>
      </div>`;
    this.listEl = root.querySelector("#cm-list")!;
    this.countEl = root.querySelector("#cm-count")!;
    const author = root.querySelector<HTMLInputElement>("#cm-author")!;
    author.value = host.author();
    author.addEventListener("change", () => host.setAuthor(author.value.trim()));
    root.querySelector<HTMLInputElement>("#cm-filter")!.addEventListener("input", (e) => {
      this.filterText = (e.target as HTMLInputElement).value.toLowerCase();
      this.render();
    });
    root.querySelector<HTMLSelectElement>("#cm-type")!.addEventListener("change", (e) => {
      this.filterType = (e.target as HTMLSelectElement).value;
      this.render();
    });
    root.querySelector("#cm-table")!.addEventListener("click", () => host.openList());
    root.querySelector("#cm-csv")!.addEventListener("click", () => this.exportCsv());
    root.querySelector("#cm-xfdf")!.addEventListener("click", () => void this.exportXfdf());
    root.querySelector("#cm-import")!.addEventListener("click", () => this.importXfdf());
  }

  /** Re-read all comments soon (coalesces bursts of edits). */
  refresh(): void {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.load(), 250);
  }

  clear(): void {
    this.all = [];
    this.render();
  }

  private async load(): Promise<void> {
    try {
      await this.engine.idle();
      this.all = await this.engine.call("all-annots", {});
    } catch {
      this.all = [];
    }
    const types = [...new Set(this.all.filter((a) => a.replyTo === null).map((a) => a.type))].sort();
    const sel = this.root.querySelector<HTMLSelectElement>("#cm-type")!;
    const cur = sel.value;
    sel.innerHTML = `<option value="">All types</option>` + types.map((t) => `<option value="${t}">${typeName(t)}</option>`).join("");
    sel.value = types.includes(cur) ? cur : "";
    this.render();
  }

  private render(): void {
    const tops = this.all.filter((a) => a.replyTo === null && a.type !== "Popup");
    const replies = new Map<number, AnnotData[]>();
    for (const a of this.all) if (a.replyTo !== null) replies.set(a.replyTo, [...(replies.get(a.replyTo) ?? []), a]);
    const matches = (a: AnnotData) =>
      (!this.filterType || a.type === this.filterType) &&
      (!this.filterText ||
        [a.contents, a.author, typeName(a.type), ...(replies.get(a.id) ?? []).map((r) => r.contents)].join(" ").toLowerCase().includes(this.filterText));
    const shown = tops.filter(matches);
    this.countEl.textContent = tops.length ? `${shown.length === tops.length ? tops.length : `${shown.length} of ${tops.length}`} comment${tops.length === 1 ? "" : "s"}` : "";
    if (!tops.length) {
      this.listEl.innerHTML = `<p class="sidebar-empty">No comments or markup yet. Use the Markup tools to highlight, draw and comment.</p>`;
      return;
    }
    const frag = document.createDocumentFragment();
    let page = -1;
    for (const a of shown) {
      if (a.page !== page) {
        page = a.page;
        const h = document.createElement("div");
        h.className = "cm-page";
        h.textContent = `Page ${page + 1}`;
        frag.append(h);
      }
      frag.append(this.item(a, replies.get(a.id) ?? []));
    }
    this.listEl.replaceChildren(frag);
  }

  private item(a: AnnotData, replies: AnnotData[]): HTMLElement {
    const el = document.createElement("div");
    el.className = "cm-item";
    const latest = [...replies].reverse().find((r) => r.state)?.state ?? "";
    const status = latest === "None" ? "" : latest;
    el.innerHTML = `
      <button class="cm-main" type="button">
        <span class="cm-dot"></span>
        <span class="cm-meta"><strong></strong><span class="cm-by"></span></span>
        ${status ? `<span class="cm-status s-${status.toLowerCase()}">${status}</span>` : ""}
      </button>
      <p class="cm-text"></p>
      <div class="cm-replies"></div>
      <div class="cm-actions">
        <button class="link" data-act="reply">Reply</button>
        <select data-act="status" aria-label="Status">${STATUSES.map((s) => `<option value="${s}">${s || "Set status"}</option>`).join("")}</select>
        <button class="link danger" data-act="delete">Delete</button>
      </div>`;
    (el.querySelector(".cm-dot") as HTMLElement).style.background = a.color ? css(a.color) : "var(--ink-3)";
    el.querySelector("strong")!.textContent = markupName(a);
    el.querySelector(".cm-by")!.textContent = [a.author, formatDate(a.modified)].filter(Boolean).join(" · ");
    const text = el.querySelector(".cm-text")!;
    text.textContent = a.contents;
    if (!a.contents) text.remove();
    const rep = el.querySelector(".cm-replies")!;
    for (const r of replies.filter((r) => r.contents && r.type === "Text")) {
      const p = document.createElement("p");
      p.className = "cm-reply";
      const b = document.createElement("b");
      b.textContent = (r.author || "Reply") + ": ";
      p.append(b, r.contents);
      rep.append(p);
    }
    el.querySelector(".cm-main")!.addEventListener("click", () => this.host.reveal(a.page, a.id));
    el.querySelector('[data-act="reply"]')!.addEventListener("click", () => this.reply(a, el));
    el.querySelector('[data-act="delete"]')!.addEventListener("click", () => void this.host.edit({ op: "annot-delete", items: [{ page: a.page, id: a.id }] }));
    const sel = el.querySelector<HTMLSelectElement>('[data-act="status"]')!;
    sel.value = status;
    sel.addEventListener("change", () => {
      if (!sel.value) return;
      void this.host.edit({
        op: "annot-add",
        page: a.page,
        spec: { type: "Text", rect: a.rect, contents: `Status: ${sel.value}`, replyTo: a.id, state: sel.value, author: this.host.author() || undefined },
      });
    });
    return el;
  }

  private reply(a: AnnotData, el: HTMLElement): void {
    if (el.querySelector(".cm-reply-box")) return;
    const box = document.createElement("div");
    box.className = "cm-reply-box";
    box.innerHTML = `<textarea rows="2" placeholder="Write a reply"></textarea><div><button class="btn small" data-x="cancel">Cancel</button><button class="btn small primary" data-x="send">Reply</button></div>`;
    el.querySelector(".cm-actions")!.before(box);
    const ta = box.querySelector("textarea")!;
    ta.focus();
    box.querySelector('[data-x="cancel"]')!.addEventListener("click", () => box.remove());
    const send = () => {
      const text = ta.value.trim();
      box.remove();
      if (text) void this.host.edit({ op: "annot-add", page: a.page, spec: { type: "Text", rect: a.rect, contents: text, replyTo: a.id, author: this.host.author() || undefined } });
    };
    box.querySelector('[data-x="send"]')!.addEventListener("click", send);
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) send();
    });
  }

  private exportCsv(): void {
    const byId = new Map(this.all.map((a) => [a.id, a]));
    const rows = this.all
      .filter((a) => a.type !== "Popup")
      .map((a) => ({
        page: a.page + 1,
        type: a.replyTo !== null ? "Reply" : typeName(a.type),
        author: a.author,
        modified: a.modified ? new Date(a.modified).toLocaleString() : "",
        status: a.state ?? "",
        replyTo: a.replyTo !== null ? `${typeName(byId.get(a.replyTo)?.type ?? "")} on page ${(byId.get(a.replyTo)?.page ?? 0) + 1}` : "",
        contents: a.contents,
      }));
    download("﻿" + toCsv(rows), `${baseName(this.host.fileName())}-comments.csv`, "text/csv");
  }

  private async exportXfdf(): Promise<void> {
    const items = await this.engine.call("export-annots", {});
    if (!items.length) {
      this.host.toast("There are no comments to export.");
      return;
    }
    download(toXfdf(items, this.host.fileName()), `${baseName(this.host.fileName())}.xfdf`, "application/vnd.adobe.xfdf");
  }

  private importXfdf(): void {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".xfdf,application/vnd.adobe.xfdf,application/xml,text/xml";
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const items = parseXfdf(await file.text());
        if (!items.length) {
          this.host.toast("No comments found in that file.");
          return;
        }
        await this.host.edit({ op: "annot-import", items });
        this.host.toast(`Imported ${items.length} comment${items.length === 1 ? "" : "s"}.`);
      } catch (e) {
        this.host.toast((e as Error).message);
      }
    });
    input.click();
  }
}

function formatDate(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime()) || d.getFullYear() < 1990) return "";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}
