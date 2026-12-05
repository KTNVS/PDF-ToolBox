import type {
  Block,
  Border,
  Cell,
  Drawing,
  GroupDrawing,
  Inline,
  ListDef,
  MathNode,
  Paragraph,
  PictureChild,
  PictureDrawing,
  Placement,
  RunStyle,
  ShapeDrawing,
  ShapeStyle,
  Table,
  TextBoxDrawing,
} from "../doc.ts";
import { esc } from "../docx/xml.ts";
import { mathText } from "../slides/common.ts";
import { mathDocument, mathExtent, mathSettings } from "./math.ts";
import { imageSize, type Dash, type OdtContext } from "./package.ts";
import { color, pct, pt } from "./styles.ts";

/** Options for one paragraph or table: a new master page, column breaks around it. */
export interface BlockOptions {
  /** Start a new page with this master page. */
  master?: string | null;
  breakBefore?: "column" | null;
}

// ---------------------------------------------------------------------------------------------
// Text

/** Text properties of a run, as attributes of style:text-properties; "" when it has none. */
export function textProps(s: RunStyle, ctx: OdtContext): string {
  const d = ctx.d;
  let a = "";
  if (s.font !== d.font) {
    const f = esc(ctx.pkg.font(s.font));
    a += ` style:font-name="${f}" style:font-name-asian="${f}" style:font-name-complex="${f}"`;
  }
  if (Math.abs(s.size - d.size) >= 0.25) {
    const v = pt(Math.max(1, s.size));
    a += ` fo:font-size="${v}" style:font-size-asian="${v}" style:font-size-complex="${v}"`;
  }
  if (s.bold) a += ' fo:font-weight="bold" style:font-weight-asian="bold" style:font-weight-complex="bold"';
  if (s.italic) a += ' fo:font-style="italic" style:font-style-asian="italic" style:font-style-complex="italic"';
  if (s.underline !== "none") {
    const kind = { single: "solid", double: "solid", dotted: "dotted", dash: "dash", wave: "wave" }[s.underline];
    a += ` style:text-underline-style="${kind}" style:text-underline-width="auto" style:text-underline-color="font-color"`;
    if (s.underline === "double") a += ' style:text-underline-type="double"';
  }
  if (s.strike) a += ' style:text-line-through-style="solid" style:text-line-through-type="single"';
  if (s.color !== d.color) a += ` fo:color="${color(s.color)}"`;
  if (s.shading) a += ` fo:background-color="${color(s.shading)}"`;
  if (s.vertAlign === "superscript") a += ' style:text-position="super 58%"';
  else if (s.vertAlign === "subscript") a += ' style:text-position="sub 58%"';
  else if (Math.abs(s.position) >= 0.25) a += ` style:text-position="${pct((s.position / Math.max(1, s.size)) * 100)} 100%"`;
  if (Math.abs(s.charSpacing) >= 0.05) a += ` fo:letter-spacing="${pt(s.charSpacing)}"`;
  if (s.smallCaps) a += ' fo:font-variant="small-caps"';
  if (s.scale !== 100) a += ` style:text-scale="${pct(Math.min(600, Math.max(1, s.scale)))}"`;
  return a;
}

/** The automatic text style for a run, or null when it only has the defaults. */
function textStyle(s: RunStyle, ctx: OdtContext): string | null {
  const a = textProps(s, ctx);
  return a ? ctx.styles.style("text", "T", "", `<style:text-properties${a}/>`) : null;
}

/**
 * Character data with ODF's white space rules applied: runs of spaces, and a space at the start of
 * a paragraph, would collapse, so they are written as text:s.
 */
class TextState {
  afterSpace = true;

  text(s: string): string {
    let out = "";
    for (const ch of s) {
      if (ch === " ") {
        out += this.afterSpace ? "<text:s/>" : " ";
        this.afterSpace = true;
      } else if (ch === "\t") {
        out += "<text:tab/>";
        this.afterSpace = false;
      } else if (ch === "\n") {
        out += "<text:line-break/>";
        this.afterSpace = true;
      } else {
        out += esc(ch);
        this.afterSpace = false;
      }
    }
    return out;
  }
}

const span = (style: string | null, inner: string) => (style && inner ? `<text:span text:style-name="${style}">${inner}</text:span>` : inner);

function inlinesXml(inlines: Inline[], ctx: OdtContext, st: TextState): string {
  let out = "";
  for (let i = 0; i < inlines.length; i++) out += inlineXml(inlines[i]!, ctx, st);
  return out;
}

