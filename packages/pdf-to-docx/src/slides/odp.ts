import type { Border, Cell, GroupDrawing, ListDef, Paragraph, Table, TextBoxDrawing } from "../doc.ts";
import { EXPORT_MIME } from "../mime.ts";
import { blocksXml, borderValue, pictureXml, shapeXml, textBoxXml, textProps } from "../odt/body.ts";
import { dashesXml, embedFonts, fontDeclsXml, metaXml, ODF_NS, ODF_VERSION, OdtPackage, XML_DECL, zipOdf, type OdtContext } from "../odt/package.ts";
import { color, pt, StyleSet } from "../odt/styles.ts";
import { Numbering, plainStyle, singleLine } from "./common.ts";
import type { Slide, SlideDeck, SlideDrawing, SlideItem } from "./model.ts";

/**
 * OpenDocument presentation writer: one draw:page per slide on a single blank master page.
 * Text frames, tables, pictures and shapes are plain drawing objects (no presentation placeholders).
 * Text reuses the ODT writer's paragraphs, in its "inside a shape" mode with lists allowed.
 */

/** Slide paragraphs carry no named styles: Impress has none of Writer's. */
function plain(paragraphs: Paragraph[]): Paragraph[] {
  return paragraphs.map((p) => ({ ...p, styleId: null, section: null }));
}

const layer = ' draw:layer="layout"';

/** A text frame with no insets that never grows (Impress's own frame style has a border and padding). */
function frameXml(ctx: OdtContext, box: { x: number; y: number; width: number; height: number }, paragraphs: Paragraph[], wrap: boolean, fill: string | null, border: Border | null): string {
  const stroke = border ? ` draw:stroke="solid" svg:stroke-color="${color(border.color)}" svg:stroke-width="${pt(border.width)}"` : ' draw:stroke="none"';
  const style = ctx.styles.style(
    "graphic",
    "gr",
    "",
    `<style:graphic-properties${stroke}${fill ? ` draw:fill="solid" draw:fill-color="${color(fill)}"` : ' draw:fill="none"'}` +
      ' fo:min-height="0pt" fo:padding-top="0pt" fo:padding-bottom="0pt" fo:padding-left="0pt" fo:padding-right="0pt"' +
      ` draw:textarea-vertical-align="top" draw:auto-grow-height="false" draw:auto-grow-width="false" fo:wrap-option="${wrap ? "wrap" : "no-wrap"}"/>`,
  );
  const body = blocksXml(plain(paragraphs), ctx) || "<text:p/>";
  return (
    `<draw:frame draw:style-name="${style}"${layer} svg:x="${pt(box.x)}" svg:y="${pt(box.y)}" svg:width="${pt(Math.max(1, box.width))}" svg:height="${pt(Math.max(1, box.height))}">` +
    `<draw:text-box>${body}</draw:text-box></draw:frame>`
  );
}

function textFrameXml(item: Extract<SlideItem, { kind: "text" }>, ctx: OdtContext, d: SlideDeck["defaults"]): string {
  return frameXml(ctx, item, item.paragraphs, !singleLine(item.paragraphs, item.height, d), null, null);
}

/** A text box: an upright one is a frame that doesn't wrap (as in PPTX), a turned one a rectangle. */
function textBoxFrameXml(b: TextBoxDrawing, ctx: OdtContext): string {
  const blocks = b.blocks.map((p) => ({ ...p, inlines: p.inlines.filter((i) => i.type !== "drawing") }));
  if (b.rotation % 360 === 0 && b.vertical === "horz") return frameXml(ctx, b, blocks, false, b.fill, b.border);
  return textBoxXml({ ...b, blocks: plain(blocks) }, ctx, { x: b.x, y: b.y }, { attrs: layer, props: "" }, true);
}

function drawingXml(d: SlideDrawing, ctx: OdtContext): string {
  switch (d.kind) {
    case "shape":
      return shapeXml(d, ctx, { x: d.x, y: d.y }, { attrs: layer, props: "" });
    case "picture":
      return pictureXml(d, ctx, { x: d.x, y: d.y }, { attrs: layer, props: "" });
    case "textbox":
      return textBoxFrameXml(d, ctx);
    case "group":
      return groupXml(d, ctx);
  }
}

function groupXml(g: GroupDrawing, ctx: OdtContext): string {
  // Children are in slide coordinates already.
  const children = g.children.map((c) => drawingXml(c, ctx)).join("");
  return children ? `<draw:g>${children}</draw:g>` : "";
}

// --- Tables: Impress cells keep fill and padding in graphic properties, borders in paragraph ones.

