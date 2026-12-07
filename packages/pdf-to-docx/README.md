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
  embedFonts: true,        // embed the PDF's own fonts where Word has no such font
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
   - for a tagged PDF (one with a structure tree), each character's place in it: `extract/structure.ts` reads mupdf's structured text with its structure elements and tags every character with its block element (P, H1-H6, list label or body, table cell, caption), list item and depth, table row and cell, and figure

   Everything goes into `PageModel` (`src/model.ts`), in points with a top-left origin. Pages over 22 in are scaled down to Word's limit.

   `extract/fonts.ts` collects the PDF's embedded font programs and the glyph that drew each character, matched by font and origin from the device's text walk. Ligature glyphs are left out.
2. **Fonts** (`src/fontfile/`) rebuild those programs as TrueType fonts for the DOCX:
   - It reads TrueType/OpenType (`sfnt.ts`, with composites flattened), bare CFF including CID-keyed fonts (`cff.ts`, a Type 2 charstring interpreter), Type 1 (`type1.ts`, eexec decryption, flex and seac), and Type 3 fonts whose glyphs are filled paths (`type3.ts`: Chrome and Edge write OpenType CFF and variable fonts this way, matplotlib its text). A Type 3 glyph drawn with an image, text or a form has no outline.
   - Cubic outlines become quadratic ones (`outline.ts`).
   - `ttf.ts` writes an unhinted TrueType subset. Its cmap holds the characters as the converter outputs them (TeX codes already decoded), and its advances are the PDF's widths. The space glyph is synthesised when the PDF never drew one.
   - Fonts are grouped into Word's four-style families. Names come from the name table, the CFF/Type 1 FamilyName and Weight, or the PostScript name. TeX fonts get their own names (cmbx12 becomes "CM Roman 12" Bold). Subsets of the same font are merged.
   - Every family name ends with a four-letter tag hashed from the document's fonts and characters ("Nimbus Roman No9 L WSRQ"). Word keeps an embedded font loaded after its document closes, and sets a later document's font of the same name in that first subset: two converted papers opened in one Word session would otherwise share glyphs and widths (the second rewraps; 1706.03762 went from 15 to 18 pages after 0-intro). JSON output names the family without the tag.
   - It skips fonts Word already has (the PDF font is the Office font it maps to), symbol and maths fonts, bitmap Type 3 fonts, blank "glyphless" OCR fonts, and fonts whose OS/2 `fsType` forbids editable embedding (restricted, or preview & print only).
   - `docx/fonts.ts` obfuscates them (ECMA-376 17.8.1) into `word/fonts/*.odttf` and writes `fontTable.xml`. Each family carries an `altName` (the Office font it would otherwise map to) and a generic class, for viewers that can't use embedded fonts.