function inlineXml(inline: Inline, ctx: OdtContext, st: TextState): string {
  switch (inline.type) {
    case "text":
      return inline.text ? span(textStyle(inline.style, ctx), st.text(inline.text)) : "";
    case "tab":
      st.afterSpace = false;
      return span(textStyle(inline.style, ctx), "<text:tab/>");
    case "break":
      // Page and column breaks become paragraph properties (see paragraphXml).
      if (inline.kind !== "line") return "";
      st.afterSpace = true;
      return "<text:line-break/>";
    case "softHyphen":
      st.afterSpace = false;
      return span(textStyle(inline.style, ctx), "­");
    case "field": {
      st.afterSpace = false;
      const el =
        inline.code === "PAGE"
          ? `<text:page-number text:select-page="current">${esc(inline.placeholder)}</text:page-number>`
          : `<text:page-count>${esc(inline.placeholder)}</text:page-count>`;
      return span(textStyle(inline.style, ctx), el);
    }
    case "link": {
      const inner = inlinesXml(inline.children, ctx, st);
      const href = inline.uri ?? (inline.anchor ? `#${inline.anchor}` : null);
      return href ? `<text:a xlink:type="simple" xlink:href="${esc(href)}">${inner}</text:a>` : inner;
    }
    case "bookmark":
      return `<text:bookmark text:name="${esc(inline.name)}"/>`;
    case "drawing":
      return ctx.inShape ? "" : drawingXml(inline.drawing, ctx);
    case "footnoteRef": {
      st.afterSpace = false;
      const note = ctx.notes?.get(inline.id);
      const style = textStyle({ ...inline.style, vertAlign: "superscript", position: 0 }, ctx);
      if (!note) return span(style, esc(inline.mark ?? String(inline.id)));
      // The note's own mark is the citation; its text follows without the mark and the space.
      let blocks = note.blocks;
      const first = blocks[0];
      if (first) {
        let k = 0;
        while (first.inlines[k]?.type === "footnoteMark") k++;
        const next = first.inlines[k];
        if (k > 0 && next?.type === "text" && next.text === " ") k++;
        blocks = [{ ...first, inlines: first.inlines.slice(k) }, ...blocks.slice(1)];
      }
      const body = blocksXml(blocks, { ...ctx, notes: null }) || "<text:p/>";
      const label = inline.mark ? ` text:label="${esc(inline.mark)}"` : "";
      return (
        `<text:note text:id="ftn${inline.id}" text:note-class="footnote">` +
        `<text:note-citation${label}>${esc(inline.mark ?? String(inline.id))}</text:note-citation>` +
        `<text:note-body>${body}</text:note-body></text:note>`
      );
    }
    case "footnoteMark":
      // Written by the note's citation.
      return "";
    case "math":
      st.afterSpace = false;
      return ctx.inShape ? span(null, esc(mathText(inline.nodes))) : mathXml(inline.nodes, inline.display, inline.size, inline.color, ctx);
  }
}

/** An equation as an embedded formula object, sized roughly (readers lay it out themselves). */
function mathXml(nodes: MathNode[], display: boolean, size: number, colorHex: string, ctx: OdtContext): string {
  const n = ctx.pkg.next("object");
  const dir = `Object ${n}`;
  ctx.pkg.objects.push({ dir, content: mathDocument(nodes, display, colorHex !== ctx.d.color ? colorHex : null), settings: mathSettings(size) });
  const ext = mathExtent(nodes, size);
  const style = ctx.styles.style(
    "graphic",
    "fr",
    ' style:parent-style-name="Formula"',
    '<style:graphic-properties style:vertical-pos="from-top" style:vertical-rel="baseline" fo:padding="0pt" fo:border="none" draw:ole-draw-aspect="1"/>',
  );
  return (
    `<draw:frame draw:style-name="${style}" draw:name="Object${n}" text:anchor-type="as-char" svg:y="${pt(-(ext.height - ext.depth))}" svg:width="${pt(ext.width)}" svg:height="${pt(ext.height)}" draw:z-index="0">` +
    `<draw:object xlink:href="./${dir}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/></draw:frame>`
  );
}

// ---------------------------------------------------------------------------------------------
// Paragraphs

export function borderValue(b: Border): string {
  const style = b.style === "single" ? "solid" : b.style;
  return `${pt(Math.max(0.05, b.width))} ${style} ${color(b.color)}`;
}

/** Outline level of a heading paragraph (1-based), or null. */
function headingLevel(p: Paragraph): number | null {
  const m = p.styleId?.match(/^Heading(\d)$/);
  if (m) return Number(m[1]);
  return p.outlineLevel !== null ? p.outlineLevel + 1 : null;
}

/** Name of the named paragraph style for a Word style id. */
export function namedStyle(id: string): string {
  const m = id.match(/^Heading(\d)$/);
  if (m) return `Heading_20_${m[1]}`;
  return id === "Normal" ? "Standard" : id.replace(/[^\w-]/g, "_");
}

interface ParagraphLook {
  breakAfter: "page" | "column" | null;
  centre: boolean;
}

