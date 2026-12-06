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

### Download and Export
- The Download button in the tool sidebar saves the PDF as it is now (edits included), with no options.
- The Export button under it opens [src/components/ExportCard.tsx](src/components/ExportCard.tsx), a centred modal that is the same size whatever is chosen. Five format cards: Document (DOCX / ODT), Slides (PPTX / ODP), PDF, Text (TXT / MD / JSON) and ZIP (every page as a JPG, PNG, WebP or SVG image, in a .zip). Under them, one fixed wide panel with that format's choices and settings: Editable / Print (each with its disclaimer) for documents, slides and PDF, Optimise size for PDF, Strip metadata where the format carries metadata, the image type and quality (50, 75, 90, then 100 for JPG or Lossless for WebP; default 90) for ZIP, a resolution (150 or 300 dpi) wherever pages become raster images, and the pages (all or a custom range parsed by [src/utils/pageRange.ts](src/utils/pageRange.ts)). Options persist in localStorage (`pdf-toolbox:export`).
  - PDF goes through [src/utils/pdfDownload.ts](src/utils/pdfDownload.ts): with every option off and all pages, it returns the original `File` untouched. Otherwise a worker ([src/workers/pdfWorker.ts](src/workers/pdfWorker.ts)) edits the PDF itself with mupdf, so bookmarks, links and form fields on the kept pages survive: it keeps and reorders the chosen pages, removes the info dictionary and XMP for Strip metadata, or rebuilds every page as a JPEG for Print. Optimise also saves with `garbage=deduplicate,compress` and keeps that only if it's smaller. Don't use pdf-lib's `copyPages` here: it drops the document structure.
  - The rest run `exportPdf` from the `pdf-to-docx` package in a module worker ([src/utils/exportDownload.ts](src/utils/exportDownload.ts), [src/workers/exportWorker.ts](src/workers/exportWorker.ts); keep `worker.format: "es"` in the Vite config). Markdown with images, and the page images, come out as a .zip. mupdf can't write WebP, so the worker passes the package an encoder that uses `OffscreenCanvas`.
- Editable output is never exact, which is why the modal says so. Improve fidelity in the package (and verify it by rendering), not by hiding formats.

### pdf-to-docx package
- [packages/pdf-to-docx/](packages/pdf-to-docx/) is an npm workspace holding the converter from PDF to Word, and from the same analysis to ODT, Markdown, plain text, JSON, PPTX and ODP. It is an isolated library: never import from `src/` inside it, and keep it free of DOM APIs. Its own tsconfig uses `lib: ES2022` only and enforces both rules. The app imports it as `pdf-to-docx`.
- The package README describes the pipeline (extract, then layout, then write) and its dev scripts. `npm run build` type-checks it separately. `npm run convert -w pdf-to-docx -- file.pdf` converts a file in Node.
- Verify converter changes by rendering, not by reading XML. Run `node scripts/compare.ts` on the PDFs in `test_pdfs/` (including `synthetic/`, which is git-ignored) and look at the side-by-side PNGs. Run `node scripts/regress.ts` before and after a change and compare the two with `--diff`: no page count may get worse and no file may lose lines. Page counts must match the originals, except maths-heavy papers: lines holding inline equations grow taller than the PDF's pitch (more in LibreOffice than in Word), so those run long (README, Known limits). LibreOffice is the local renderer. Word is stricter, so keep the writer's element order and value ranges exactly as ECMA-376 requires.
- Tagged PDFs: `extract/structure.ts` tags each character with its structure element, and the layout trusts tags over its own guesses for headings, paragraph breaks, lists, tables and figure text (README, Tagged PDFs). Untagged PDFs (LaTeX, scans) still go by layout analysis, so keep both paths working; `TAGS=0` in the scripts turns the tags off for comparison.
- Pages flow rather than being fixed. `layout/document.ts` decides hard breaks (a page that ended early) versus continuation. `layout/pages.ts` rejoins split paragraphs and tables. Anchored drawings are positioned relative to the paragraph above them, measured from its outer top (space before included).
- Mathematics (`src/layout/math.ts`) only runs on pages using TeX maths fonts. It turns structures into pseudo characters carrying a `MathNode` tree, which the writer emits as OMML. Fraction bars and radical overbars are consumed before decorations and tables see them.
- Fonts: the PDF's embedded font programs (TrueType, CFF, Type 1, and Type 3 fonts drawn with paths, as Chrome and Edge write) are rebuilt as TrueType subsets (`src/fontfile/`) and embedded in the DOCX, ODT, ODP and PPTX (PPTX wraps them as Embedded OpenType), except Office fonts, symbol/maths fonts and fonts whose `fsType` forbids editable embedding. `extract/fonts.ts` matches each character to the glyph that drew it, by font name and origin. A layout width for an embedded font must come from `wordAdvance` (the embedded font's own advances), never from the PDF positions alone. Widths are at Word's size (`wordSize`, whole half points), not the PDF's. Check rebuilt fonts with `scripts/debug-fonts.ts file.pdf outDir`, which writes a sample image.
- Lengths in the layout and document model are PDF points with a top-left origin. Conversion to twips, half-points, eighths and EMU happens only in `src/docx/xml.ts`, which also clamps to Word's limits.