3. **Layout** (`src/layout/`) recovers structure and builds a `WordDocument` (`src/doc.ts`):
   - `lines`: same-baseline fragments become visual lines. Bullets drawn as vector dots become bullet characters.
   - `graphics` / `decorations`: rules and boxes are classified. Pieces of one rule join up (tables are often drawn a cell border at a time); pieces on the same line that don't touch stay apart. Rules under or through text become underline or strike-through, and small boxes behind text become highlight.
   - `tables`: ruled grids with merged cells, booktabs tables (horizontal rules only), and tables made only of cell shading. Borders and fills come from the vector graphics.
   - `figures`: remaining graphics are clustered into figures, and labels and rotated text are absorbed. A figure becomes a Word group of shapes, pictures and text boxes. It is rasterised only when shapes can't reproduce it (shadings, soft masks, clipped paths, huge plots).
   - `flow`: XY-cut segmentation into columns and grids, which become layout tables.
   - `floats`: a picture or a boxed aside with two or more lines of text beside it, all on one side and close to it (a CSS float, LaTeX's wrapfigure), is anchored with square wrapping (Word's `wrapSquare`, Writer's frame wrap), so the paragraphs around it stay whole and keep flowing around it when edited. It may stand clear of the column's edge, the text beside it may run on under it or end before its foot, and a page can have several (on either side, or stacked). Floats are looked for column by column as the flow is laid out, so one inside a newspaper column wraps that column's text; a boxed aside found to be one becomes a text box with its fill and border. The lines beside a float are laid out as if it weren't there, starting at its wrap edge; the gap to the text and the bottom wrap distance (midway between the last line beside it and the next line) come from the PDF. Word counts a paragraph's space before as part of its first line when wrapping, so a paragraph that starts under a float has that space moved to the end of the paragraph above. A candidate with anything else beside it (a table, columns, text laid out before it was found) is left an ordinary anchored drawing, with the text beside it indented clear of it, and so is one with a list item or indented text beside it: Word starts every line beside a left float at its edge, taking up the paragraph's own indent there (LibreOffice adds it), and sets a list item's lines beside a right float outside its hanging indent.
   - `paragraphs`: alignment, indents, exact line pitch, spacing, tab stops, leaders, soft hyphens and right-to-left text. A justified block narrower than the column (an indented abstract or quotation) is found from lines sharing both edges, allowing for punctuation that margin kerning pushes past the edge.
   - `fit`: nudges width and letter spacing so Word's greedy wrapping breaks lines where the PDF does. It simulates Word: its fonts at its half-point sizes (9.695pt text is 9.5pt in Word), and in justified paragraphs spaces that squeeze by up to 20% to fit a word (LibreOffice squeezes 25%; a fit must hold for both). TeX's paragraph-wide line breaking can leave one line loose and the next tight, which no single setting fits. Each line then gets its own letter spacing, as it also does in Word documents whenever that changes the text less than spacing the whole paragraph to suit one line. Lines beside a float get the width the float leaves them.
   - `fonts`: uses the embedded font where there is one to embed. Otherwise it maps the PDF font to an Office family and corrects widths with metric-compatible base-14 metrics. Run letter spacing is computed from the widths Word will use either way.
   - `math`: rebuilds mathematics as Word equations (OMML). It decodes TeX's font encodings (`extract/texfonts.ts`; it also corrects ToUnicode maps that give maths italic ϵ as "ǫ" and μ as the micro sign), then builds accents, radicals, fractions (innermost first), big operators with limits, and grids from glyph geometry and rules. Each row's baselines are parsed into sub- and superscripts. Display lines become equation paragraphs; a numbered one is a borderless three-cell row so the number sits at the right margin. Display lines one under the next with a relation sign at one place (`align`, `eqnarray`) become one equation array aligned there, unless every row starts at one place too (lines set flush left whose signs line up only by chance); numbers on its rows stand in an array of invisible copies of the rows (`m:phant`) in the number cell, so each lines up with its row. Inline maths becomes an equation only where it has structure; plain symbols stay text runs so prose wraps as in the PDF. Telling the structures apart:
     - Tall delimiters TeX stacks from extension-font pieces (⎡ ⎢ ⎣, ⎧ ⎨ ⎩ ⎪, repeated bars) become one delimiter, sized by its pieces; a single big glyph's height follows from its width. Delimiters pair as TeX pairs them, inner pairs first. Rows between a pair, or after a left brace alone, make a matrix or cases (`m:m` in `m:d`): rows are baselines of full-size type, columns are where every row leaves a gap as wide as TeX's between columns, and gaps set by hand inside a cell stay as spaces. A pair around one row becomes a stretchy delimiter (`m:d`) around it. Periods stacked straight or diagonally are ⋮ and ⋱.
     - A radical's overbar is the highest bar starting at its sign (a fraction opening the radicand starts there too), and an index sits below the overbar's height. The radicand takes the scripts hanging below its row.
     - A numerator or denominator is the rows next to its bar that touch each other, plus the big operators and delimiters whose rows run through them. A row stops counting when ink beside it on the same baseline is running text. Ink that belongs to a structure beside the bar on the same line doesn't count: what lies over or under another bar at its height, a big operator's limits, what lies between big delimiters the bar is outside of (a matrix beside ∂y/∂x), and scripts of the bar's line (θ* beside β₁ᵗ). In a matrix the rows lie close, so a further row larger than those taken must overlap them, and one sitting on (or hanging under) another bar is that bar's.
     - A fraction is sized like the glyphs beside it, so one in an exponent stays a script (ϵ^{−½}). Operators side by side take the limit centred on each, and a display integral's limit joins it however low it hangs.
   - `lists`: turns markers into real Word numbering. Compound numbers ("1.1", "1.2.1") become levels that show the numbers above them ("%1.%2"), and the numbering continues across pages; a lone numbered heading keeps its typed number. Slides and Markdown number one level at a time, so they write a compound label as text.
   - `headerFooter`: repeated top/bottom text becomes header and footer parts. A number becomes a PAGE field only when it is a whole token that follows the page number on every page (so phone numbers and codes stay text), and NUMPAGES only beside one. Headers that alternate between even and odd pages become Word's even/odd headers. A rule under the header or over the footer becomes the part's border (a paragraph's, or the cells' of a two-sided band), so it doesn't stretch the text area: footnotes then sit at the PDF's place, clear of the footer. An export of some pages starts the numbering at the first page's own number.
   - `document`: pages flow. A section holds every run of pages with the same size and header/footer, with a different first-page header where page 1 lacks it. The bottom margin is the PDF's own text area, so Word breaks pages in the same places. Hard page breaks stay only where a PDF page ended early (slides, chapter ends). It also places drawings: inline when nothing sits beside them, otherwise anchored to the paragraph above them so they move with the text. It also handles headings (from the PDF's outline when it has a usable one, otherwise by size and weight, also inside layout tables) and bookmarks for internal links. A page that continues the last one and opens with a figure keeps the figure's space in an empty line that holds the figure, so overflow from the previous page pushes the figure down instead of running under it.
   - `pages`: rejoins what a natural page break cut, both a paragraph and a table that continues with the same columns. A header row repeated on the next page becomes Word's repeating header row.
   - `flow` (columns): newspaper columns that start and end on one page become a Word section with columns and column breaks. Columns cut by a page edge stay a borderless table.
   - `footnotes`: smaller text at the foot of a page, each note starting with a mark that also appears raised in the body, becomes Word footnotes. They're auto-numbered when the PDF numbers them 1, 2, 3...; otherwise the original marks are kept. A page whose notes can't all be matched keeps them as text. Where the notes stand in two columns, a line continues the last note in its own column, and a note in the right column is laid out in that column. Notes, like headers and footers, keep their links, underlines and maths.
