# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm install
npm run dev       # Vite dev server
npm run build     # tsc --noEmit (type check) then vite build
npm run preview   # serve the production build
```

There is no test runner or linter configured. `npm run build` (or `npx tsc --noEmit`) is the correctness check; tsconfig is `strict` with `noUnusedLocals`/`noUnusedParameters`, so unused symbols fail the build.

## Architecture

Fully client-side React 19 + TypeScript + Vite app for viewing and editing PDFs in the browser. No backend; everything persists in the browser.

### Three PDF libraries, each with a distinct role
- **pdfjs-dist** — rendering only (page canvases, thumbnails). Worker is wired up in [src/utils/pdf.ts](src/utils/pdf.ts) via the `?url` import of `pdf.worker.min.mjs`.
- **@cantoo/pdf-lib** (a pdf-lib fork) — structural writes: creating empty PDFs, appending blank pages, and drawing replacement text/images after edits.
- **mupdf** (WASM) — parsing page contents into editable text lines / images and applying redactions. Lazy-loaded via dynamic `import("mupdf")` in [src/utils/mupdfEditor.ts](src/utils/mupdfEditor.ts); it is excluded from Vite's `optimizeDeps` and the build targets `esnext` (top-level await) — keep both settings.

### State and data flow
- [src/App.tsx](src/App.tsx) owns the list of `LoadedPdf` objects (`src/types/pdf.ts`). The **`File` object is the source of truth** for a document's content: every mutation produces a new `File` that replaces the old one in state, and is then mirrored to IndexedDB.
- Persistence: [src/utils/pdfStorage.ts](src/utils/pdfStorage.ts) stores PDF blobs in IndexedDB (`pdf-toolbox-db` / `pdfs`, keyed by id, with an `order` field). On startup App hydrates from it. UI prefs (sidebar width, selected PDF, info-modal seen state) live in localStorage under `pdf-toolbox:*` keys. Storage writes go through `persistTask`, which surfaces failures in an error banner rather than throwing.
- Thumbnails are data URLs rendered from page 1; they're only regenerated when page 1 changes.

### Viewer and editing
- [src/components/PdfViewer.tsx](src/components/PdfViewer.tsx) is the largest component: continuous-scroll viewer with lazy page rendering (IntersectionObserver, rendered at `scale * devicePixelRatio`), zoom (0.25–4, fit width/page, ctrl+wheel), page navigation, inline title rename, add-page, and the per-page edit mode.
- All zoom changes go through `zoomTo(scale, anchor?)`, which keeps the point under the cursor fixed (or the viewport centre when there is no anchor). It stores the page under that point plus fractional coordinates, and a layout effect scrolls that spot back after re-render. Don't call `setScale` directly for user zooms. Fit width/page are the exception: they snap to a page top.
- Edit flow: entering edit mode on a page calls `parsePageElements` (mupdf structured text → one `EditableTextItem` per line, plus `EditableImageItem`s as PNG bytes; types in [src/types/editor.ts](src/types/editor.ts)). [src/components/PageEditOverlay.tsx](src/components/PageEditOverlay.tsx) lets the user move/edit/delete items. On apply, `applyPageEditsToPdf` redacts the *original* rects of changed items with mupdf, then re-draws modified items with pdf-lib (text is re-rendered in Helvetica/WinAnsi, so non-Latin chars are sanitized to `?`). Unchanged items are untouched.
- Destructive actions go through `useConfirm()` from [src/components/ConfirmDialog.tsx](src/components/ConfirmDialog.tsx). `ConfirmProvider` wraps `App` in `main.tsx`. Pass the triggering element as `anchor` and the card opens beside it. It returns a promise that resolves true only if the user confirms. Removing a PDF and deleting a page both use it.
- Page deletion: `deletePageFromPdf` in `src/utils/pdf.ts` (pdf-lib). Deleting the only page swaps in a blank page of the same size. After any change to the page count, `pdf.file` and `pdf.pageCount` update immediately, but the viewer keeps showing the old pages until pdf.js reloads. So anything keyed by page number (parsing, current page) must check against `pdf.pageCount`.
- Coordinate systems: mupdf rects are top-left origin; pdf-lib draws bottom-left origin relative to the MediaBox — conversions happen in `applyPageEditsToPdf`.
- Image `previewUrl`s are object URLs and must be revoked (`revokeParsedPages`) when parsed page data is discarded.

### Download
- The Download button in the tool sidebar opens [src/components/DownloadCard.tsx](src/components/DownloadCard.tsx), a tall card anchored beside it with fixed positioning, because the sidebar scrolls and would clip it. It offers a format (PDF or Word), all pages or a custom range (parsed by [src/utils/pageRange.ts](src/utils/pageRange.ts)), Strip metadata, and for PDF also Optimise size and Flatten pages (150/300 dpi). Options persist in localStorage (`pdf-toolbox:download`).
- [src/utils/pdfDownload.ts](src/utils/pdfDownload.ts) builds the file:
  - With every option off and all pages selected, it returns the original `File` untouched.
  - Otherwise pdf-lib copies the chosen pages (or mupdf renders them to JPEG when flattening) and handles metadata.
  - Optimise re-saves the result through mupdf (`garbage=deduplicate,compress`) and keeps it only if it's smaller.
- Word export goes through [src/utils/docxDownload.ts](src/utils/docxDownload.ts), which runs the `pdf-to-docx` package in a module worker ([src/workers/docxWorker.ts](src/workers/docxWorker.ts); keep `worker.format: "es"` in the Vite config).
- Other export formats (PowerPoint, HTML, images) were tried and removed, because each one gave only partial fidelity. Don't re-add them without a plan for full fidelity like the Word converter's.

### pdf-to-docx package
- [packages/pdf-to-docx/](packages/pdf-to-docx/) is an npm workspace holding the PDF to Word converter. It is an isolated library: never import from `src/` inside it, and keep it free of DOM APIs. Its own tsconfig uses `lib: ES2022` only and enforces both rules. The app imports it as `pdf-to-docx`.
- The package README describes the pipeline (extract, then layout, then write) and its dev scripts. `npm run build` type-checks it separately. `npm run convert -w pdf-to-docx -- file.pdf` converts a file in Node.
- Verify converter changes by rendering, not by reading XML. Run `node scripts/compare.ts` on the PDFs in `test_pdfs/` (including `synthetic/`, which is git-ignored) and look at the side-by-side PNGs. Page counts must match the originals. LibreOffice is the local renderer. Word is stricter, so keep the writer's element order and value ranges exactly as ECMA-376 requires.
- Pages flow rather than being fixed. `layout/document.ts` decides hard breaks (a page that ended early) versus continuation. `layout/pages.ts` rejoins split paragraphs and tables. Anchored drawings are positioned relative to the paragraph above them, measured from its outer top (space before included).
- Mathematics (`src/layout/math.ts`) only runs on pages using TeX maths fonts. It turns structures into pseudo characters carrying a `MathNode` tree, which the writer emits as OMML. Fraction bars and radical overbars are consumed before decorations and tables see them.
- Lengths in the layout and document model are PDF points with a top-left origin. Conversion to twips, half-points, eighths and EMU happens only in `src/docx/xml.ts`, which also clamps to Word's limits.

## UI

Follow [UI_DESIGN.md](UI_DESIGN.md) for any visual change. In short:
- Colours come from a fixed palette (6 greys, 3 golds, 3 purples) in `src/index.css`, exposed through role tokens such as `--surface` and `--accent`. `App.css` uses role tokens only: no hex values and no palette tokens. Sizes and radii are tokens too. New colour pairs must pass WCAG AA contrast (see UI_DESIGN.md).
- Fonts: IBM Plex Sans for UI text, Literata for headings only. Both are self-hosted via `@fontsource`.
- Cards come in seven fixed sizes (`.card-mini`, `.card-mini-wide`, `.card-sm/md/lg/tall/wide`), never sized by content. Only add a size when the user asks for one.
- CSS order matters. `index.css` (tokens and base) is imported before `App` in `main.tsx`, so component styles win ties. The base `.icon` rule uses `:where()` for zero specificity, so any sizing class overrides it. Modifier classes (such as `.viewer-btn-primary`) must come after their base class in `App.css`.
- Verify visual changes by rendering, not by reading CSS: `npm run build`, `npx vite preview --port 4179`, then a headless Edge screenshot (`msedge --headless=new --screenshot=… --window-size=1280,800 http://localhost:4179/`). A fresh profile opens the help modal automatically.
- No filler text: no redundant labels or hints. Use icons over descriptions, and put optional detail in a `title` tooltip.
- Icons are SVG files in `design/icons/`, rendered with `<Icon name="…" />`. Never use text glyphs like `+ × < >` as controls.
