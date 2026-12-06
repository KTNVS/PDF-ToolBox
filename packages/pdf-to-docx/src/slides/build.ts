import type { Block, Cell, Drawing, Inline, Paragraph, PictureChild, RunStyle, Table, TextBoxDrawing } from "../doc.ts";
import type { PdfSource } from "../extract/document.ts";
import type { MuPdf } from "../extract/mupdfLoader.ts";
import { analyseDocument, emptyParagraph, hashBytes, type LayoutOptions } from "../layout/document.ts";
import { textBoxForRotated, type PlacedDrawing } from "../layout/figures.ts";
import { placedParagraphs, ruledTable } from "../layout/flow.ts";
import { mathToLatex } from "../markdown/latex.ts";
import { mathBlank, plainStyle, type TextDefaults } from "./common.ts";
import type { SlideDeck, SlideDrawing, SlideItem } from "./model.ts";

/** Moves a drawing (and a group's children) by (dx, dy). */
function shifted<T extends SlideDrawing>(d: T, dx: number, dy: number): T {
  if (d.kind === "group") return { ...d, x: d.x + dx, y: d.y + dy, children: d.children.map((c) => shifted(c, dx, dy)) };
  return { ...d, x: d.x + dx, y: d.y + dy };
}

/** A placed drawing in slide coordinates: pictures get the frame position the Word model keeps in their placement. */
function slideDrawing(pd: PlacedDrawing, dx: number, dy: number): SlideDrawing {
  const d: Drawing = pd.drawing;
  const [ox, oy] = pd.origin;
  if (d.kind === "picture") return { ...d, x: ox + dx, y: oy + dy };
  return shifted(d, ox - d.x + dx, oy - d.y + dy);
}

/**
 * Room to add at the end of ragged lines. Where the fit set the width (lines break as in the PDF
 * for text 0.6% narrower or wider), none. Otherwise 0.6%, as LibreOffice sets some fonts that much
 * wider than their advances, but not so much that the next line's first word would fit.
 */
function raggedSlack(p: Paragraph, c: { x0: number; x1: number }): number {
  return Math.min(0.006 * (c.x1 - c.x0), p.wrapRoom ?? Infinity);
}

/**
 * A text frame for one paragraph: the frame starts where its leftmost line can start (a hanging
 * marker), so indents become relative to the frame and the right indent becomes the frame's width.
 */
function textFrame(p: Paragraph, c: { x0: number; x1: number }, top: number, bottom: number, dx: number, dy: number): SlideItem {
  // Indents are by start and end (a right-to-left paragraph starts on the right). A negative end
  // indent is the fit widening the lines: the frame grows by as much.
  const hang = Math.min(0, p.firstLine);
  const start = p.indentLeft + hang;
  const slack = p.align === "left" ? raggedSlack(p, c) : 0;
  const x = p.bidi ? c.x0 + p.indentRight - slack : c.x0 + start;
  const right = p.bidi ? c.x1 - start : c.x1 - p.indentRight + slack;
  const shift = x - c.x0;
  p.indentLeft = -hang;
  p.indentRight = 0;
  p.tabs = p.tabs.map((t) => ({ ...t, pos: t.pos - shift })).filter((t) => t.pos > 0);
  return { kind: "text", x: x + dx, y: top + dy, width: Math.max(1, right - x), height: Math.max(1, bottom - top), paragraphs: [p] };
}

/** Equation images: sharp when a slide is projected or zoomed. */
const MATH_DPI = 300;
const MATH_PAD = 1;

interface PageAt {
  index: number;
  scale: number;
  dx: number;
  dy: number;
}

type MathInline = Extract<Inline, { type: "math" }>;

/** A transparent picture of the PDF's own rendering of an equation, at its place on the slide, with its LaTeX as the description. */
function equationPicture(i: MathInline, box: [number, number, number, number], src: PdfSource, page: PageAt): PictureChild {
  const [x0, y0, x1, y1] = box;
  const region: [number, number, number, number] = [x0 - MATH_PAD, y0 - MATH_PAD, x1 + MATH_PAD, y1 + MATH_PAD];
  const r = src.renderRegion(page.index, region, { dpi: MATH_DPI * page.scale, withoutText: false, transparent: true, inkOnly: true }, page.scale);
  return {
    kind: "picture",
    image: { key: hashBytes(r.png), data: r.png, mime: "image/png" },
    x: region[0] + page.dx,
    y: region[1] + page.dy,
    width: region[2] - region[0],
    height: region[3] - region[1],
    crop: null,
    rotation: 0,
    flipH: false,
    flipV: false,
    placement: { kind: "inline" },
    description: mathToLatex(i.nodes),
  };
}

/**
 * Slides can't hold equations, so each one becomes a picture at its place on the page. An inline
 * equation leaves a blank of its width in the text; a paragraph of display maths goes entirely.
 */
