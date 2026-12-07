// Printing: pages are drawn on this device as images and handed to the
// browser's print dialog, so printing looks the same in every browser.

import type { Engine } from "./engine/client";

export async function printPages(
  engine: Engine,
  pages: number[],
  sizes: { width: number; height: number }[],
  dpi: number,
  progress: (done: number) => void,
): Promise<void> {
  const urls: string[] = [];
  try {
    for (let i = 0; i < pages.length; i += 6) {
      const chunk = pages.slice(i, i + 6);
      const imgs = await engine.call("export-images", { pages: chunk, dpi, format: "jpeg", quality: 92 });
      for (const buf of imgs) urls.push(URL.createObjectURL(new Blob([buf], { type: "image/jpeg" })));
      progress(Math.min(pages.length, i + 6));
    }
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    Object.assign(frame.style, { position: "fixed", right: "0", bottom: "0", width: "0", height: "0", border: "0" });
    document.body.append(frame);
    const doc = frame.contentDocument!;
    const body = pages
      .map((p, i) => {
        const { width, height } = sizes[p];
        const landscape = width > height;
        return `<div class="pg ${landscape ? "land" : ""}"><img src="${urls[i]}" alt=""></div>`;
      })
      .join("");
    doc.open();
    doc.write(`<!DOCTYPE html><html><head><title>Print</title><style>
      @page { margin: 0; }
      html, body { margin: 0; padding: 0; }
      .pg { width: 100vw; height: 100vh; display: flex; align-items: center; justify-content: center; page-break-after: always; break-after: page; overflow: hidden; }
      .pg:last-child { page-break-after: auto; break-after: auto; }
      img { max-width: 100%; max-height: 100%; object-fit: contain; }
    </style></head><body>${body}</body></html>`);
    doc.close();
    await Promise.all(Array.from(doc.images).map((img) => (img.complete ? null : new Promise((r) => (img.onload = img.onerror = r)))));
    frame.contentWindow!.focus();
    frame.contentWindow!.print();
    // Clean up after the dialog closes (print() blocks in most browsers).
    setTimeout(() => {
      frame.remove();
      urls.forEach((u) => URL.revokeObjectURL(u));
    }, 1000);
  } catch (err) {
    urls.forEach((u) => URL.revokeObjectURL(u));
    throw err;
  }
}
