# Contributing to ScottPDF

Thanks for helping! ScottPDF is a free, private PDF editor that runs entirely in the browser.

## Ground rules

1. **Nothing leaves the device.** No feature may upload a user's document. The only network use allowed is fetching static assets (like optional OCR language data). The Content Security Policy in `index.html` enforces this; don't loosen it without discussion.
2. **No tracking, ads, accounts or limits.**
3. **Standards first.** Anything ScottPDF writes must open correctly in other PDF apps.

## Getting started

```bash
npm install
npm run dev          # http://localhost:5173
npm test             # unit tests (Vitest)
npm run build && npx vite preview --port 4173 &
npm run test:e2e     # end-to-end smoke test (needs Playwright)
```

## Where things live

- `src/engine/` — everything that touches the PDF (MuPDF, in a Web Worker). Changes to a document are *edit operations* (`EditOp` in `protocol.ts`), applied in `edit.ts` inside an undoable journal step.
- `src/viewer.ts` — page rendering, zoom, thumbnails.
- `src/annotate.ts` — markup tools; `src/tools.ts` — the Tools menu; `src/organizer.ts` — page organizer.
- `tests/` — unit tests and the end-to-end smoke test.

## Pull requests

Keep them focused, describe what you tested, and add a test when you fix a bug. By contributing you agree your work is licensed under the AGPL-3.0.