function equationPictures(p: Paragraph, src: PdfSource, d: TextDefaults, page: PageAt): { paragraph: Paragraph | null; pictures: PictureChild[] } {
  const pictures: PictureChild[] = [];
  let style: RunStyle | null = null;
  const strip = (list: Inline[]): Inline[] =>
    list.map((i): Inline => {
      if (i.type === "text") style = i.style;
      if (i.type === "link") return { ...i, children: strip(i.children) };
      if (i.type !== "math" || !i.box) return i;
      pictures.push(equationPicture(i, i.box, src, page));
      return mathBlank({ ...i, box: i.box }, style ?? plainStyle(d, { size: i.size, color: i.color }));
    });
  const inlines = strip(p.inlines);
  if (pictures.length === 0) return { paragraph: p, pictures };
  const visible = p.inlines.some((i) => (i.type === "text" && i.text.trim()) || i.type === "field" || i.type === "link" || (i.type === "math" && !i.box));
  return { paragraph: visible ? { ...p, inlines } : null, pictures };
}

/** Equations in table cells keep their text, with a picture for writers that show it instead (PPTX). */
function cellEquations(t: Table, src: PdfSource, page: PageAt): void {
  const mark = (list: Inline[]): Inline[] =>
    list.map((i): Inline => {
      if (i.type === "link") return { ...i, children: mark(i.children) };
      return i.type === "math" && i.box ? { ...i, picture: equationPicture(i, i.box, src, page) } : i;
    });
  for (const row of t.rows) for (const cell of row.cells) cell.blocks = cell.blocks.map((b) => (b.type === "p" ? { ...b, inlines: mark(b.inlines) } : b));
}

type TableItem = Extract<SlideItem, { kind: "table" }>;

/** The size of a paragraph's text. */
function textSize(p: Paragraph, d: TextDefaults): number {
  const text = p.inlines.find((i): i is Extract<Inline, { type: "text" }> => i.type === "text");
  return text?.style.size ?? p.markStyle?.size ?? d.size;
}

/** The height a block takes, from its spacing and exact lines (one line, plus one per break the text forces). */
function blockHeight(b: Block, d: TextDefaults): number {
  if (b.type === "table") return b.spaceBefore + b.rows.reduce((a, r) => a + r.height, 0);
  const lines = 1 + b.inlines.filter((i) => i.type === "break" || i.type === "softHyphen").length;
  const line = b.line.rule === "auto" ? b.line.value * textSize(b, d) * 1.2 : b.line.value;
  return b.spaceBefore + lines * line + b.spaceAfter;
}

/** Every cell that starts in its row, with its frame: left edge, top and height (merged rows included). */
function cellFrames(item: TableItem): { cell: Cell; x: number; y: number; height: number }[] {
  const t = item.table;
  const starts = t.rows.map((r) => {
    let g = 0;
    return r.cells.map((c) => (g += Math.max(1, c.gridSpan)) - Math.max(1, c.gridSpan));
  });
  const out: { cell: Cell; x: number; y: number; height: number }[] = [];
  let top = item.y;
  t.rows.forEach((row, ri) => {
    row.cells.forEach((cell, ci) => {
      if (cell.vMerge === "continue") return;
      const g = starts[ri]![ci]!;
      let height = row.height;
      for (let r = ri + 1; cell.vMerge === "restart" && r < t.rows.length; r++) {
        const k = starts[r]!.indexOf(g);
        if (k < 0 || t.rows[r]!.cells[k]!.vMerge !== "continue") break;
        height += t.rows[r]!.height;
      }
      out.push({ cell, x: item.x + t.columns.slice(0, g).reduce((a, b) => a + b, 0), y: top, height });
    });
    top += row.height;
  });
  return out;
}

/**
 * Slide tables can't nest: a table in a cell becomes a table of its own at its place in the cell.
 * A blank line as tall as the table keeps its room in the cell: Impress sizes ODP rows by their
 * content and skips empty lines. Returns the lifted tables, nested ones included.
 */
function liftNested(item: TableItem, d: TextDefaults): TableItem[] {
  const out: TableItem[] = [];
  for (const { cell, x, y: top, height } of cellFrames(item)) {
    if (!cell.blocks.some((b) => b.type === "table")) continue;
    let y = top + cell.margins.top;
    cell.blocks = cell.blocks.map((b): Block => {
      const h = blockHeight(b, d);
      if (b.type === "p") {
        y += h;
        return b;
      }
      const lifted: TableItem = { kind: "table", x: x + cell.margins.left + b.indent, y: y + b.spaceBefore, table: { ...b, indent: 0, spaceBefore: 0 } };
      out.push(lifted, ...liftNested(lifted, d));
      // The line stays inside the cell, so the row doesn't grow.
      const line = Math.max(1, Math.min(h - b.spaceBefore, top + height - cell.margins.bottom - y - b.spaceBefore));
      y += h;
      const blank: Inline = { type: "text", text: "\u00a0", style: plainStyle(d, { size: Math.min(d.size, line) }) };
      return { ...emptyParagraph(), spaceBefore: b.spaceBefore, line: { rule: "exact", value: line }, inlines: [blank] };
    });
  }
  return out;
}

/**
 * The layout puts a cell's text in place with its first paragraph's space before, which Impress
 * ignores. Text with about as much room below as above is centred; otherwise the space becomes
 * the cell's top margin.
 */
