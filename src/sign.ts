// Signatures and initials: draw, type or upload, saved on this device.

const KEY = "scottpdf.signatures";
const FONTS = ['"Segoe Script", "Snell Roundhand", "Brush Script MT", cursive', '"Lucida Handwriting", "Apple Chancery", cursive', 'Georgia, "Times New Roman", serif'];

interface Saved {
  kind: "signature" | "initials";
  data: string; // PNG data URL
}

function loadSaved(): Saved[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
}

function store(list: Saved[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, 6)));
  } catch {
    /* storage full or unavailable */
  }
}

/** Ask for a signature. Resolves to PNG bytes (transparent background) or null. */
export function getSignature(kind: "signature" | "initials"): Promise<ArrayBuffer | null> {
  const dialog = document.createElement("dialog");
  dialog.className = "tool-dialog sign-dialog";
  const saved = loadSaved().filter((s) => s.kind === kind);
  const label = kind === "signature" ? "signature" : "initials";
  dialog.innerHTML = `
    <h2>${kind === "signature" ? "Your signature" : "Your initials"}</h2>
    <div class="sign-saved"></div>
    <div class="tabs sign-tabs" role="tablist">
      <button class="tab" data-tab="draw" aria-selected="true">Draw</button>
      <button class="tab" data-tab="type" aria-selected="false">Type</button>
      <button class="tab" data-tab="upload" aria-selected="false">Upload</button>
    </div>
    <div class="sign-pane" data-pane="draw">
      <canvas class="sign-pad" width="1000" height="300" aria-label="Draw your ${label} here"></canvas>
      <div class="sign-row"><span class="hint-text">Draw with a mouse, trackpad, pen or finger.</span><button class="link" data-x="clear">Clear</button></div>
    </div>
    <div class="sign-pane" data-pane="type" hidden>
      <input type="text" class="sign-name" placeholder="Type your ${label}" />
      <div class="sign-fonts"></div>
    </div>
    <div class="sign-pane" data-pane="upload" hidden>
      <input type="file" accept="image/*" class="sign-file" />
      <p class="hint-text">A photo or scan of your ${label} on white paper works best; the white background is removed.</p>
      <canvas class="sign-preview" width="1000" height="300" hidden></canvas>
    </div>
    <label class="field-checkbox sign-remember"><input type="checkbox" checked /> Save on this device for next time</label>
    <div class="dialog-actions"><button class="btn" data-x="cancel">Cancel</button><button class="btn primary" data-x="ok">Use ${label}</button></div>`;
  document.body.append(dialog);

  const pad = dialog.querySelector<HTMLCanvasElement>(".sign-pad")!;
  const preview = dialog.querySelector<HTMLCanvasElement>(".sign-preview")!;
  let tab = "draw";
  let fontIndex = 0;
  let drawn = false;

  // ---- Drawing ----
  const ctx = pad.getContext("2d")!;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#111";
  let last: [number, number, number] | null = null;
  const pos = (e: PointerEvent): [number, number] => {
    const r = pad.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * pad.width, ((e.clientY - r.top) / r.height) * pad.height];
  };
  pad.addEventListener("pointerdown", (e) => {
    pad.setPointerCapture(e.pointerId);
    const [x, y] = pos(e);
    last = [x, y, e.pressure || 0.5];
    drawn = true;
  });
  pad.addEventListener("pointermove", (e) => {
    if (!last) return;
    for (const ev of e.getCoalescedEvents?.() ?? [e]) {
      const [x, y] = pos(ev);
      const p = ev.pressure || 0.5;
      ctx.lineWidth = 3 + 5 * p; // pressure-sensitive when the device reports it
      ctx.beginPath();
      ctx.moveTo(last[0], last[1]);
      ctx.lineTo(x, y);
      ctx.stroke();
      last = [x, y, p];
    }
  });
  const end = () => (last = null);
  pad.addEventListener("pointerup", end);
  pad.addEventListener("pointercancel", end);
  dialog.querySelector('[data-x="clear"]')!.addEventListener("click", () => {
    ctx.clearRect(0, 0, pad.width, pad.height);
    drawn = false;
  });

  // ---- Typing ----
  const nameInput = dialog.querySelector<HTMLInputElement>(".sign-name")!;
  const fontsEl = dialog.querySelector<HTMLElement>(".sign-fonts")!;
  const renderFonts = () => {
    fontsEl.replaceChildren(
      ...FONTS.map((f, i) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "sign-font" + (i === fontIndex ? " on" : "");
        b.style.fontFamily = f;
        b.textContent = nameInput.value || (kind === "signature" ? "Your Name" : "YN");
        b.addEventListener("click", () => {
          fontIndex = i;
          renderFonts();
        });
        return b;
      }),
    );
  };
  nameInput.addEventListener("input", renderFonts);
  renderFonts();

  // ---- Upload ----
  let uploaded = false;
  dialog.querySelector<HTMLInputElement>(".sign-file")!.addEventListener("change", async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const img = await createImageBitmap(file);
    const k = Math.min(preview.width / img.width, preview.height / img.height);
    const pctx = preview.getContext("2d")!;
    pctx.clearRect(0, 0, preview.width, preview.height);
    pctx.drawImage(img, (preview.width - img.width * k) / 2, (preview.height - img.height * k) / 2, img.width * k, img.height * k);
    knockOutWhite(preview);
    preview.hidden = false;
    uploaded = true;
  });

  // ---- Tabs ----
  for (const t of dialog.querySelectorAll<HTMLElement>(".sign-tabs .tab")) {
    t.addEventListener("click", () => {
      tab = t.dataset.tab!;
      for (const o of dialog.querySelectorAll<HTMLElement>(".sign-tabs .tab")) o.setAttribute("aria-selected", String(o === t));
      for (const p of dialog.querySelectorAll<HTMLElement>(".sign-pane")) p.hidden = p.dataset.pane !== tab;
      if (tab === "type") nameInput.focus();
    });
  }

  return new Promise((resolve) => {
    const finish = (v: ArrayBuffer | null) => {
      dialog.close();
      dialog.remove();
      resolve(v);
    };
    // Saved signatures: one click uses them.
    const savedEl = dialog.querySelector<HTMLElement>(".sign-saved")!;
    for (const s of saved) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "sign-saved-item";
      b.title = `Use this ${label}`;
      const img = new Image();
      img.src = s.data;
      img.alt = `Saved ${label}`;
      const del = document.createElement("span");
      del.className = "sign-del";
      del.textContent = "×";
      del.title = "Forget";
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        store(loadSaved().filter((x) => x.data !== s.data));
        b.remove();
      });
      b.append(img, del);
      b.addEventListener("click", async () => finish(await (await fetch(s.data)).arrayBuffer()));
      savedEl.append(b);
    }
    dialog.querySelector('[data-x="cancel"]')!.addEventListener("click", () => finish(null));
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      finish(null);
    });
    dialog.querySelector('[data-x="ok"]')!.addEventListener("click", async () => {
      let source: HTMLCanvasElement | null = null;
      if (tab === "draw" && drawn) source = pad;
      else if (tab === "upload" && uploaded) source = preview;
      else if (tab === "type" && nameInput.value.trim()) {
        source = document.createElement("canvas");
        source.width = 1000;
        source.height = 300;
        const c = source.getContext("2d")!;
        c.fillStyle = "#111";
        c.textBaseline = "middle";
        c.font = `${kind === "signature" ? 120 : 140}px ${FONTS[fontIndex]}`;
        c.fillText(nameInput.value.trim(), 20, 160);
      }
      if (!source) {
        // Say what's missing rather than doing nothing.
        let msg = dialog.querySelector<HTMLElement>(".sign-missing");
        if (!msg) {
          msg = document.createElement("p");
          msg.className = "form-error sign-missing";
          msg.setAttribute("role", "alert");
          dialog.querySelector(".dialog-actions")!.before(msg);
        }
        msg.textContent = tab === "draw" ? `Draw your ${label} in the box first.` : tab === "type" ? "Type your name first." : "Choose a picture first.";
        return;
      }
      dialog.querySelector(".sign-missing")?.remove();
      const trimmed = trim(source);
      if (!trimmed) return;
      const url = trimmed.toDataURL("image/png");
      if (dialog.querySelector<HTMLInputElement>(".sign-remember input")!.checked && !saved.some((s) => s.data === url)) {
        store([{ kind, data: url }, ...loadSaved()]);
      }
      const blob = await new Promise<Blob | null>((r) => trimmed.toBlob(r, "image/png"));
      finish(blob ? await blob.arrayBuffer() : null);
    });
    dialog.showModal();
  });
}

