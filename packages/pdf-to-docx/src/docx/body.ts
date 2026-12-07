import type { Block, Border, Cell, CellBorders, Inline, Paragraph, Row, RunStyle, Section, Table } from "../doc.ts";
import { drawingXml } from "./drawing.ts";
import { oMathParaXml, oMathXml } from "./math.ts";
import type { PartContext } from "./parts.ts";
import { eighths, esc, fontHalfPt, halfPt, twips } from "./xml.ts";

export interface Defaults {
  font: string;
  size: number;
  color: string;
}

/** Run properties, in schema order. Values equal to the document defaults are left out. */
export function rPrXml(style: RunStyle | null, defaults: Defaults, extra = ""): string {
  if (!style) return extra ? `<w:rPr>${extra}</w:rPr>` : "";
  let x = "";
  if (style.font !== defaults.font) {
    const f = esc(style.font);
    x += `<w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:eastAsia="${f}" w:cs="${f}"/>`;
  }
  if (style.bold) x += "<w:b/><w:bCs/>";
  if (style.italic) x += "<w:i/><w:iCs/>";
  if (style.smallCaps) x += "<w:smallCaps/>";
  if (style.strike) x += "<w:strike/>";
  x += extra;
  if (style.color !== defaults.color) x += `<w:color w:val="${style.color}"/>`;
  if (Math.abs(style.charSpacing) >= 0.05) x += `<w:spacing w:val="${twips(style.charSpacing)}"/>`;
  if (style.scale !== 100) x += `<w:w w:val="${Math.min(600, Math.max(1, Math.round(style.scale)))}"/>`;
  if (Math.abs(style.position) >= 0.25) x += `<w:position w:val="${halfPt(style.position)}"/>`;
  if (Math.abs(style.size - defaults.size) >= 0.25) {
    const sz = fontHalfPt(style.size);
    x += `<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/>`;
  }
  if (style.underline !== "none") x += `<w:u w:val="${style.underline}"/>`;
  if (style.shading) x += `<w:shd w:val="clear" w:color="auto" w:fill="${style.shading}"/>`;
  if (style.vertAlign !== "baseline") x += `<w:vertAlign w:val="${style.vertAlign}"/>`;
  if (style.rtl) x += "<w:rtl/>";
  return x ? `<w:rPr>${x}</w:rPr>` : "";
}

function runXml(inline: Inline, ctx: PartContext, d: Defaults): string {
  switch (inline.type) {
    case "text": {
      if (!inline.text) return "";
      return `<w:r>${rPrXml(inline.style, d)}<w:t xml:space="preserve">${esc(inline.text)}</w:t></w:r>`;
    }
    case "tab":
      return `<w:r>${rPrXml(inline.style, d)}<w:tab/></w:r>`;
    case "break":
      return inline.kind === "line" ? "<w:r><w:br/></w:r>" : `<w:r><w:br w:type="${inline.kind}"/></w:r>`;
    case "softHyphen":
      return `<w:r>${rPrXml(inline.style, d)}<w:softHyphen/></w:r>`;
    case "field": {
      const rpr = rPrXml(inline.style, d);
      return (
        `<w:r>${rpr}<w:fldChar w:fldCharType="begin"/></w:r>` +
        `<w:r>${rpr}<w:instrText xml:space="preserve"> ${inline.code} </w:instrText></w:r>` +
        `<w:r>${rpr}<w:fldChar w:fldCharType="separate"/></w:r>` +
        `<w:r>${rpr}<w:t>${esc(inline.placeholder)}</w:t></w:r>` +
        `<w:r>${rpr}<w:fldChar w:fldCharType="end"/></w:r>`
      );
    }
    case "link": {
      const inner = inline.children.map((c) => runXml(c, ctx, d)).join("");
      if (inline.uri) return `<w:hyperlink r:id="${ctx.hyperlink(inline.uri)}" w:history="1">${inner}</w:hyperlink>`;
      if (inline.anchor) return `<w:hyperlink w:anchor="${esc(inline.anchor)}" w:history="1">${inner}</w:hyperlink>`;
      return inner;
    }
    case "bookmark": {
      const id = ctx.ids.nextBookmark();
      return `<w:bookmarkStart w:id="${id}" w:name="${esc(inline.name)}"/><w:bookmarkEnd w:id="${id}"/>`;
    }
    case "drawing":
      return `<w:r><w:rPr><w:noProof/></w:rPr>${drawingXml(inline.drawing, ctx, d)}</w:r>`;
    case "footnoteRef": {
      const rpr = rPrXml({ ...inline.style, vertAlign: "superscript", position: 0 }, d);
      return inline.mark
        ? `<w:r>${rpr}<w:footnoteReference w:customMarkFollows="1" w:id="${inline.id}"/><w:t xml:space="preserve">${esc(inline.mark)}</w:t></w:r>`
        : `<w:r>${rpr}<w:footnoteReference w:id="${inline.id}"/></w:r>`;
    }
    case "footnoteMark": {
      const rpr = rPrXml({ ...inline.style, vertAlign: "superscript", position: 0 }, d);
      return inline.mark ? `<w:r>${rpr}<w:t xml:space="preserve">${esc(inline.mark)}</w:t></w:r>` : `<w:r>${rpr}<w:footnoteRef/></w:r>`;
    }
    case "math": {
      const style = { size: inline.size, color: inline.color, defaultColor: d.color };
      return inline.display ? oMathParaXml(inline.nodes, style, inline.jc ?? "center") : oMathXml(inline.nodes, style);
    }
  }
}