function alignCells(item: TableItem, d: TextDefaults): void {
  for (const { cell, height } of cellFrames(item)) {
    const first = cell.blocks[0];
    if (cell.vAlign !== "top" || first?.type !== "p" || first.spaceBefore <= 0 || first.inlines.length === 0) continue;
    const above = first.spaceBefore;
    const below = height - cell.margins.top - cell.margins.bottom - cell.blocks.reduce((a, b) => a + blockHeight(b, d), 0);
    // An exact line puts its leading above the text: centre the text, not the line.
    const lead = first.line.rule === "auto" ? 0 : Math.max(0, first.line.value - 1.15 * textSize(first, d));
    cell.blocks[0] = { ...first, spaceBefore: 0 };
    if (above > 1 && Math.abs(above + lead - below) <= Math.max(1.5, 0.15 * (above + lead + below))) {
      cell.vAlign = "center";
      cell.margins = { ...cell.margins, bottom: cell.margins.bottom + lead };
    } else cell.margins = { ...cell.margins, top: cell.margins.top + above };
  }
}

/**
 * Lays out PDF pages as slides: the same analysis as the Word layout (lines, tables, figures), but
 * every paragraph, table and drawing keeps its position on the page instead of flowing.
 */
export function buildSlideDeck(mupdf: MuPdf, src: PdfSource, indices: number[], options: LayoutOptions): SlideDeck {
  const A = analyseDocument(mupdf, src, indices, { ...options, footnotes: false, squeeze: false, bandRules: false });
  // The deck takes the most common page size.
  const sizes = new Map<string, { w: number; h: number; n: number }>();
  for (const a of A.analyses) {
    const k = `${Math.round(a.page.width)}x${Math.round(a.page.height)}`;
    const e = sizes.get(k) ?? { w: a.page.width, h: a.page.height, n: 0 };
    e.n++;
    sizes.set(k, e);
  }
  const size = [...sizes.values()].sort((a, b) => b.n - a.n)[0] ?? { w: 720, h: 540, n: 0 };
  const W = size.w;
  const H = size.h;

  const slides = A.analyses.map((a) => {
    options.signal?.throwIfAborted();
    const dx = (W - a.page.width) / 2;
    const dy = (H - a.page.height) / 2;
    const items: SlideItem[] = [];
    // Backgrounds, then figures, in painting order.
    for (const d of [...a.backgrounds].sort((p, q) => p.z - q.z)) items.push({ kind: "drawing", drawing: slideDrawing(d, dx, dy) });
    for (const d of [...a.drawings].sort((p, q) => p.z - q.z)) items.push({ kind: "drawing", drawing: slideDrawing(d, dx, dy) });
    const page: PageAt = { index: a.page.index, scale: a.page.scale, dx, dy };
    const d: TextDefaults = { font: A.bodyFont, size: A.bodySize, color: A.bodyColor };
    for (const t of a.tables) {
      const c = { x0: t.bbox[0], x1: t.bbox[2] };
      const { table } = ruledTable(t, c, t.bbox[1], A.flowCtx);
      const item: TableItem = { kind: "table", x: c.x0 + table.indent + dx, y: t.bbox[1] + table.spaceBefore + dy, table: { ...table, indent: 0, spaceBefore: 0 } };
      for (const it of [item, ...liftNested(item, d)]) {
        alignCells(it, d);
        cellEquations(it.table, src, page);
        items.push(it);
      }
    }
    // Text, headers and footers included (they are part of each page).
    const lines = [...a.lines, ...a.hf];
    if (lines.length > 0) {
      const c = { x0: Math.min(...lines.map((l) => l.bbox[0])), x1: Math.max(...lines.map((l) => l.bbox[2])) };
      for (const pp of placedParagraphs(lines, c, A.flowCtx, a.tables)) {
        const { paragraph, pictures } = equationPictures(pp.paragraph, src, d, page);
        // Text frames don't grow lines for the maths (now pictures): the text starts at its own top.
        const top = pictures.length > 0 && pp.textTop !== undefined ? pp.textTop : pp.top;
        if (paragraph) items.push(textFrame(paragraph, pp.c, top, pp.bottom, dx, dy));
        for (const pic of pictures) items.push({ kind: "drawing", drawing: pic });
      }
    }
    for (const f of a.rotated) {
      const tb: TextBoxDrawing | null = textBoxForRotated(f, {
        run: A.runCtx,
        raster: () => ({ png: new Uint8Array(), width: 0, height: 0 }),
        hashBytes,
        emptyParagraph,
      });
      if (tb) items.push({ kind: "drawing", drawing: shifted(tb, dx, dy) });
    }
    return { page: a.page.index, items };
  });

  return {
    width: W,
    height: H,
    slides,
    lists: A.flowCtx.lists,
    defaults: { font: A.bodyFont, size: A.bodySize, color: A.bodyColor },
    properties: { title: A.meta.title, author: A.meta.author, subject: A.meta.subject, keywords: A.meta.keywords },
    fonts: src.fonts?.files() ?? [],
  };
}