### Testing the converter

Run these from `packages/pdf-to-docx`, with LibreOffice's path in `SOFFICE` (here a portable copy: `C:/Users/krmcd/AppData/Local/LibreOfficePortable/program/soffice.exe`, not on PATH). Keep outputs outside the repo.
- Test PDFs: `test_pdfs/` (real files), `test_pdfs/latex/` (untagged TeX papers) and `test_pdfs/synthetic/` (tagged, printed from `synthetic/src/*.html`; see its README). To add one, write the HTML and print it with headless Edge: `msedge --headless=new --no-pdf-header-footer --user-data-dir=<temp profile> --print-to-pdf=<out.pdf> file:///<html>`. Edge sometimes keeps running after writing the file; stop the processes that use that profile.
- Regression: `node scripts/regress.ts <outDir>` converts every test PDF to DOCX, ODT, PPTX and ODP, renders them and writes `results.json` (page counts and lines kept). Make a baseline from the code before a change, then `node scripts/regress.ts --diff <base> <new>`. `FORMATS=docx,odt`, explicit PDF paths and `TAGS=0` narrow or vary a run.
- Word and PowerPoint: `RENDERER=office` renders DOCX in Word and PPTX in PowerPoint through `scripts/office-render.ps1`. It drives the installed Office (the Microsoft Store build, unlicensed: opening and exporting still work) through COM (`Word.Application` `ExportAsFixedFormat`, `PowerPoint.Application` `SaveAs` 32), and stops the Office processes it started. Word is the real target: check DOCX changes there too, since LibreOffice hides some faults (it showed both footnotes numbered 1 only in Word).
- Look at pages, not just numbers: `node scripts/compare.ts <outDir> file.pdf` (FORMAT=odt|pptx|odp, PAGES=n) writes side-by-side PNGs of original and render. `scripts/debug-paras.ts file.pdf page` prints the laid-out paragraphs with their heading styles and lists.
- Validity: `tools/oxv` is an Open XML SDK validator (`dotnet build -c Release -o out` there, then `out/oxv.exe file.docx|file.pptx`). Every DOCX and PPTX should report 0 errors.

## UI

Follow [UI_DESIGN.md](UI_DESIGN.md) for any visual change. In short:
- Colours come from a fixed palette (6 greys, 3 golds, 3 purples) in `src/index.css`, exposed through role tokens such as `--surface` and `--accent`. `App.css` uses role tokens only: no hex values and no palette tokens. Sizes and radii are tokens too. New colour pairs must pass WCAG AA contrast (see UI_DESIGN.md).
- Fonts: IBM Plex Sans for UI text, Literata for headings only. Both are self-hosted via `@fontsource`.
- Cards come in seven fixed sizes (`.card-mini`, `.card-mini-wide`, `.card-sm/md/lg/tall/wide`), never sized by content. Only add a size when the user asks for one.
- CSS order matters. `index.css` (tokens and base) is imported before `App` in `main.tsx`, so component styles win ties. The base `.icon` rule uses `:where()` for zero specificity, so any sizing class overrides it. Modifier classes (such as `.viewer-btn-primary`) must come after their base class in `App.css`.
- Verify visual changes by rendering, not by reading CSS: `npm run build`, `npx vite preview --port 4179`, then a headless Edge screenshot (`msedge --headless=new --screenshot=… --window-size=1280,800 http://localhost:4179/`). A fresh profile opens the help modal automatically.
- No filler text: no redundant labels or hints. Use icons over descriptions, and put optional detail in a `title` tooltip.
- Icons are SVG files in `design/icons/`, rendered with `<Icon name="…" />`. Never use text glyphs like `+ × < >` as controls.