function paragraphStyle(p: Paragraph, ctx: OdtContext, opts: BlockOptions, look: ParagraphLook): string {
  const align = look.centre ? "center" : { left: "start", center: "center", right: "end", both: "justify" }[p.align];
  let pp = ` fo:text-align="${align}"`;
  // Word squeezes spaces on justified lines, which the layout relies on; LibreOffice does it
  // per paragraph (as it does for imported DOCX, at 75%).
  if (align === "justify") pp += ' fo:text-align-last="start" loext:word-spacing-minimum="75%" loext:word-spacing-maximum="133%"';
  // Word draws borders outside the text indents; ODF puts border and padding inside the margins.
  const outside = (side: "left" | "right") => {
    const b = p.borders?.[side];
    return b ? b.space + b.width : 0;
  };
  pp += ` fo:margin-left="${pt(p.indentLeft - outside("left"))}" fo:margin-right="${pt(p.indentRight - outside("right"))}" fo:text-indent="${pt(p.firstLine)}"`;
  pp += ` fo:margin-top="${pt(p.spaceBefore)}" fo:margin-bottom="${pt(p.spaceAfter)}"`;
  if (p.line.rule === "exact") pp += ` fo:line-height="${pt(Math.max(0.05, p.line.value))}"`;
  else if (p.line.rule === "atLeast") pp += ` style:line-height-at-least="${pt(Math.max(0.05, p.line.value))}"`;
  else pp += ` fo:line-height="${pct(Math.max(1, p.line.value * 100))}"`;
  if (p.keepNext) pp += ' fo:keep-with-next="always"';
  if (p.keepLines) pp += ' fo:keep-together="always"';
  if (opts.master) pp += ' style:page-number="auto"';
  else if (p.pageBreakBefore) pp += ' fo:break-before="page"';
  else if (opts.breakBefore) pp += ` fo:break-before="${opts.breakBefore}"`;
  if (look.breakAfter) pp += ` fo:break-after="${look.breakAfter}"`;
  if (p.shading) pp += ` fo:background-color="${color(p.shading)}"`;
  if (p.borders) {
    for (const side of ["top", "bottom", "left", "right"] as const) {
      const b = p.borders[side];
      if (b) pp += ` fo:border-${side}="${borderValue(b)}" fo:padding-${side}="${pt(b.space)}"`;
    }
  }
  if (p.bidi) pp += ' style:writing-mode="rl-tb"';
  let inner = "";
  const tabs = [...p.tabs].sort((a, b) => a.pos - b.pos).filter((t) => t.pos - p.indentLeft > -p.indentLeft + 0.01);
  if (tabs.length > 0) {
    inner += "<style:tab-stops>";
    for (const t of tabs) {
      const type = t.align === "decimal" ? "char" : t.align;
      const leader =
        t.leader === "dot" ? ' style:leader-style="dotted" style:leader-text="."' : t.leader === "hyphen" ? ' style:leader-style="solid" style:leader-text="-"' : t.leader === "underscore" ? ' style:leader-style="solid" style:leader-text="_"' : "";
      // ODF tab positions are measured from the paragraph's left indent.
      inner += `<style:tab-stop style:position="${pt(t.pos - p.indentLeft)}" style:type="${type}"${type === "char" ? ' style:char="."' : ""}${leader}/>`;
    }
    inner += "</style:tab-stops>";
  }
  // Paragraph text properties reach every run in ODF (in Word only the mark): only empty paragraphs get them.
  const empty = p.inlines.every((i) => i.type === "bookmark" || i.type === "break" || i.type === "drawing" || (i.type === "text" && !i.text));
  const tp = p.markStyle && empty ? textProps(p.markStyle, ctx) : "";
  const parent = p.styleId ? namedStyle(p.styleId) : "Standard";
  const attrs = ` style:parent-style-name="${parent}"` + (opts.master ? ` style:master-page-name="${opts.master}"` : "");
  const body = `<style:paragraph-properties${pp}>${inner}</style:paragraph-properties>` + (tp ? `<style:text-properties${tp}/>` : "");
  return ctx.styles.style("paragraph", "P", attrs, body);
}

export function paragraphXml(p: Paragraph, ctx: OdtContext, opts: BlockOptions = {}): string {
  let breakAfter: ParagraphLook["breakAfter"] = null;
  for (const i of p.inlines) if (i.type === "break" && i.kind !== "line") breakAfter = i.kind;
  // Display maths fills its own paragraph, centred like Word's equation paragraphs.
  const visible = p.inlines.filter((i) => !(i.type === "text" && !i.text.trim()) && i.type !== "bookmark" && i.type !== "drawing");
  const centre = visible.length > 0 && visible.every((i) => i.type === "math" && i.display);
  const style = paragraphStyle(p, ctx, opts, { breakAfter, centre });
  const body = inlinesXml(p.inlines, ctx, new TextState());
  // Headings in text shapes stay plain paragraphs: they aren't part of the outline.
  const level = ctx.inShape ? null : headingLevel(p);
  return level !== null
    ? `<text:h text:style-name="${style}" text:outline-level="${Math.min(10, Math.max(1, level))}">${body}</text:h>`
    : `<text:p text:style-name="${style}">${body}</text:p>`;
}

