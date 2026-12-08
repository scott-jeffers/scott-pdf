// Printing. The engine makes a copy of the chosen pages with comments, markup and
// form entries baked in, then hands it to the system's own print window:
//
// - "pdf":    Chrome and Edge on computers print the real PDF with their built-in
//             viewer. Sharp at any size; the print window handles paper, scale and
//             orientation itself.
// - "share":  iPhone and iPad hand the real PDF to the share sheet, whose Print
//             option is Apple's own printing (also sharp).
// - "images": everywhere else, pages are printed as pictures, each with its exact
//             size and orientation so nothing is turned or shrunk by guesswork.

import type { Engine } from "./engine/client";

export type PrintRoute = "pdf" | "share" | "images";

interface UAData {
  brands?: { brand: string }[];
  mobile?: boolean;
}

export function printRoute(): PrintRoute {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  if (ios) {
    try {
      if (navigator.canShare?.({ files: [new File([""], "print.pdf", { type: "application/pdf" })] })) return "share";
    } catch {
      /* fall through */
    }
    return "images";
  }
  const data = (navigator as Navigator & { userAgentData?: UAData }).userAgentData;
  const chromium = !!data?.brands?.some((b) => /Chromium|Google Chrome|Microsoft Edge/.test(b.brand));
  const mobile = data?.mobile ?? /Android|Mobi/.test(ua);
  if (chromium && !mobile && navigator.pdfViewerEnabled) return "pdf";
  return "images";
}

/** The previous print job's frame. Kept until the next print: some browsers return from
 *  print() before printing has finished, and removing the frame then prints blank pages. */
let last: { frame: HTMLIFrameElement; urls: string[] } | null = null;
function clearLast(): void {
  if (!last) return;
  last.frame.remove();
  last.urls.forEach((u) => URL.revokeObjectURL(u));
  last = null;
}
window.addEventListener("pagehide", clearLast);

function hiddenFrame(): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  // Not display:none: Chrome won't print a frame that isn't rendered.
  Object.assign(frame.style, { position: "fixed", right: "0", bottom: "0", width: "1px", height: "1px", border: "0", opacity: "0", pointerEvents: "none" });
  return frame;
}

export interface PrintJob {
  pages: number[];
  markup: boolean;
  name: string;
}

/** Get the pages ready. Returns a function that opens the print window (call it straight
 *  from a click on phones, where sharing needs a fresh tap). */
export async function preparePrint(engine: Engine, job: PrintJob, route: PrintRoute): Promise<() => Promise<void>> {
  const result = await engine.call("print-prepare", { pages: job.pages, markup: job.markup, as: route === "images" ? "images" : "pdf" });
  if (route === "share") {
    const file = new File([result.pdf!], job.name, { type: "application/pdf" });
    return async () => {
      try {
        await navigator.share({ files: [file], title: job.name });
      } catch (err) {
        if ((err as Error).name !== "AbortError") throw err;
      }
    };
  }
  if (route === "pdf") return () => printPdf(result.pdf!);
  return () => printImages(result.images!, result.sizes);
}

function printPdf(pdf: ArrayBuffer): Promise<void> {
  clearLast();
  const url = URL.createObjectURL(new Blob([pdf], { type: "application/pdf" }));
  const frame = hiddenFrame();
  last = { frame, urls: [url] };
  return new Promise((resolve, reject) => {
    frame.addEventListener(
      "load",
      () => {
        // A moment for the PDF viewer inside the frame to start.
        setTimeout(() => {
          try {
            frame.contentWindow!.focus();
            frame.contentWindow!.print();
            resolve();
          } catch (err) {
            reject(err);
          }
        }, 150);
      },
      { once: true },
    );
    frame.src = url;
    document.body.append(frame);
  });
}

const pt = (n: number) => `${Math.round(n * 100) / 100}pt`;

async function printImages(images: ArrayBuffer[], sizes: { width: number; height: number }[]): Promise<void> {
  clearLast();
  const urls = images.map((b) => URL.createObjectURL(new Blob([b], { type: "image/jpeg" })));
  const frame = hiddenFrame();
  last = { frame, urls };
  document.body.append(frame);
  // One named page style per page size, so each sheet prints at its own size and
  // orientation (portrait and landscape pages can share a job).
  const kinds = new Map<string, number>();
  const kindOf = (s: { width: number; height: number }) => {
    const key = `${pt(s.width)} ${pt(s.height)}`;
    if (!kinds.has(key)) kinds.set(key, kinds.size);
    return kinds.get(key)!;
  };
  const body = sizes.map((s, i) => `<div class="pg k${kindOf(s)}"><img src="${urls[i]}" alt=""></div>`).join("");
  const rules = Array.from(kinds, ([size, k]) => {
    const [w, h] = size.split(" ");
    return `@page k${k} { size: ${w} ${h}; margin: 0; } .k${k} { page: k${k}; width: ${w}; height: ${h}; }`;
  }).join("\n");
  const first = sizes[0];
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(`<!DOCTYPE html><html><head><title>Print</title><style>
    @page { size: ${pt(first.width)} ${pt(first.height)}; margin: 0; }
    html, body { margin: 0; padding: 0; }
    .pg { overflow: hidden; break-after: page; page-break-after: always; }
    .pg:last-child { break-after: auto; page-break-after: auto; }
    img { display: block; width: 100%; height: 100%; }
    ${rules}
  </style></head><body>${body}</body></html>`);
  doc.close();
  await Promise.all(Array.from(doc.images).map((img) => img.decode().catch(() => undefined)));
  frame.contentWindow!.focus();
  frame.contentWindow!.print();
}