function cellStyle(cell: Cell, ctx: OdtContext): string {
  const m = cell.margins;
  const fill = cell.shading ? ` draw:fill="solid" draw:fill-color="${color(cell.shading)}"` : ' draw:fill="none"';
  const valign = cell.vAlign === "center" ? "middle" : cell.vAlign;
  let borders = "";
  for (const side of ["top", "bottom", "left", "right"] as const) {
    const b = cell.borders[side];
    borders += ` fo:border-${side}="${b ? borderValue(b) : "none"}"`;
  }
  return ctx.styles.style(
    "table-cell",
    "ce",
    "",
    `<style:graphic-properties${fill} draw:textarea-vertical-align="${valign}" fo:padding-top="${pt(m.top)}" fo:padding-bottom="${pt(m.bottom)}" fo:padding-left="${pt(m.left)}" fo:padding-right="${pt(m.right)}"/>` +
      `<style:paragraph-properties${borders}/>`,
  );
}

function tableXml(item: Extract<SlideItem, { kind: "table" }>, ctx: OdtContext, d: SlideDeck["defaults"]): string {
  const t: Table = item.table;
  const rows = t.rows.filter((r) => r.cells.length > 0);
  const n = t.columns.length;
  if (rows.length === 0 || n === 0) return "";
  let x = "<table:table>";
  for (const w of t.columns) {
    x += `<table:table-column table:style-name="${ctx.styles.style("table-column", "co", "", `<style:table-column-properties style:column-width="${pt(Math.max(0.5, w))}"/>`)}"/>`;
  }
  // Grid start of every cell, then how many rows each vertical merge spans.
  const starts = rows.map((r) => {
    let g = 0;
    return r.cells.map((c) => {
      const s = g;
      g += Math.max(1, c.gridSpan);
      return s;
    });
  });
  const rowSpan = (ri: number, g: number): number => {
    let k = 1;
    for (let r = ri + 1; r < rows.length; r++) {
      const i = starts[r]!.indexOf(g);
      if (i < 0 || rows[r]!.cells[i]!.vMerge !== "continue") break;
      k++;
    }
    return k;
  };
  // Impress gives a cell without text (with or without a paragraph) its default 18 pt line, which
  // can make the row taller: such a cell holds a no-break space at the text size that fits it.
  const blank = (room: number) => {
    const style = ctx.styles.style("text", "T", "", `<style:text-properties${textProps(plainStyle(d, { size: Math.min(d.size, Math.max(1, room / 1.2)) }), ctx)}/>`);
    return `<text:p><text:span text:style-name="${style}">\u00a0</text:span></text:p>`;
  };
  rows.forEach((row, ri) => {
    const rs = ctx.styles.style("table-row", "ro", "", `<style:table-row-properties style:row-height="${pt(Math.max(0.5, row.height))}"/>`);
    x += `<table:table-row table:style-name="${rs}">`;
    let used = 0;
    row.cells.forEach((cell, ci) => {
      const span = Math.max(1, Math.min(cell.gridSpan, n - used));
      used += span;
      if (span <= 0) return;
      if (cell.vMerge === "continue") {
        x += "<table:covered-table-cell/>".repeat(span);
        return;
      }
      let attrs = ` table:style-name="${cellStyle(cell, ctx)}"`;
      if (span > 1) attrs += ` table:number-columns-spanned="${span}"`;
      if (cell.vMerge === "restart") {
        const down = rowSpan(ri, starts[ri]![ci]!);
        if (down > 1) attrs += ` table:number-rows-spanned="${down}"`;
      }
      // The deck has no nested tables: they are lifted out into tables of their own.
      const body = blocksXml(plain(cell.blocks.filter((b): b is Paragraph => b.type === "p")), ctx);
      const text = /<text:(s|tab|line-break)\b|>[^<]/.test(body);
      x += `<table:table-cell${attrs}>${text ? body : blank(row.height - cell.margins.top - cell.margins.bottom)}</table:table-cell>`;
      x += "<table:covered-table-cell/>".repeat(span - 1);
    });
    for (; used < n; used++) x += `<table:table-cell>${blank(row.height)}</table:table-cell>`;
    x += "</table:table-row>";
  });
  x += "</table:table>";
  const width = t.columns.reduce((a, b) => a + b, 0);
  const height = rows.reduce((a, r) => a + r.height, 0);
  return `<draw:frame${layer} svg:x="${pt(item.x)}" svg:y="${pt(item.y)}" svg:width="${pt(width)}" svg:height="${pt(height)}">${x}</draw:frame>`;
}