/** Make near-white pixels transparent (for scanned signatures). */
function knockOutWhite(canvas: HTMLCanvasElement): void {
  const c = canvas.getContext("2d")!;
  const img = c.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
    if (lum > 200) d[i + 3] = 0;
    else if (lum > 150) d[i + 3] = Math.round(((200 - lum) / 50) * d[i + 3]);
  }
  c.putImageData(img, 0, 0);
}

/** Crop to the drawn area with a small margin. */
function trim(src: HTMLCanvasElement): HTMLCanvasElement | null {
  const c = src.getContext("2d")!;
  const { data, width, height } = c.getImageData(0, 0, src.width, src.height);
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 16) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  const pad = 8;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  x1 = Math.min(width - 1, x1 + pad);
  y1 = Math.min(height - 1, y1 + pad);
  const out = document.createElement("canvas");
  out.width = x1 - x0 + 1;
  out.height = y1 - y0 + 1;
  out.getContext("2d")!.drawImage(src, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

/** Size of a PNG in pixels, to keep the aspect ratio when placing it. */
export async function imageSize(png: ArrayBuffer): Promise<{ width: number; height: number }> {
  const bmp = await createImageBitmap(new Blob([png]));
  const size = { width: bmp.width, height: bmp.height };
  bmp.close();
  return size;
}
