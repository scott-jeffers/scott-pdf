# ScottPDF

**A professional PDF editor that is completely free, runs in your browser, and never uploads your files.**

- **Free, for real.** No account, no watermarks, no daily limits, no "upgrade to Pro".
- **Private by design.** Every operation runs on your own device. Your documents never touch a server.
- **Works offline.** Install it as an app from your browser and use it without an internet connection.
- **Open source.** Licensed under the AGPL-3.0, so it stays free and open, forever.

> **Status:** in active development. Viewing, page tools, markup, forms, signatures, redaction, OCR, measuring and comparing all work today. See the [roadmap](ROADMAP.md).

Try it: **https://scott-jeffers.github.io/scott-pdf/**

## Why ScottPDF exists

Popular free PDF tools upload your file to their servers, process it there, and cap free use so you'll pay. The caps exist because their servers cost money. ScottPDF does the work inside your browser instead, so there's no server bill, nothing to limit, and nothing to upload.

The goal is not "good enough for free". The goal is everything a professional expects from a paid PDF editor: annotation and markup, forms, signatures, true redaction, OCR, page organization, conversion, comparison and text editing.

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