function borderXml(tag: string, b: Border | undefined): string {
  if (!b) return "";
  return `<w:${tag} w:val="${b.style}" w:sz="${eighths(b.width)}" w:space="${Math.min(31, Math.max(0, Math.round(b.space)))}" w:color="${b.color}"/>`;
}

export function paragraphXml(p: Paragraph, ctx: PartContext, d: Defaults): string {
  let pPr = "";
  if (p.styleId) pPr += `<w:pStyle w:val="${esc(p.styleId)}"/>`;
  if (p.keepNext) pPr += "<w:keepNext/>";
  if (p.keepLines) pPr += "<w:keepLines/>";
  if (p.pageBreakBefore) pPr += "<w:pageBreakBefore/>";
  if (p.numbering) pPr += `<w:numPr><w:ilvl w:val="${p.numbering.level}"/><w:numId w:val="${p.numbering.numId}"/></w:numPr>`;
  if (p.borders) {
    const b = p.borders;
    const inner = borderXml("top", b.top) + borderXml("left", b.left) + borderXml("bottom", b.bottom) + borderXml("right", b.right);
    if (inner) pPr += `<w:pBdr>${inner}</w:pBdr>`;
  }
  if (p.shading) pPr += `<w:shd w:val="clear" w:color="auto" w:fill="${p.shading}"/>`;
  if (p.tabs.length > 0) {
    const tabs = [...p.tabs].sort((a, b) => a.pos - b.pos);
    pPr +=
      "<w:tabs>" +
      tabs.map((t) => `<w:tab w:val="${t.align}"${t.leader !== "none" ? ` w:leader="${t.leader}"` : ""} w:pos="${twips(t.pos)}"/>`).join("") +
      "</w:tabs>";
  }
  if (p.bidi) pPr += "<w:bidi/>";
  {
    let s = "";
    if (p.spaceBefore > 0) s += ` w:before="${twips(p.spaceBefore)}"`;
    if (p.spaceAfter > 0) s += ` w:after="${twips(p.spaceAfter)}"`;
    if (p.line.rule === "auto") s += ` w:line="${Math.max(1, Math.round(p.line.value * 240))}" w:lineRule="auto"`;
    else s += ` w:line="${Math.max(1, twips(p.line.value))}" w:lineRule="${p.line.rule}"`;
    pPr += `<w:spacing${s}/>`;
  }
  {
    let s = "";
    if (Math.abs(p.indentLeft) >= 0.05) s += ` w:left="${twips(p.indentLeft)}"`;
    if (Math.abs(p.indentRight) >= 0.05) s += ` w:right="${twips(p.indentRight)}"`;
    if (p.firstLine >= 0.05) s += ` w:firstLine="${twips(p.firstLine)}"`;
    else if (p.firstLine <= -0.05) s += ` w:hanging="${twips(-p.firstLine)}"`;
    if (s) pPr += `<w:ind${s}/>`;
  }
  if (p.align !== "left") pPr += `<w:jc w:val="${p.align}"/>`;
  if (p.outlineLevel !== null) pPr += `<w:outlineLvl w:val="${p.outlineLevel}"/>`;
  pPr += rPrXml(p.markStyle, d);
  if (p.section) pPr += sectPrXml(p.section, ctx);
  const runs = p.inlines.map((i) => runXml(i, ctx, d)).join("");
  return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${runs}</w:p>`;
}

function cellBordersXml(b: CellBorders): string {
  const edge = (tag: string, v: Border | undefined) => (v ? borderXml(tag, v) : `<w:${tag} w:val="nil"/>`);
  return `<w:tcBorders>${edge("top", b.top)}${edge("left", b.left)}${edge("bottom", b.bottom)}${edge("right", b.right)}</w:tcBorders>`;
}

function cellXml(cell: Cell, width: number, ctx: PartContext, d: Defaults): string {
  let tcPr = `<w:tcW w:w="${twips(width)}" w:type="dxa"/>`;
  if (cell.gridSpan > 1) tcPr += `<w:gridSpan w:val="${cell.gridSpan}"/>`;
  if (cell.vMerge === "restart") tcPr += '<w:vMerge w:val="restart"/>';
  else if (cell.vMerge === "continue") tcPr += "<w:vMerge/>";
  tcPr += cellBordersXml(cell.borders);
  if (cell.shading) tcPr += `<w:shd w:val="clear" w:color="auto" w:fill="${cell.shading}"/>`;
  const m = cell.margins;
  tcPr +=
    `<w:tcMar><w:top w:w="${twips(m.top)}" w:type="dxa"/><w:left w:w="${twips(m.left)}" w:type="dxa"/>` +
    `<w:bottom w:w="${twips(m.bottom)}" w:type="dxa"/><w:right w:w="${twips(m.right)}" w:type="dxa"/></w:tcMar>`;
  if (cell.vAlign !== "top") tcPr += `<w:vAlign w:val="${cell.vAlign}"/>`;
  let content = blocksXml(cell.blocks, ctx, d);
  // A cell must end with a paragraph.
  const last = cell.blocks[cell.blocks.length - 1];
  if (!last || last.type !== "p") content += tinyParagraph();
  return `<w:tc><w:tcPr>${tcPr}</w:tcPr>${content}</w:tc>`;
}

function rowXml(row: Row, table: Table, ctx: PartContext, d: Defaults): string {
  let trPr = "";
  if (row.cantSplit) trPr += "<w:cantSplit/>";
  trPr += `<w:trHeight w:val="${Math.max(1, twips(row.height))}" w:hRule="${row.heightRule}"/>`;
  if (row.header) trPr += "<w:tblHeader/>";
  let col = 0;
  const cells = row.cells
    .map((cell) => {
      const width = table.columns.slice(col, col + cell.gridSpan).reduce((a, b) => a + b, 0);
      col += cell.gridSpan;
      return cellXml(cell, width, ctx, d);
    })
    .join("");
  return `<w:tr><w:trPr>${trPr}</w:trPr>${cells}</w:tr>`;
}

export function tableXml(t: Table, ctx: PartContext, d: Defaults): string {
  // Word treats a table without rows, or a row without cells, as corrupt.
  const rows = t.rows.filter((r) => r.cells.length > 0);
  if (rows.length === 0 || t.columns.length === 0) return "";
  t = { ...t, rows };
  const total = t.columns.reduce((a, b) => a + b, 0);
  const tblPr =
    `<w:tblW w:w="${twips(total)}" w:type="dxa"/>` +
    (Math.abs(t.indent) >= 0.05 ? `<w:tblInd w:w="${twips(t.indent)}" w:type="dxa"/>` : "") +
    '<w:tblBorders><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders>' +
    '<w:tblLayout w:type="fixed"/>' +
    '<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar>' +
    '<w:tblLook w:val="0600" w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1"/>';
  const grid = t.columns.map((w) => `<w:gridCol w:w="${twips(w)}"/>`).join("");
  return `<w:tbl><w:tblPr>${tblPr}</w:tblPr><w:tblGrid>${grid}</w:tblGrid>${t.rows.map((r) => rowXml(r, t, ctx, d)).join("")}</w:tbl>`;
}

/** An empty paragraph of the given exact height (used as a spacer or a required trailing paragraph). */
export function tinyParagraph(height = 1): string {
  const h = Math.max(1, twips(height));
  return `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${h}" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr></w:pPr></w:p>`;
}

