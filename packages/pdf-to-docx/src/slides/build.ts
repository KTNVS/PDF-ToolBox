import type { Drawing, Inline, Paragraph, PictureChild, RunStyle, TextBoxDrawing } from "../doc.ts";
import type { PdfSource } from "../extract/document.ts";
import type { MuPdf } from "../extract/mupdfLoader.ts";
import { analyseDocument, emptyParagraph, hashBytes, type LayoutOptions } from "../layout/document.ts";
import { textBoxForRotated, type PlacedDrawing } from "../layout/figures.ts";
import { placedParagraphs, ruledTable } from "../layout/flow.ts";
import { mathToLatex } from "../markdown/latex.ts";
import { plainStyle, type TextDefaults } from "./common.ts";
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
 * A text frame for one paragraph: the frame starts where its leftmost line can start (a hanging
 * marker), so indents become relative to the frame and the right indent becomes the frame's width.
 */
function textFrame(p: Paragraph, c: { x0: number; x1: number }, top: number, bottom: number, dx: number, dy: number): SlideItem {
  const hang = Math.min(0, p.firstLine);
  const x = c.x0 + p.indentLeft + hang;
  // A negative right indent is the fit widening the lines: the frame grows by as much.
  const right = c.x1 - p.indentRight;
  const shift = x - c.x0;
  p.indentLeft = -hang;
  p.indentRight = 0;
  p.tabs = p.tabs.map((t) => ({ ...t, pos: t.pos - shift })).filter((t) => t.pos > 0);
  return { kind: "text", x: x + dx, y: top + dy, width: Math.max(1, right - x), height: Math.max(1, bottom - top), paragraphs: [p] };
}

/** Equation images: sharp when a slide is projected or zoomed. */
const MATH_DPI = 300;
const MATH_PAD = 1;

/**
 * Slides can't hold equations, so each one becomes a transparent picture of the PDF's own
 * rendering, at its place on the page, with its LaTeX as the picture's description. An inline
 * equation leaves a blank of its width in the text; a paragraph of display maths goes entirely.
 */
function equationPictures(
  p: Paragraph,
  page: { index: number; scale: number },
  src: PdfSource,
  d: TextDefaults,
  dx: number,
  dy: number,
): { paragraph: Paragraph | null; pictures: PictureChild[] } {
  const pictures: PictureChild[] = [];
  let style: RunStyle | null = null;
  const inlines: Inline[] = [];
  for (const i of p.inlines) {
    if (i.type === "text") style = i.style;
    if (i.type !== "math" || !i.box) {
      inlines.push(i);
      continue;
    }
    const [x0, y0, x1, y1] = i.box;
    const region: [number, number, number, number] = [x0 - MATH_PAD, y0 - MATH_PAD, x1 + MATH_PAD, y1 + MATH_PAD];
    const r = src.renderRegion(page.index, region, { dpi: MATH_DPI * page.scale, withoutText: false, transparent: true, inkOnly: true }, page.scale);
    pictures.push({
      kind: "picture",
      image: { key: hashBytes(r.png), data: r.png, mime: "image/png" },
      x: region[0] + dx,
      y: region[1] + dy,
      width: region[2] - region[0],
      height: region[3] - region[1],
      crop: null,
      rotation: 0,
      flipH: false,
      flipV: false,
      placement: { kind: "inline" },
      description: mathToLatex(i.nodes),
    });
    // A no-break space as wide as the equation (a space is about a quarter of the size).
    const base = style ?? plainStyle(d, { size: i.size, color: i.color });
    inlines.push({ type: "text", text: " ", style: { ...base, size: i.size, charSpacing: x1 - x0 - 0.25 * i.size, vertAlign: "baseline", position: 0 } });
  }
  if (pictures.length === 0) return { paragraph: p, pictures };
  const visible = p.inlines.some((i) => (i.type === "text" && i.text.trim()) || i.type === "field" || i.type === "link" || (i.type === "math" && !i.box));
  return { paragraph: visible ? { ...p, inlines } : null, pictures };
}

/**
 * Lays out PDF pages as slides: the same analysis as the Word layout (lines, tables, figures), but
 * every paragraph, table and drawing keeps its position on the page instead of flowing.
 */
export function buildSlideDeck(mupdf: MuPdf, src: PdfSource, indices: number[], options: LayoutOptions): SlideDeck {
  const A = analyseDocument(mupdf, src, indices, { ...options, footnotes: false, squeeze: false });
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
    for (const t of a.tables) {
      const c = { x0: t.bbox[0], x1: t.bbox[2] };
      const { table } = ruledTable(t, c, t.bbox[1], A.flowCtx);
      items.push({ kind: "table", x: c.x0 + table.indent + dx, y: t.bbox[1] + table.spaceBefore + dy, table: { ...table, indent: 0, spaceBefore: 0 } });
    }
    // Text, headers and footers included (they are part of each page).
    const lines = [...a.lines, ...a.hf];
    if (lines.length > 0) {
      const c = { x0: Math.min(...lines.map((l) => l.bbox[0])), x1: Math.max(...lines.map((l) => l.bbox[2])) };
      const d: TextDefaults = { font: A.bodyFont, size: A.bodySize, color: A.bodyColor };
      for (const pp of placedParagraphs(lines, c, A.flowCtx)) {
        const { paragraph, pictures } = equationPictures(pp.paragraph, a.page, src, d, dx, dy);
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
    return { items };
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