// ---------------------------------------------------------------------------------------------
// Lists

const NUM_FORMAT: Record<string, string> = { decimal: "1", lowerLetter: "a", upperLetter: "A", lowerRoman: "i", upperRoman: "I" };

function listStyleXml(name: string, def: ListDef, ctx: OdtContext): string {
  let x = `<text:list-style style:name="${name}">`;
  def.levels.slice(0, 10).forEach((lvl, i) => {
    const ind = ctx.listIndents.get(`${def.numId}|${i}`) ?? { left: 18 * (i + 1), first: -18 };
    // Presentations place the label by the paragraph's indents and a label width; text by alignment.
    const props = ctx.inShape
      ? `<style:list-level-properties text:min-label-width="${pt(Math.max(0, -ind.first))}"/>`
      : '<style:list-level-properties text:list-level-position-and-space-mode="label-alignment">' +
        `<style:list-level-label-alignment text:label-followed-by="listtab" text:list-tab-stop-position="${pt(ind.left)}" fo:text-indent="${pt(ind.first)}" fo:margin-left="${pt(ind.left)}"/>` +
        "</style:list-level-properties>";
    let tp = "";
    if (lvl.font) tp += ` style:font-name="${esc(ctx.pkg.font(lvl.font))}"`;
    // Impress reads a label's size relative to its text (and shrinks it when none is given).
    if (ctx.inShape) tp += ' fo:font-size="100%"';
    else if (lvl.size) tp += ` fo:font-size="${pt(lvl.size)}"`;
    if (lvl.color) tp += ` fo:color="${color(lvl.color)}"`;
    if (lvl.bold) tp += ' fo:font-weight="bold"';
    const text = tp ? `<style:text-properties${tp}/>` : "";
    if (lvl.format === "bullet") {
      x += `<text:list-level-style-bullet text:level="${i + 1}" text:bullet-char="${esc([...lvl.text][0] ?? "•")}">${props}${text}</text:list-level-style-bullet>`;
    } else {
      // "%1.", "(%2)", "%1.%2.": prefix and suffix around the numbers, and how many levels show.
      const tokens = [...lvl.text.matchAll(/%\d/g)];
      const firstTok = tokens[0];
      const lastTok = tokens[tokens.length - 1];
      const prefix = firstTok ? lvl.text.slice(0, firstTok.index) : "";
      const suffix = lastTok ? lvl.text.slice(lastTok.index! + 2) : lvl.text;
      const display = Math.max(1, tokens.length);
      x +=
        `<text:list-level-style-number text:level="${i + 1}" style:num-prefix="${esc(prefix)}" style:num-suffix="${esc(suffix)}" style:num-format="${NUM_FORMAT[lvl.format] ?? "1"}" text:start-value="${Math.max(1, lvl.start)}"${display > 1 ? ` text:display-levels="${display}"` : ""}>` +
        `${props}${text}</text:list-level-style-number>`;
    }
  });
  return x + "</text:list-style>";
}

/** Consecutive paragraphs of one list, nested by level and continuing the list's numbering. */
function listXml(paras: Paragraph[], ctx: OdtContext, first: BlockOptions): string {
  const numId = paras[0]!.numbering!.numId;
  const def = ctx.lists.get(numId);
  if (!def) return paras.map((p, i) => paragraphXml(p, ctx, i === 0 ? first : {})).join("");
  const styleName = ctx.styles.raw(`list|${numId}`, "L", (name) => listStyleXml(name, def, ctx));
  const id = `list${numId}_${ctx.pkg.next(`list${numId}`)}`;
  const prev = ctx.pkg.listIds.get(numId);
  ctx.pkg.listIds.set(numId, id);
  let x = `<text:list text:style-name="${styleName}" xml:id="${id}"${prev ? ` text:continue-list="${prev}"` : ""}>`;
  // Open lists (by level) and whether each has an open item.
  const open: boolean[] = [false];
  paras.forEach((p, k) => {
    const level = Math.min(9, Math.max(0, p.numbering!.level));
    while (open.length - 1 > level) {
      if (open.pop()) x += "</text:list-item>";
      x += "</text:list>";
    }
    while (open.length - 1 < level) {
      if (!open[open.length - 1]) {
        x += "<text:list-item>";
        open[open.length - 1] = true;
      }
      x += "<text:list>";
      open.push(false);
    }
    if (open[open.length - 1]) x += "</text:list-item>";
    x += `<text:list-item>${paragraphXml(p, ctx, k === 0 ? first : {})}`;
    open[open.length - 1] = true;
  });
  while (open.length > 0) {
    if (open.pop()) x += "</text:list-item>";
    x += "</text:list>";
  }
  return x;
}