export function blocksXml(blocks: Block[], ctx: PartContext, d: Defaults): string {
  let out = "";
  let prev: Block | null = null;
  for (const block of blocks) {
    if (block.type === "table") {
      // Adjacent tables merge in Word unless a paragraph separates them; the spacer also carries the gap.
      if (block.spaceBefore >= 0.5 || prev?.type === "table") out += tinyParagraph(Math.max(1, block.spaceBefore));
      out += tableXml(block, ctx, d);
    } else {
      out += paragraphXml(block, ctx, d);
    }
    prev = block;
  }
  return out;
}

export function sectPrXml(s: Section, ctx: PartContext): string {
  let x = "";
  const HDR = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header";
  const FTR = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer";
  if (s.headerId) x += `<w:headerReference w:type="default" r:id="${ctx.rel(HDR, `${s.headerId}.xml`)}"/>`;
  if (s.evenHeaderId) x += `<w:headerReference w:type="even" r:id="${ctx.rel(HDR, `${s.evenHeaderId}.xml`)}"/>`;
  if (s.firstHeaderId) x += `<w:headerReference w:type="first" r:id="${ctx.rel(HDR, `${s.firstHeaderId}.xml`)}"/>`;
  if (s.footerId) x += `<w:footerReference w:type="default" r:id="${ctx.rel(FTR, `${s.footerId}.xml`)}"/>`;
  if (s.evenFooterId) x += `<w:footerReference w:type="even" r:id="${ctx.rel(FTR, `${s.evenFooterId}.xml`)}"/>`;
  if (s.firstFooterId) x += `<w:footerReference w:type="first" r:id="${ctx.rel(FTR, `${s.firstFooterId}.xml`)}"/>`;
  if (s.breakType === "continuous") x += '<w:type w:val="continuous"/>';
  const landscape = s.pageWidth > s.pageHeight;
  x += `<w:pgSz w:w="${twips(s.pageWidth)}" w:h="${twips(s.pageHeight)}"${landscape ? ' w:orient="landscape"' : ""}/>`;
  const m = s.margins;
  x += `<w:pgMar w:top="${twips(m.top)}" w:right="${twips(m.right)}" w:bottom="${twips(m.bottom)}" w:left="${twips(m.left)}" w:header="${twips(m.header)}" w:footer="${twips(m.footer)}" w:gutter="0"/>`;
  if (s.pageNumberStart !== undefined) x += `<w:pgNumType w:start="${Math.max(0, Math.round(s.pageNumberStart))}"/>`;
  if (s.columns && s.columns.length > 1) {
    x += `<w:cols w:num="${s.columns.length}" w:equalWidth="0">`;
    x += s.columns.map((c, i) => `<w:col w:w="${twips(c.width)}"${i < s.columns!.length - 1 ? ` w:space="${twips(c.space)}"` : ""}/>`).join("");
    x += "</w:cols>";
  } else {
    x += '<w:cols w:space="720"/>';
  }
  if (s.firstHeaderId || s.firstFooterId) x += "<w:titlePg/>";
  return `<w:sectPr>${x}</w:sectPr>`;
}