4. **Write** (`src/docx/`). Hand-written WordprocessingML, zipped with fflate. The same `WordDocument` also feeds:
   - `src/odt/`: OpenDocument text. Sections become master pages (or column sections), equations become formula objects (MathML), and the PDF's fonts are embedded. `settings.xml` carries the compatibility options LibreOffice sets for an imported DOCX, and justified paragraphs get its word-spacing minimum, so lines break as the layout fitted them for Word.
   - `src/markdown/`: GitHub-flavoured Markdown with LaTeX maths (`$…$`, `$$…$$`), pipe tables and images under `images/`.
   - `src/text/`: plain text in reading order, equations as Unicode, footnotes at the end.
   - `src/json/`: every page broken into its elements (see JSON below).
   - The images export renders every page to PNG, JPEG or SVG (text as shapes) with mupdf, in a zip (only SVG is compressed); WebP goes through an `encode` callback the caller supplies (the app uses `OffscreenCanvas`).
   - `src/slides/`: `build.ts` lays each page out as a slide (`SlideDeck`, positioned text frames, tables and drawings), written by `pptx.ts` (PresentationML) and `odp.ts` (OpenDocument presentation, reusing the ODT paragraphs).
   - `src/export/print.ts`: print mode, one image per page, for DOCX, ODT, PPTX and ODP. Text, JSON and image exports ignore `mode`.

Vertical placement uses exact line spacing. A line box of height L puts its baseline `descent` above its bottom, and each paragraph's space-before reproduces the PDF's baseline positions (`layout/vertical.ts`).

## JSON