// ---------------------------------------------------------------------------------------------
// Tables

function cellStyle(cell: Cell, ctx: OdtContext): string {
  const m = cell.margins;
  let a = ` fo:padding-top="${pt(m.top)}" fo:padding-bottom="${pt(m.bottom)}" fo:padding-left="${pt(m.left)}" fo:padding-right="${pt(m.right)}"`;
  for (const side of ["top", "bottom", "left", "right"] as const) {
    const b = cell.borders[side];
    a += ` fo:border-${side}="${b ? borderValue(b) : "none"}"`;
  }
  if (cell.shading) a += ` fo:background-color="${color(cell.shading)}"`;
  a += ` style:vertical-align="${cell.vAlign === "center" ? "middle" : cell.vAlign}"`;
  return ctx.styles.style("table-cell", "C", "", `<style:table-cell-properties${a}/>`);
}

export function tableXml(t: Table, ctx: OdtContext, opts: BlockOptions = {}): string {
  const rows = t.rows.filter((r) => r.cells.length > 0);
  if (rows.length === 0 || t.columns.length === 0) return "";
  const total = t.columns.reduce((a, b) => a + b, 0);
  const n = ctx.pkg.next("table");
  let tp = ` style:width="${pt(total)}" table:align="left" fo:margin-left="${pt(t.indent)}" fo:margin-top="${pt(t.spaceBefore)}" fo:margin-bottom="0pt"`;
  if (opts.master) tp += ' style:page-number="auto"';
  else if (opts.breakBefore) tp += ` fo:break-before="${opts.breakBefore}"`;
  const tableStyle = ctx.styles.style("table", "Tb", opts.master ? ` style:master-page-name="${opts.master}"` : "", `<style:table-properties${tp}/>`);
  let x = `<table:table table:name="Table${n}" table:style-name="${tableStyle}">`;
  for (const w of t.columns) {
    const cs = ctx.styles.style("table-column", "Col", "", `<style:table-column-properties style:column-width="${pt(Math.max(0.5, w))}"/>`);
    x += `<table:table-column table:style-name="${cs}"/>`;
  }
  // Grid positions, then how many rows each vertical merge spans.
  const starts = rows.map((r) => {
    let g = 0;
    return r.cells.map((c) => {
      const s = g;
      g += Math.max(1, c.gridSpan);
      return s;
    });
  });
  const rowSpan = (ri: number, g: number): number => {
    let n = 1;
    for (let r = ri + 1; r < rows.length; r++) {
      const k = starts[r]!.indexOf(g);
      if (k < 0 || rows[r]!.cells[k]!.vMerge !== "continue") break;
      n++;
    }
    return n;
  };
  const headers = rows.findIndex((r) => !r.header);
  const headerCount = headers < 0 ? rows.length : headers;
  rows.forEach((row, ri) => {
    if (ri === 0 && headerCount > 0) x += "<table:table-header-rows>";
    const rp = row.heightRule === "exact" ? ` style:row-height="${pt(Math.max(0.5, row.height))}"` : ` style:min-row-height="${pt(Math.max(0.5, row.height))}"`;
    const rs = ctx.styles.style("table-row", "R", "", `<style:table-row-properties${rp}${row.cantSplit ? ' fo:keep-together="always"' : ""}/>`);
    x += `<table:table-row table:style-name="${rs}">`;
    let used = 0;
    row.cells.forEach((cell, ci) => {
      const span = Math.max(1, Math.min(cell.gridSpan, t.columns.length - used));
      used += span;
      if (cell.vMerge === "continue") {
        x += "<table:covered-table-cell/>".repeat(span);
        return;
      }
      let attrs = ` table:style-name="${cellStyle(cell, ctx)}" office:value-type="string"`;
      if (span > 1) attrs += ` table:number-columns-spanned="${span}"`;
      if (cell.vMerge === "restart") {
        const rsn = rowSpan(ri, starts[ri]![ci]!);
        if (rsn > 1) attrs += ` table:number-rows-spanned="${rsn}"`;
      }
      x += `<table:table-cell${attrs}>${blocksXml(cell.blocks, ctx) || "<text:p/>"}</table:table-cell>`;
      x += "<table:covered-table-cell/>".repeat(span - 1);
    });
    // Rows shorter than the grid are padded.
    for (; used < t.columns.length; used++) x += '<table:table-cell office:value-type="string"><text:p/></table:table-cell>';
    x += "</table:table-row>";
    if (ri === headerCount - 1 && headerCount > 0) x += "</table:table-header-rows>";
  });
  return x + "</table:table>";
}

// ---------------------------------------------------------------------------------------------
// Blocks

