# ScottPDF

**A professional PDF editor that is completely free, runs in your browser, and never uploads your files.**

- **Free, for real.** No account, no watermarks, no daily limits, no "upgrade to Pro".
- **Private by design.** Every operation runs on your own device. Your documents never touch a server.
- **Works offline.** Install it as an app from your browser and use it without an internet connection.
- **Open source.** Licensed under the AGPL-3.0, so it stays free and open, forever.

> **Status:** in active development. Viewing, page tools, markup, forms, signatures, redaction, OCR, measuring and comparing all work today. See the [roadmap](ROADMAP.md).

Try it: **https://scottpdf.com**

## Why ScottPDF exists

Popular free PDF tools upload your file to their servers, process it there, and cap free use so you'll pay. The caps exist because their servers cost money. ScottPDF does the work inside your browser instead, so there's no server bill, nothing to limit, and nothing to upload.

The goal is not "good enough for free". The goal is everything a professional expects from a paid PDF editor: annotation and markup, forms, signatures, true redaction, OCR, page organization, conversion, comparison and text editing.

## Install it as an app

ScottPDF installs straight from the website: no installer, no admin rights,
nothing that IT software flags (it is the same web app in its own window).

- **Chrome or Edge (Windows, Mac, ChromeOS, Linux):** open scottpdf.com and
  click **Install ScottPDF as an app** on the start screen (or the install
  icon in the address bar). It then appears in your Start menu or Dock, works
  offline, and shows up in **Open with** for PDFs.
- **Safari on a Mac (macOS 14+):** File › Add to Dock.
- **iPhone / iPad:** Share › Add to Home Screen. **Android:** ⋮ › Install app.
- **Firefox:** use it in a tab (it works offline once loaded).

**Updates** arrive on their own, at moments that can't disturb your work:
when ScottPDF opens, when you go back to the start screen, or while it's in
the background (your work is saved first and reopened, with its undo
history). If you'd rather have a new version immediately, an **Update**
button appears. Unsaved work is never dropped to update: if it can't be kept
(Remember recent files is off), the update waits. Work is stored as the
original file plus a log of edits, and every version is tested to replay work
saved by older ones (`tests/unit/history.test.ts`).

Your files are always the copy you save to disk. Recent files and unsaved
work also live in the browser's storage (ScottPDF asks the browser to keep it
permanently), which clearing browsing data would remove.

## Running it locally

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
npm install
npm run dev       # start a dev server at http://localhost:5173
npm run build     # production build in dist/
npm run preview   # serve the production build
npm run check     # type-check
```

## How it's built

| Part | Choice | Why |
|---|---|---|
| PDF engine | [MuPDF.js](https://mupdf.readthedocs.io/) (WebAssembly) | Fast, accurate rendering plus real editing, redaction and conversion |
| App | TypeScript + [Vite](https://vite.dev) | Fast builds, no heavy framework lock-in |
| OCR | [Tesseract.js](https://tesseract.projectnaptha.com/) (WebAssembly) | Recognizes scanned text on the device |
| Offline | Progressive Web App (service worker) | Installable, works without internet |

The PDF engine runs in a **Web Worker**, so heavy work (rendering, saving, OCR) never freezes the interface. The interface talks to the worker through a small typed message layer in `src/engine/`.

```
src/
  main.ts            app startup and file opening
  viewer.ts          page view, thumbnails, zoom, outline
  engine/
    worker.ts        MuPDF lives here (runs off the main thread)
    client.ts        typed calls from the UI to the worker
    protocol.ts      message types shared by both sides
  styles.css
```

## License

ScottPDF is licensed under the [GNU Affero General Public License v3.0](LICENSE). It is built on MuPDF, which is © Artifex Software and also licensed under the AGPL.

In short: you can use, study, change and share ScottPDF freely. If you distribute a modified version, or run one as a public website, you must publish your source code under the same license.