/** Writes an OpenDocument presentation (.odp) from a slide deck. */
export function writeOdp(deck: SlideDeck): Uint8Array {
  const pkg = new OdtPackage();
  const d = deck.defaults;
  pkg.font(d.font);
  const styles = new StyleSet("");
  const slides: Slide[] = deck.slides.length > 0 ? deck.slides : [{ items: [] }];
  // Slides are named after their PDF page; Impress links to a slide by name, but not by the
  // default names ("pageN" is read as one).
  const names: string[] = [];
  const byPage = new Map<number, string>();
  slides.forEach((s, i) => {
    const page = s.page ?? i;
    let name = `Page ${page + 1}`;
    for (let k = 2; names.includes(name); k++) name = `Page ${page + 1} (${k})`;
    names.push(name);
    if (!byPage.has(page)) byPage.set(page, name);
  });
  const ctx: OdtContext = {
    pkg,
    styles,
    // Impress doesn't take text defaults from the default style everywhere (table cells use its
    // own), so every run states its font, size and colour.
    d: { font: "", size: -1, color: "" },
    lists: new Map<number, ListDef>(deck.lists.map((l) => [l.numId, l])),
    // Slide lists are placed by each paragraph's own indents.
    listIndents: new Map(),
    notes: null,
    inShape: true,
    slides: {
      numbering: new Numbering(deck.lists),
      // Page bookmarks are "page_N"; a link to a page that isn't exported is dropped.
      slideFor: (anchor) => byPage.get(Number(/^page_(\d+)$/.exec(anchor)?.[1]) - 1) ?? null,
    },
  };

  let pages = "";
  slides.forEach((s, i) => {
    let inner = "";
    for (const it of s.items) {
      if (it.kind === "text") inner += textFrameXml(it, ctx, d);
      else if (it.kind === "table") inner += tableXml(it, ctx, d);
      else inner += drawingXml(it.drawing, ctx);
    }
    pages += `<draw:page draw:name="${names[i]}" draw:style-name="dp1" draw:master-page-name="Default">${inner}</draw:page>`;
  });

  const embedded = embedFonts(pkg, deck.fonts);
  for (const f of deck.fonts) pkg.font(f.family);
  const fonts = fontDeclsXml(pkg, embedded);
  const f = pkg.font(d.font).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const sz = pt(d.size);

  const stylesXml =
    XML_DECL +
    `<office:document-styles ${ODF_NS} office:version="${ODF_VERSION}">` +
    fonts +
    "<office:styles>" +
    '<style:default-style style:family="graphic"><style:graphic-properties draw:stroke="none" draw:fill="none" draw:shadow="hidden"/>' +
    '<style:paragraph-properties style:writing-mode="lr-tb" style:tab-stop-distance="36pt"/>' +
    `<style:text-properties style:font-name="${f}" style:font-name-asian="${f}" style:font-name-complex="${f}" fo:font-size="${sz}" style:font-size-asian="${sz}" style:font-size-complex="${sz}" fo:color="${color(d.color)}" fo:language="en" fo:country="US" style:letter-kerning="false"/></style:default-style>` +
    '<style:style style:name="Standard" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/></style:style>' +
    dashesXml(pkg) +
    "</office:styles>" +
    "<office:automatic-styles>" +
    `<style:page-layout style:name="PM1"><style:page-layout-properties fo:margin-top="0pt" fo:margin-bottom="0pt" fo:margin-left="0pt" fo:margin-right="0pt" fo:page-width="${pt(deck.width)}" fo:page-height="${pt(deck.height)}" style:print-orientation="${deck.width >= deck.height ? "landscape" : "portrait"}"/></style:page-layout>` +
    '<style:style style:name="Mdp1" style:family="drawing-page"><style:drawing-page-properties draw:background-size="full" draw:fill="solid" draw:fill-color="#ffffff"/></style:style>' +
    "</office:automatic-styles>" +
    '<office:master-styles><style:master-page style:name="Default" style:page-layout-name="PM1" draw:style-name="Mdp1"/></office:master-styles>' +
    "</office:document-styles>";

  const content =
    XML_DECL +
    `<office:document-content ${ODF_NS} office:version="${ODF_VERSION}">` +
    fonts +
    "<office:automatic-styles>" +
    '<style:style style:name="dp1" style:family="drawing-page"><style:drawing-page-properties presentation:background-visible="true" presentation:background-objects-visible="true"/></style:style>' +
    styles.xml() +
    "</office:automatic-styles>" +
    `<office:body><office:presentation>${pages}</office:presentation></office:body>` +
    "</office:document-content>";

  return zipOdf(EXPORT_MIME.odp!, pkg, { "content.xml": content, "styles.xml": stylesXml, "meta.xml": metaXml(deck.properties) });
}
