import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

// GitHub Pages serves the site from /scott-pdf/; local dev serves from /.
const base = process.env.BASE_PATH ?? "/";

export default defineConfig({
  base,
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  // MuPDF loads its WebAssembly with top-level await.
  build: { target: "esnext" },
  worker: { format: "es" },
  optimizeDeps: { exclude: ["mupdf"] },
  plugins: [
    VitePWA({
      // New versions wait until the person presses Update (their work is saved first).
      registerType: "prompt",
      includeAssets: ["favicon.svg", "apple-touch-icon.png"],
      manifest: {
        name: "ScottPDF",
        short_name: "ScottPDF",
        description: "A professional PDF editor that is completely free, runs in your browser, and never uploads your files.",
        theme_color: "#1c1b1a",
        background_color: "#e8e5e1",
        display: "standalone",
        start_url: base,
        scope: base,
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
        // Lets the installed app open PDFs from the operating system.
        file_handlers: [{ action: base, accept: { "application/pdf": [".pdf"] } }],
        // Opening another PDF from the computer reuses the open window.
        launch_handler: { client_mode: ["focus-existing", "auto"] },
        id: base,
        categories: ["productivity", "business", "utilities"],
      } as Record<string, unknown>,
      workbox: {
        // When the person presses Update, the new version takes over open windows.
        clientsClaim: true,
        // The MuPDF engine is about 10 MB; cache it so the app works offline.
        // The demo plans are small (about 45 KB together), so they work offline too.
        globPatterns: ["**/*.{js,css,html,svg,png,wasm}", "demo/*.pdf"],
        // OCR files are large; cache them the first time OCR is used instead.
        // OCR and the Office converters are large; cache them the first time
        // they're used rather than on the first visit.
        globIgnores: ["**/ocr/**", "**/exceljs*", "**/mammoth*", "**/pptxgen*"],
        maximumFileSizeToCacheInBytes: 30 * 1024 * 1024,
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.includes("/ocr/"),
            handler: "CacheFirst",
            options: { cacheName: "scottpdf-ocr", expiration: { maxEntries: 20 } },
          },
          {
            urlPattern: ({ url }) => /\/assets\/(exceljs|mammoth|pptxgen)/.test(url.pathname),
            handler: "CacheFirst",
            options: { cacheName: "scottpdf-converters", expiration: { maxEntries: 10 } },
          },
          {
            // Extra OCR languages, downloaded only when chosen.
            urlPattern: ({ url }) => url.hostname === "cdn.jsdelivr.net" && url.pathname.includes("tesseract.js-data"),
            handler: "CacheFirst",
            options: { cacheName: "scottpdf-ocr-langs", expiration: { maxEntries: 40 } },
          },
        ],
      },
    }),
  ],
});