`format: "json"` writes `{ format: "pdf-toolbox/document", version: 1, metadata, defaults, pages }`. Each page has its `page` number, `width` and `height` (points) and `elements` in reading order. Every element has a `box` (`[x0, y0, x1, y1]`, points from the page's top-left):

- `heading` (`level`, `text`, `runs`), `paragraph` (`text`, `align`, `runs`), `listItem` (`level`, `label`, `ordered`, `text`, `runs`), and `header` / `footer` for the page's running header and footer.
- `equation` (`latex`) for display maths; inline maths is `$…$` in `text` and `{ math }` in `runs`.
- `table` (`rows` of `{ text, colSpan?, rowSpan? }`; merged-over cells are left out) and `image` (`description` when the PDF gives one).

A run is `{ text }` plus only what differs from `defaults`: `font`, `size`, `bold`, `italic`, `underline`, `strike`, `smallCaps`, `script` (`"super"` / `"sub"`), `color`, `link`.

## Tagged PDFs

Word, PowerPoint, Chrome, InDesign and LibreOffice usually export tagged PDFs; LaTeX and scanners usually don't. Where tags exist, they replace guesses:

- Headings: when the PDF tags any heading, exactly the tagged ones are headings, at their tagged levels (Title on top).
- Paragraphs: lines of two different block elements are never joined, and inside one element a line starting with a number or amount doesn't start a new paragraph. Text of two elements on one baseline (two table cells) stays apart, and the words of one element on a baseline stay one line however loosely they are justified. PowerPoint tags each line broken by hand as an element of its own, so those lines become paragraphs of one line each, set at the original line pitch.
- Lists: a tagged label is a list marker however close it sits to its text, and a list item's further paragraphs don't end the list.
- Tables: Table, TR and TD/TH make a table even without any rules; TH marks the header row.
- Figures: text tagged inside a Figure (its labels, captions aside) goes into the drawing, and text tagged outside any figure is never pulled into one.

Text the tags leave out (artifacts) and pages without tags fall back to the layout analysis. `tags: false` ignores the tags.

## Known limits

- Fonts are embedded only where the PDF embeds a usable program. Bitmap Type 3 fonts (old TeX output), fonts the PDF doesn't embed and fonts whose licence forbids editable embedding fall back to Office fonts. The embedded fonts are subsets: characters the PDF never used fall back to another font when typed. Hinting is dropped. Ligature glyphs are not kept, so "fi" is drawn as two letters.
- Word for Windows and Mac load embedded fonts. Microsoft says documents with embedded fonts display on every Office platform, but Word for the web hasn't been tested here. Where a viewer ignores them, the font table's `altName` points it to the Office font the converter would otherwise have used.
- Scanned pages without a text layer stay images, because there is no OCR. Pages with an OCR text layer keep the text and drop the scan.
- Maths: fractions, radicals, scripts, accents, n-ary operators with limits, stretchy delimiters, matrices and cases become Word equations, and display rows aligned at a relation one equation array. Rows align at one relation only (the leftmost all rows share), and a row continued by an operator other than a relation (`+ b`) stays a line of its own. Columns set far apart (`eqnarray`'s `&=&`) can be split into pieces before the maths is read; those keep their places but aren't one equation. Matrix columns are found from gaps, so columns spaced by hand rather than with `&` stay one cell with spaces in it. LibreOffice centres every column of an array: in a DOCX it doesn't align the rows of an equation array and puts row numbers only near their rows; in an ODT the relation signs get a column of their own so they line up, with the sides centred beside them.
- LibreOffice is only an approximate preview for equations. It ignores the equation font size and the double-struck and upright styles, and it crashes on a few very dense maths pages. The files are valid; Word renders them as intended. Its larger inline equations make lines taller and wider, so maths-heavy papers run a few pages long in the preview (with equations flattened to text, the Attention paper keeps all 15 of its pages).
- Word also gives a line holding an inline equation more height than the PDF's line pitch: it ignores exact line spacing for equations, and its fractions and radicals (Cambria Math) are taller than TeX's. Pages dense with inline maths therefore run long in Word too: math_0211159 takes 41 pages of 39 (1412.6980 and the Attention paper fit their 15). Writing small inline fractions skewed (¹⁄₂) or turning on Word's small fractions doesn't win that back.
- LibreOffice's squeezing of justified lines sometimes misbehaves where a line has a letter-spaced run: it breaks a line early, runs a line past the margin, or (rarely) breaks inside a word.
- Comments and form fields come through as plain text and drawings. Endnotes stay as text.
- Columns that continue onto the next page stay borderless tables, not Word columns.
- ODT: a justified line now and then breaks one word differently from the DOCX in LibreOffice. Equations are formula objects that LibreOffice lays out itself, so they differ more from the PDF than Word's do.
- Slides (PPTX, ODP): equations (also in links, and in PPTX table cells; ODP keeps those as formula text) become transparent pictures of the PDF's own rendering (300 dpi), with their LaTeX as the picture's description; an inline one leaves a blank of its width in the text. They can't be edited as maths. A line holding a tall inline equation doesn't grow, so the picture can touch the line below.
- Slide text frames are sized so lines break as in the PDF even when the reader sets text up to 0.6% narrower or wider than its advances (LibreOffice sets Arial at 28 pt 0.24% narrower). A paragraph holding an inline equation keeps 0.6% of spare room instead, since renderers size the equation's blank less exactly than text. PPTX runs ask for kerning where PowerPoint has the PDF's own font and the PDF kerned it (Calibri printed by a browser, which PowerPoint would otherwise set 0.6% wider); a substitute font's kerning would differ from the PDF's, so it stays off there.
- PowerPoint sets exact line spacing in whole points (14.5 pt lines come out 15 pt apart). Where rounding up would run a long paragraph into the text below it, the PPTX uses the whole point below, so such a paragraph ends slightly higher than in the PDF.
- PowerPoint sets any run with a baseline offset at 2/3 of its size (LibreOffice at 58%). Text the PDF raises or lowers (scripts) is written at 1.5 times its size so PowerPoint shows the PDF's size; LibreOffice shows it 13% smaller.
- PPTX embeds the PDF's fonts as Embedded OpenType (`ppt/fonts/*.fntdata`), the form PowerPoint saves; LibreOffice reads them from 25.8, and PowerPoint draws them (11-embedded-fonts renders in its own fonts, which carry the document tag, so they can't be installed copies). ODP embeds them as TrueType. Fonts the PDF only names (not embedded) depend on what the reader has installed, in every format.
- LibreOffice chooses left and right pages by physical page, so an ODT whose numbering starts on an even page has its even and odd headers swapped to match; a reader that goes by page number would show them the other way round.
- Floats: a figure with its caption under it in the wrapped area (most LaTeX wrapfigures, such as arXiv 2006.07733's Figure 1) isn't square-wrapped: the caption and the text beside it are laid out as side-by-side columns (in that paper, a Word section with two columns, the figure anchored over the second). A float inside a table cell or beside a table, or with a list item or indented text beside it, keeps the text beside it indented clear of it. Slides keep the text beside a picture or boxed aside apart from the text below it.
- Bullets the PDF draws as shapes become font bullets at the text's size, which can look smaller than the original.
- Markdown and plain text have no layout: borderless tables of running text (columns, including columns cut by a page break) are read cell by cell as paragraphs, a paragraph cut by a column end is joined back up, and page headers and footers are left out.

## Development

Run these from this folder:

```bash
node scripts/convert.ts file.pdf [out.docx]        # convert one file; out.odt, .md, .pptx or .odp picks the format, --print gives page images
node scripts/compare.ts outDir a.pdf b.pdf ...     # convert, render the DOCX with LibreOffice, write side-by-side PNGs
OVERLAY=1 DPI=100 node scripts/compare.ts ...      # also write red/blue overlays of original vs converted
EMBED=0 node scripts/compare.ts ...                # the same without embedded fonts
FORMAT=odt node scripts/compare.ts ...             # the same for ODT, PPTX or ODP (one slide per page); PRINT=1 for page images
TAGS=0 node scripts/compare.ts ...                 # ignore a tagged PDF's structure (also for regress.ts and debug-paras.ts)
node scripts/dump.ts file.pdf [page]               # print the extracted page model
node scripts/debug-paras.ts file.pdf page          # print the laid-out paragraphs and tables
node scripts/debug-tables.ts file.pdf page         # print detected table grids
node scripts/debug-math.ts file.pdf page           # print the equations found, in a LaTeX-like form
node scripts/debug-mathlines.ts file.pdf page y0 y1 # lines before/after the maths pass in a band
node scripts/debug-glyphs.ts file.pdf page         # TeX font glyphs and the codes mupdf reports
node scripts/debug-fonts.ts file.pdf [outDir]      # fonts to embed; with outDir, the .ttf files and a sample image
node scripts/extract-pages.ts in.pdf out.pdf 3,5   # pull pages into a test file
node scripts/regress.ts outDir [a.pdf ...]          # every test PDF to DOCX, ODT, PPTX and ODP, rendered and scored (pages, lines kept)
node scripts/regress.ts --diff baseDir newDir      # what changed between two runs
RENDERER=office node scripts/regress.ts ...        # DOCX in Word, PPTX in PowerPoint (office-render.ps1; unlicensed Office works)
```

`compare.ts` and `regress.ts` need LibreOffice. Set `SOFFICE` to its `soffice.exe` if it isn't at the default path. LibreOffice only approximates Word. To check what Word will accept, validate output with the Open XML SDK validator in `tools/oxv` (`dotnet build -c Release -o out` there, then `out/oxv.exe file.docx`).
