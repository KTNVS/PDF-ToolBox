# pdf-to-docx

Converts a PDF to an editable DOCX. Text comes out as real paragraphs, runs, lists and tables, and drawings as Word shapes. Pages are never pasted in as images.

The package is self-contained. It depends only on `mupdf` (peer dependency) and `fflate`, and uses nothing from the app and no DOM APIs. It runs in the browser, in a Web Worker and in Node.

## API

```ts
import { convertPdfToDocx } from "pdf-to-docx";
import { DOCX_MIME } from "pdf-to-docx/mime"; // tiny; doesn't load the converter

const { docx } = await convertPdfToDocx(pdfBytes, {
  pages: [0, 1],           // 0-based; default all
  includeMetadata: true,   // title/author/subject/keywords
  onProgress: (done, total) => {},
  signal,                  // AbortSignal
});
new Blob([docx], { type: DOCX_MIME });
```

## Pipeline

1. **Extract** (`src/extract/`). mupdf supplies the raw page content:
   - structured text: characters with font, size, colour and position
   - a custom device for vector paths, images, clips, shadings and invisible (OCR) text
   - links, metadata and the outline

   Everything goes into `PageModel` (`src/model.ts`), in points with a top-left origin. Pages over 22 in are scaled down to Word's limit.
2. **Layout** (`src/layout/`) recovers structure and builds a `WordDocument` (`src/doc.ts`):
   - `lines`: same-baseline fragments become visual lines. Bullets drawn as vector dots become bullet characters.
   - `graphics` / `decorations`: rules and boxes are classified. Rules under or through text become underline or strike-through, and small boxes behind text become highlight.
   - `tables`: ruled grids with merged cells, booktabs tables (horizontal rules only), and tables made only of cell shading. Borders and fills come from the vector graphics.
   - `figures`: remaining graphics are clustered into figures, and labels and rotated text are absorbed. A figure becomes a Word group of shapes, pictures and text boxes. It is rasterised only when shapes can't reproduce it (shadings, soft masks, clipped paths, huge plots).
   - `flow`: XY-cut segmentation into columns and grids, which become layout tables.
   - `paragraphs`: alignment, indents, exact line pitch, spacing, tab stops, leaders, soft hyphens and right-to-left text.
   - `fit`: nudges width and letter spacing so Word's greedy wrapping breaks lines where the PDF does.
   - `fonts`: maps PDF fonts to Office families, and corrects widths with metric-compatible base-14 metrics.
   - `math`: rebuilds mathematics as Word equations (OMML). It decodes TeX's font encodings (`extract/texfonts.ts`), then builds accents, radicals, fractions (innermost first) and big operators with limits from glyph geometry and rules. Each row's baselines are parsed into sub- and superscripts. Display lines become equation paragraphs; a numbered one is a borderless three-cell row so the number sits at the right margin. Inline maths becomes an equation only where it has structure; plain symbols stay text runs so prose wraps as in the PDF.
   - `lists`: turns markers into real Word numbering.
   - `headerFooter`: repeated top/bottom text becomes header and footer parts, with PAGE and NUMPAGES fields.
   - `document`: pages flow. A section holds every run of pages with the same size and header/footer, with a different first-page header where page 1 lacks it. The bottom margin is the PDF's own text area, so Word breaks pages in the same places. Hard page breaks stay only where a PDF page ended early (slides, chapter ends). It also places drawings: inline when nothing sits beside them, otherwise anchored to the paragraph above them so they move with the text. It also handles headings and bookmarks for internal links.
   - `pages`: rejoins what a natural page break cut, both a paragraph and a table that continues with the same columns. A header row repeated on the next page becomes Word's repeating header row.
   - `flow` (columns): newspaper columns that start and end on one page become a Word section with columns and column breaks. Columns cut by a page edge stay a borderless table.
   - `footnotes`: smaller text at the foot of a page, each note starting with a mark that also appears raised in the body, becomes Word footnotes. They're auto-numbered when the PDF numbers them 1, 2, 3...; otherwise the original marks are kept. A page whose notes can't all be matched keeps them as text.
3. **Write** (`src/docx/`). Hand-written WordprocessingML, zipped with fflate.

Vertical placement uses exact line spacing. A line box of height L puts its baseline `descent` above its bottom, and each paragraph's space-before reproduces the PDF's baseline positions (`layout/vertical.ts`).

## Known limits

- Fonts aren't embedded. Unusual fonts are substituted, with width correction where metrics are known (Arial, Times New Roman and Courier New stand-ins).
- Scanned pages without a text layer stay images, because there is no OCR. Pages with an OCR text layer keep the text and drop the scan.
- Maths: fractions, radicals, scripts, accents, n-ary operators with limits and delimiters become Word equations. Matrices, aligned multi-line environments (each line becomes its own equation) and stretchy delimiter sizing aren't reconstructed.
- LibreOffice is only an approximate preview for equations. It ignores the equation font size and the double-struck and upright styles, and it crashes on a few very dense maths pages. The files are valid; Word renders them as intended.
- Comments and form fields come through as plain text and drawings. Endnotes stay as text.
- Columns that continue onto the next page stay borderless tables, not Word columns.

## Development

Run these from this folder:

```bash
node scripts/convert.ts file.pdf [out.docx]        # convert one file
node scripts/compare.ts outDir a.pdf b.pdf ...     # convert, render the DOCX with LibreOffice, write side-by-side PNGs
OVERLAY=1 DPI=100 node scripts/compare.ts ...      # also write red/blue overlays of original vs converted
node scripts/dump.ts file.pdf [page]               # print the extracted page model
node scripts/debug-paras.ts file.pdf page          # print the laid-out paragraphs and tables
node scripts/debug-tables.ts file.pdf page         # print detected table grids
node scripts/debug-math.ts file.pdf page           # print the equations found, in a LaTeX-like form
node scripts/debug-mathlines.ts file.pdf page y0 y1 # lines before/after the maths pass in a band
node scripts/debug-glyphs.ts file.pdf page         # TeX font glyphs and the codes mupdf reports
node scripts/extract-pages.ts in.pdf out.pdf 3,5   # pull pages into a test file
```

`compare.ts` needs LibreOffice. Set `SOFFICE` to its `soffice.exe` if it isn't at the default path. LibreOffice only approximates Word. To check what Word will accept, validate output with the Open XML SDK validator.