/** Paragraphs and tables, numbered paragraphs grouped into lists. `first` applies to the first block. */
export function blocksXml(blocks: Block[], ctx: OdtContext, first: BlockOptions = {}): string {
  let out = "";
  for (let i = 0; i < blocks.length; ) {
    let b = blocks[i]!;
    // Word drops space before at the top of a column; LibreOffice keeps it.
    const prev = blocks[i - 1];
    if (b.type === "p" && prev?.type === "p" && prev.inlines.some((x) => x.type === "break" && x.kind === "column")) b = { ...b, spaceBefore: 0 };
    const opts = i === 0 ? first : {};
    if (b.type === "p" && b.numbering && (!ctx.inShape || ctx.allowLists)) {
      let j = i;
      while (j < blocks.length) {
        const x = blocks[j]!;
        if (x.type !== "p" || !x.numbering || x.numbering.numId !== b.numbering.numId) break;
        j++;
      }
      out += listXml(blocks.slice(i, j) as Paragraph[], ctx, opts);
      i = j;
    } else if (b.type === "table") {
      out += ctx.inShape ? b.rows.flatMap((r) => r.cells.flatMap((c) => c.blocks)).map((x) => (x.type === "p" ? paragraphXml(x, ctx) : "")).join("") : tableXml(b, ctx, opts);
      i++;
    } else {
      out += paragraphXml(b as Paragraph, ctx, opts);
      i++;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Drawings

/** Anchor attributes of a top-level drawing, and the matching graphic properties. */
function anchorOf(placement: Placement, ctx: OdtContext): { attrs: string; props: string } {
  if (placement.kind === "inline") {
    return { attrs: ' text:anchor-type="as-char"', props: ' style:vertical-pos="bottom" style:vertical-rel="baseline"' };
  }
  const wrap =
    placement.wrap === "square"
      ? ' style:wrap="parallel" style:number-wrapped-paragraphs="no-limit"'
      : placement.wrap === "topAndBottom"
        ? ' style:wrap="none"'
        : ` style:wrap="run-through" style:run-through="${placement.behindText ? "background" : "foreground"}"`;
  const rel = placement.yFrom === "paragraph" ? "paragraph" : "page";
  void ctx;
  return {
    attrs: ` text:anchor-type="paragraph" svg:x="${pt(placement.x)}" svg:y="${pt(placement.y)}" draw:z-index="${Math.max(0, Math.round(placement.z))}"`,
    props: `${wrap} style:vertical-pos="from-top" style:vertical-rel="${rel}" style:horizontal-pos="from-left" style:horizontal-rel="page" style:flow-with-text="false"`,
  };
}

/** Fill and stroke of a shape as graphic properties. */
function shapeProps(s: ShapeStyle, ctx: OdtContext): string {
  let a = s.fill ? ` draw:fill="solid" draw:fill-color="${color(s.fill.color)}"${s.fill.alpha < 0.999 ? ` draw:opacity="${pct(s.fill.alpha * 100)}"` : ""}` : ' draw:fill="none"';
  const k = s.stroke;
  if (!k) return a + ' draw:stroke="none"';
  let dash: Dash | null = null;
  if (k.custom && k.custom.length >= 2) {
    const c = k.custom;
    dash = { dots1: 1, dots1Length: c[0]!, dots2: c.length >= 4 ? 1 : 0, dots2Length: c.length >= 4 ? c[2]! : 0, distance: c[1]!, relative: false };
  } else if (k.dash === "dash") dash = { dots1: 1, dots1Length: 400, dots2: 0, dots2Length: 0, distance: 300, relative: true };
  else if (k.dash === "dot") dash = { dots1: 1, dots1Length: 100, dots2: 0, dots2Length: 0, distance: 300, relative: true };
  else if (k.dash === "dashDot") dash = { dots1: 1, dots1Length: 400, dots2: 1, dots2Length: 100, distance: 300, relative: true };
  else if (k.dash === "lgDash") dash = { dots1: 1, dots1Length: 800, dots2: 0, dots2Length: 0, distance: 300, relative: true };
  a += dash ? ` draw:stroke="dash" draw:stroke-dash="${ctx.pkg.dash(dash)}"` : ' draw:stroke="solid"';
  a += ` svg:stroke-color="${color(k.color)}" svg:stroke-width="${pt(k.width)}"`;
  if (k.alpha < 0.999) a += ` svg:stroke-opacity="${pct(k.alpha * 100)}"`;
  a += ` draw:stroke-linejoin="${k.join}" svg:stroke-linecap="${k.cap === "flat" ? "butt" : k.cap}"`;
  return a;
}

/** SVG path data in hundredths of a point, with its view box. */
function pathData(shape: ShapeDrawing): { d: string; w: number; h: number } | null {
  const v = (n: number) => Math.round(n * 100);
  let d = "";
  for (const s of shape.geometry.segs) {
    if (s.op === "M" || s.op === "L") d += `${s.op}${v(s.x)} ${v(s.y)} `;
    else if (s.op === "C") d += `C${v(s.x1)} ${v(s.y1)} ${v(s.x2)} ${v(s.y2)} ${v(s.x)} ${v(s.y)} `;
    else d += "Z ";
  }
  if (!d) return null;
  return { d: d.trim(), w: Math.max(1, v(shape.width)), h: Math.max(1, v(shape.height)) };
}

export function shapeXml(shape: ShapeDrawing, ctx: OdtContext, frame: { x: number; y: number } | null, anchor: { attrs: string; props: string } | null): string {
  const path = pathData(shape);
  if (!path) return "";
  const style = ctx.styles.style("graphic", "gr", "", `<style:graphic-properties${shapeProps(shape.style, ctx)}${anchor?.props ?? ""}/>`);
  // A single straight line is a draw:line: LibreOffice misplaces paths with no height or width.
  const segs = shape.geometry.segs;
  const [m, l] = segs;
  if (segs.length === 2 && m?.op === "M" && l?.op === "L") {
    const o = frame ?? (shape.placement.kind === "anchor" ? { x: shape.placement.x, y: shape.placement.y } : { x: 0, y: 0 });
    const attrs = (anchor?.attrs ?? "").replace(/ svg:[xy]="[^"]*"/g, "");
    return `<draw:line draw:style-name="${style}"${attrs} svg:x1="${pt(o.x + m.x)}" svg:y1="${pt(o.y + m.y)}" svg:x2="${pt(o.x + l.x)}" svg:y2="${pt(o.y + l.y)}"/>`;
  }
  const pos = frame ? ` svg:x="${pt(frame.x)}" svg:y="${pt(frame.y)}"` : "";
  return `<draw:path draw:style-name="${style}"${anchor?.attrs ?? ""}${pos} svg:width="${pt(Math.max(0.01, shape.width))}" svg:height="${pt(Math.max(0.01, shape.height))}" svg:viewBox="0 0 ${path.w} ${path.h}" svg:d="${path.d}"/>`;
}

function pictureProps(pic: PictureDrawing | PictureChild): string {
  let a = ' fo:padding="0pt" fo:border="none" style:shadow="none" draw:fill="none" draw:stroke="none"';
  if (pic.flipH || pic.flipV) a += ` style:mirror="${[pic.flipH ? "horizontal" : "", pic.flipV ? "vertical" : ""].filter(Boolean).join(" ")}"`;
  const c = pic.crop;
  if (c && c.left + c.top + c.right + c.bottom > 0.0005) {
    // fo:clip lengths are in the image's own size.
    const size = imageSize(pic.image);
    if (size) a += ` fo:clip="rect(${pt(c.top * size.height)}, ${pt(c.right * size.width)}, ${pt(c.bottom * size.height)}, ${pt(c.left * size.width)})"`;
  }
  return a;
}

export function pictureXml(pic: PictureDrawing | PictureChild, ctx: OdtContext, frame: { x: number; y: number } | null, anchor: { attrs: string; props: string } | null): string {
  const href = ctx.pkg.picture(pic.image);
  const n = ctx.pkg.next("image");
  const style = ctx.styles.style("graphic", "fr", ' style:parent-style-name="Graphics"', `<style:graphic-properties${pictureProps(pic)}${anchor?.props ?? ""}/>`);
  const pos = frame ? ` svg:x="${pt(frame.x)}" svg:y="${pt(frame.y)}"` : "";
  const desc = pic.description ? `<svg:desc>${esc(pic.description)}</svg:desc>` : "";
  return (
    `<draw:frame draw:style-name="${style}" draw:name="Image${n}"${anchor?.attrs ?? ""}${pos} svg:width="${pt(Math.max(0.05, pic.width))}" svg:height="${pt(Math.max(0.05, pic.height))}">` +
    `<draw:image xlink:href="${href}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>${desc}</draw:frame>`
  );
}

/** A transform that turns a w x h box about its centre (clockwise degrees) so its centre lands on (cx, cy). */
function rotation(w: number, h: number, degrees: number, cx: number, cy: number): string {
  const t = (degrees * Math.PI) / 180;
  const tx = cx - (Math.cos(t) * w) / 2 + (Math.sin(t) * h) / 2;
  const ty = cy - (Math.sin(t) * w) / 2 - (Math.cos(t) * h) / 2;
  const r = Math.round(-t * 1e6) / 1e6;
  return `rotate (${r}) translate (${pt(tx)} ${pt(ty)})`;
}

/**
 * A text box. Upright, horizontal ones are Writer text frames (they hold anything a page can);
 * turned or vertical ones are rectangles with text, which can rotate.
 */
export function textBoxXml(box: TextBoxDrawing, ctx: OdtContext, frame: { x: number; y: number }, anchor: { attrs: string; props: string } | null, inGroup: boolean): string {
  const blocks = box.blocks.map((p) => ({ ...p, section: null, inlines: p.inlines.filter((i) => i.type !== "drawing") }));
  const fill = box.fill ? ` draw:fill="solid" draw:fill-color="${color(box.fill)}"` : ' draw:fill="none"';
  const turn = (box.rotation % 360) + (box.vertical === "vert" ? 90 : box.vertical === "vert270" ? -90 : 0);
  if (!inGroup && turn % 360 === 0) {
    const border = box.border ? ` fo:border="${borderValue(box.border)}"` : ' fo:border="none"';
    const style = ctx.styles.style(
      "graphic",
      "fr",
      ' style:parent-style-name="Frame"',
      `<style:graphic-properties fo:padding="0pt"${border}${fill}${box.fill ? ` fo:background-color="${color(box.fill)}"` : ""} style:shadow="none"${anchor?.props ?? ""}/>`,
    );
    const n = ctx.pkg.next("frame");
    const content = blocksXml(blocks, { ...ctx, notes: null }) || "<text:p/>";
    return (
      `<draw:frame draw:style-name="${style}" draw:name="Frame${n}"${anchor?.attrs ?? ""} svg:width="${pt(Math.max(1, box.width))}" svg:height="${pt(Math.max(1, box.height))}">` +
      `<draw:text-box>${content}</draw:text-box></draw:frame>`
    );
  }
  // A rectangle laid out upright (long side horizontal for vertical text), then turned.
  const vertical = box.vertical !== "horz";
  const w = vertical ? box.height : box.width;
  const h = vertical ? box.width : box.height;
  const stroke = box.border ? ` draw:stroke="solid" svg:stroke-color="${color(box.border.color)}" svg:stroke-width="${pt(box.border.width)}"` : ' draw:stroke="none"';
  const props =
    `${fill}${stroke} fo:padding-top="0pt" fo:padding-bottom="0pt" fo:padding-left="0pt" fo:padding-right="0pt"` +
    ' draw:textarea-vertical-align="top" draw:textarea-horizontal-align="justify" draw:auto-grow-height="false" draw:auto-grow-width="false" fo:wrap-option="no-wrap"' +
    (anchor?.props ?? "");
  const style = ctx.styles.style("graphic", "gr", "", `<style:graphic-properties${props}/>`);
  const cx = frame.x + box.width / 2;
  const cy = frame.y + box.height / 2;
  // Anchor attributes without svg:x/svg:y: the transform places the shape.
  const attrs = (anchor?.attrs ?? "").replace(/ svg:[xy]="[^"]*"/g, "");
  const content = blocksXml(blocks, { ...ctx, notes: null, inShape: true });
  return `<draw:rect draw:style-name="${style}"${attrs} svg:width="${pt(Math.max(1, w))}" svg:height="${pt(Math.max(1, h))}" draw:transform="${rotation(w, h, turn, cx, cy)}">${content}</draw:rect>`;
}

function groupXml(group: GroupDrawing, ctx: OdtContext): string {
  const anchor = anchorOf(group.placement, ctx);
  const style = ctx.styles.style("graphic", "gr", "", `<style:graphic-properties${anchor.props}/>`);
  // Children keep their offsets inside the group; the group sits where its anchor says.
  const base = group.placement.kind === "anchor" ? { x: group.placement.x, y: group.placement.y } : { x: 0, y: 0 };
  const at = (x: number, y: number) => ({ x: base.x + x - group.x, y: base.y + y - group.y });
  const children = group.children
    .map((c) => {
      if (c.kind === "shape") return shapeXml(c, ctx, at(c.x, c.y), null);
      if (c.kind === "textbox") return textBoxXml(c, ctx, at(c.x, c.y), null, true);
      return pictureXml(c, ctx, at(c.x, c.y), null);
    })
    .join("");
  if (!children) return "";
  return `<draw:g draw:style-name="${style}"${anchor.attrs.replace(/ svg:[xy]="[^"]*"/g, "")}>${children}</draw:g>`;
}

export function drawingXml(d: Drawing, ctx: OdtContext): string {
  switch (d.kind) {
    case "picture":
      return pictureXml(d, ctx, null, anchorOf(d.placement, ctx));
    case "shape":
      return shapeXml(d, ctx, null, anchorOf(d.placement, ctx));
    case "textbox": {
      const anchor = anchorOf(d.placement, ctx);
      const frame = d.placement.kind === "anchor" ? { x: d.placement.x, y: d.placement.y } : { x: 0, y: 0 };
      return textBoxXml(d, ctx, frame, anchor, false);
    }
    case "group":
      return groupXml(d, ctx);
  }
}
