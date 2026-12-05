import { strToU8, zipSync, type Zippable } from "fflate";
import type { Border, Cell, GroupDrawing, ListLevelDef, Paragraph, PictureChild, RunStyle, ShapeDrawing, ShapeStyle, Table, TextBoxDrawing } from "../doc.ts";
import { esc } from "../docx/xml.ts";
import { hasText, labelParts, MediaStore, Numbering, paraSize, pieces, plainStyle, singleLine, type Piece, type TextDefaults } from "./common.ts";
import type { SlideDeck, SlideItem } from "./model.ts";

/**
 * PresentationML writer: one slide master with one blank layout, one slide per deck slide.
 * Text frames, tables, pictures and shapes are plain slide objects with no placeholders.
 */

const NS = {
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  p: "http://schemas.openxmlformats.org/presentationml/2006/main",
};
const NSDECL = `xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}"`;
const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = {
  officeDocument: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument",
  core: "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
  app: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties",
  slideMaster: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster",
  slideLayout: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout",
  slide: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide",
  theme: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme",
  presProps: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/presProps",
  viewProps: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/viewProps",
  tableStyles: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/tableStyles",
  image: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
  hyperlink: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
};
const CT = {
  presentation: "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
  master: "application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml",
  layout: "application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml",
  slide: "application/vnd.openxmlformats-officedocument.presentationml.slide+xml",
  theme: "application/vnd.openxmlformats-officedocument.theme+xml",
  presProps: "application/vnd.openxmlformats-officedocument.presentationml.presProps+xml",
  viewProps: "application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml",
  tableStyles: "application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml",
  core: "application/vnd.openxmlformats-package.core-properties+xml",
  app: "application/vnd.openxmlformats-officedocument.extended-properties+xml",
};

/** PowerPoint's slide size limits: 1 to 56 inches a side, in EMU. */
const MIN_SLIDE = 914400;
const MAX_SLIDE = 51206400;
const SYMBOL_FONTS = /^(Symbol|Wingdings( 2| 3)?|Webdings)$/;

/** Per-slide state: shape ids and relationships. */
class SlideCtx {
  private nextId = 2;
  readonly rels: { id: string; type: string; target: string; external: boolean }[] = [];
  private readonly images = new Map<string, string>();
  private readonly links = new Map<string, string>();
  readonly w: Writer;

  constructor(w: Writer) {
    this.w = w;
    this.rels.push({ id: "rId1", type: REL.slideLayout, target: "../slideLayouts/slideLayout1.xml", external: false });
  }

  id(): number {
    return this.nextId++;
  }

  image(img: PictureChild["image"]): string {
    const name = this.w.media.add(img);
    let rid = this.images.get(name);
    if (!rid) {
      rid = `rId${this.rels.length + 1}`;
      this.rels.push({ id: rid, type: REL.image, target: `../media/${name}`, external: false });
      this.images.set(name, rid);
    }
    return rid;
  }

  hyperlink(uri: string): string {
    let rid = this.links.get(uri);
    if (!rid) {
      rid = `rId${this.rels.length + 1}`;
      this.rels.push({ id: rid, type: REL.hyperlink, target: uri, external: true });
      this.links.set(uri, rid);
    }
    return rid;
  }

  relsXml(): string {
    return (
      HEADER +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      this.rels.map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ""}/>`).join("") +
      "</Relationships>"
    );
  }
}

class Writer {
  readonly media = new MediaStore();
  readonly numbering: Numbering;
  /** Point to EMU, with the deck scaled into PowerPoint's size limits. */
  readonly k: number;
  readonly d: TextDefaults;
  /** Fonts that only exist embedded in the PDF fall back to the Office font they resemble. */
  private readonly families = new Map<string, string>();
  readonly deck: SlideDeck;

  constructor(deck: SlideDeck) {
    this.deck = deck;
    this.numbering = new Numbering(deck.lists);
    const big = Math.max(deck.width, deck.height) * 12700;
    const small = Math.min(deck.width, deck.height) * 12700;
    this.k = big > MAX_SLIDE ? MAX_SLIDE / big : small < MIN_SLIDE ? Math.min(MAX_SLIDE / big, MIN_SLIDE / small) : 1;
    for (const f of deck.fonts) if (f.fallback) this.families.set(f.family, f.fallback.family);
    this.d = { ...deck.defaults, font: this.family(deck.defaults.font) };
  }

  family(name: string): string {
    return this.families.get(name) ?? name;
  }

  /** Points to EMU. */
  e(pt: number): number {
    return Number.isFinite(pt) ? Math.round(pt * this.k * 12700) : 0;
  }

  /** A positive extent in EMU (zero-size frames upset some readers). */
  ext(pt: number): number {
    return Math.max(1270, this.e(pt));
  }
}

function xfrm(w: Writer, x: number, y: number, width: number, height: number, rot = 0, flipH = false, flipV = false, tag = "a:xfrm"): string {
  const deg = ((rot % 360) + 360) % 360;
  const attrs = (deg ? ` rot="${Math.round(deg * 60000)}"` : "") + (flipH ? ' flipH="1"' : "") + (flipV ? ' flipV="1"' : "");
  return `<${tag}${attrs}><a:off x="${w.e(x)}" y="${w.e(y)}"/><a:ext cx="${w.ext(width)}" cy="${w.ext(height)}"/></${tag}>`;
}

function colorXml(color: string, alpha = 1): string {
  const a = alpha < 0.999 ? `<a:alpha val="${Math.round(Math.max(0, alpha) * 100000)}"/>` : "";
  return `<a:srgbClr val="${/^[0-9A-Fa-f]{6}$/.test(color) ? color.toUpperCase() : "000000"}">${a}</a:srgbClr>`;
}

function lineXml(w: Writer, s: ShapeStyle["stroke"]): string {
  if (!s) return "<a:ln><a:noFill/></a:ln>";
  const cap = s.cap === "round" ? "rnd" : s.cap === "square" ? "sq" : "flat";
  const join = s.join === "round" ? "<a:round/>" : s.join === "bevel" ? "<a:bevel/>" : '<a:miter lim="800000"/>';
  let dash = `<a:prstDash val="${s.dash}"/>`;
  if (s.custom && s.custom.length >= 2) {
    const pct = (v: number) => Math.max(1, Math.round((v / Math.max(0.01, s.width)) * 100000));
    let ds = "";
    for (let i = 0; i + 1 < s.custom.length; i += 2) ds += `<a:ds d="${pct(s.custom[i]!)}" sp="${pct(s.custom[i + 1]!)}"/>`;
    dash = `<a:custDash>${ds}</a:custDash>`;
  }
  return `<a:ln w="${Math.min(20116800, Math.max(1, w.e(s.width)))}" cap="${cap}"><a:solidFill>${colorXml(s.color, s.alpha)}</a:solidFill>${dash}${join}</a:ln>`;
}

function styleXml(w: Writer, style: ShapeStyle): string {
  return (style.fill ? `<a:solidFill>${colorXml(style.fill.color, style.fill.alpha)}</a:solidFill>` : "<a:noFill/>") + lineXml(w, style.stroke);
}

function geometryXml(w: Writer, shape: ShapeDrawing): string {
  const cw = w.ext(shape.width);
  const ch = w.ext(shape.height);
  const pt = (x: number, y: number) => `<a:pt x="${Math.min(cw, Math.max(0, w.e(x)))}" y="${Math.min(ch, Math.max(0, w.e(y)))}"/>`;
  let path = "";
  for (const s of shape.geometry.segs) {
    if (s.op === "M") path += `<a:moveTo>${pt(s.x, s.y)}</a:moveTo>`;
    else if (s.op === "L") path += `<a:lnTo>${pt(s.x, s.y)}</a:lnTo>`;
    else if (s.op === "C") path += `<a:cubicBezTo>${pt(s.x1, s.y1)}${pt(s.x2, s.y2)}${pt(s.x, s.y)}</a:cubicBezTo>`;
    else path += "<a:close/>";
  }
  return (
    '<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/>' +
    `<a:pathLst><a:path w="${cw}" h="${ch}"${shape.style.fill ? "" : ' fill="none"'}>${path}</a:path></a:pathLst></a:custGeom>`
  );
}

// --- Text ---

const UNDERLINE: Record<RunStyle["underline"], string> = { none: "none", single: "sng", double: "dbl", dotted: "dotted", dash: "dash", wave: "wavy" };

function rPr(w: Writer, ctx: SlideCtx, s: RunStyle, link: string | null, tag = "a:rPr"): string {
  const size = Math.min(4000, Math.max(1, s.size * w.k));
  let attrs = ` lang="en-US" sz="${Math.round(size * 100)}"`;
  if (s.bold) attrs += ' b="1"';
  if (s.italic) attrs += ' i="1"';
  if (s.underline !== "none") attrs += ` u="${UNDERLINE[s.underline]}"`;
  if (s.strike) attrs += ' strike="sngStrike"';
  if (s.smallCaps) attrs += ' cap="small"';
  if (Math.abs(s.charSpacing) >= 0.01) attrs += ` spc="${Math.max(-400000, Math.min(400000, Math.round(s.charSpacing * w.k * 100)))}"`;
  let baseline = s.vertAlign === "superscript" ? 30 : s.vertAlign === "subscript" ? -25 : 0;
  if (Math.abs(s.position) >= 0.25 && s.size > 0) baseline = (s.position / s.size) * 100;
  if (baseline) attrs += ` baseline="${Math.round(Math.max(-100, Math.min(100, baseline)) * 1000)}"`;
  attrs += ' dirty="0"';
  const family = esc(w.family(s.font));
  let x = `<a:solidFill>${colorXml(s.color)}</a:solidFill>`;
  if (s.shading) x += `<a:highlight>${colorXml(s.shading)}</a:highlight>`;
  x += `<a:latin typeface="${family}"/><a:ea typeface="${family}"/><a:cs typeface="${family}"/>`;
  if (SYMBOL_FONTS.test(s.font)) x += `<a:sym typeface="${family}"/>`;
  if (link) x += `<a:hlinkClick r:id="${ctx.hyperlink(link)}"/>`;
  return `<${tag}${attrs}>${x}</${tag}>`;
}

const AUTONUM: Record<Exclude<ListLevelDef["format"], "bullet">, string> = {
  decimal: "arabic",
  lowerLetter: "alphaLc",
  upperLetter: "alphaUc",
  lowerRoman: "romanLc",
  upperRoman: "romanUc",
};

function bulletXml(w: Writer, item: { level: ListLevelDef; value: number } | null): string {
  if (!item) return "<a:buNone/>";
  const lvl = item.level;
  let x = "";
  if (lvl.color) x += `<a:buClr>${colorXml(lvl.color)}</a:buClr>`;
  if (lvl.size) x += `<a:buSzPts val="${Math.round(Math.min(4000, Math.max(1, lvl.size * w.k)) * 100)}"/>`;
  if (lvl.format === "bullet") {
    if (lvl.font) x += `<a:buFont typeface="${esc(w.family(lvl.font))}"/>`;
    return x + `<a:buChar char="${esc(lvl.text || "•")}"/>`;
  }
  if (lvl.font) x += `<a:buFont typeface="${esc(w.family(lvl.font))}"/>`;
  const { prefix, suffix } = labelParts(lvl.text);
  const kind = prefix === "(" && suffix === ")" ? "ParenBoth" : suffix === ")" ? "ParenR" : suffix === "" && lvl.format === "decimal" ? "Plain" : "Period";
  const start = Math.max(1, Math.min(32767, item.value));
  return x + `<a:buAutoNum type="${AUTONUM[lvl.format]}${kind}"${start !== 1 ? ` startAt="${start}"` : ""}/>`;
}

const ALIGN: Record<Paragraph["align"], string> = { left: "l", center: "ctr", right: "r", both: "just" };

function paragraphXml(w: Writer, ctx: SlideCtx, p: Paragraph): string {
  const ps = pieces(p.inlines, w.d);
  const item = w.numbering.next(p);
  const marL = Math.max(0, w.e(p.indentLeft));
  const indent = Math.max(-marL, w.e(p.firstLine));
  let attrs = "";
  if (marL) attrs += ` marL="${Math.min(51206400, marL)}"`;
  const marR = Math.max(0, w.e(p.indentRight));
  if (marR) attrs += ` marR="${Math.min(51206400, marR)}"`;
  if (indent) attrs += ` indent="${Math.max(-51206400, Math.min(51206400, indent))}"`;
  attrs += ` algn="${p.bidi && p.align === "left" ? "r" : p.bidi && p.align === "right" ? "l" : ALIGN[p.align]}"`;
  if (p.bidi) attrs += ' rtl="1"';
  let pPr = "";
  if (p.line.rule === "auto") pPr += `<a:lnSpc><a:spcPct val="${Math.round(Math.max(0.1, p.line.value) * 100000)}"/></a:lnSpc>`;
  else pPr += `<a:lnSpc><a:spcPts val="${Math.max(0, Math.min(158400, Math.round(p.line.value * w.k * 100)))}"/></a:lnSpc>`;
  if (p.spaceBefore > 0) pPr += `<a:spcBef><a:spcPts val="${Math.min(158400, Math.round(p.spaceBefore * w.k * 100))}"/></a:spcBef>`;
  if (p.spaceAfter > 0) pPr += `<a:spcAft><a:spcPts val="${Math.min(158400, Math.round(p.spaceAfter * w.k * 100))}"/></a:spcAft>`;
  pPr += bulletXml(w, item);
  const tabs = [...p.tabs].filter((t) => t.pos > 0).sort((a, b) => a.pos - b.pos);
  if (tabs.length > 0) {
    const algn = (a: string) => (a === "center" ? "ctr" : a === "right" ? "r" : a === "decimal" ? "dec" : "l");
    pPr += `<a:tabLst>${tabs.map((t) => `<a:tab pos="${Math.min(51206400, w.e(t.pos))}" algn="${algn(t.align)}"/>`).join("")}</a:tabLst>`;
  }
  let runs = "";
  for (const x of ps) {
    if (x.kind === "text") runs += `<a:r>${rPr(w, ctx, x.style, x.link)}<a:t>${esc(x.text)}</a:t></a:r>`;
    else if (x.kind === "tab") runs += `<a:r>${rPr(w, ctx, x.style, null)}<a:t>\t</a:t></a:r>`;
    else runs += `<a:br>${rPr(w, ctx, p.markStyle ?? plainStyle(w.d, { size: paraSize(p, ps, w.d) }), null)}</a:br>`;
  }
  const endStyle = p.markStyle ?? [...ps].reverse().find((x): x is Extract<Piece, { kind: "text" }> => x.kind === "text")?.style ?? plainStyle(w.d);
  return `<a:p><a:pPr${attrs}>${pPr}</a:pPr>${runs}${rPr(w, ctx, endStyle, null, "a:endParaRPr")}</a:p>`;
}

function txBodyXml(w: Writer, ctx: SlideCtx, paragraphs: Paragraph[], bodyPr: string, tag = "p:txBody"): string {
  const body = paragraphs.map((p) => paragraphXml(w, ctx, p)).join("") || `<a:p><a:endParaRPr lang="en-US" dirty="0"/></a:p>`;
  return `<${tag}>${bodyPr}<a:lstStyle/>${body}</${tag}>`;
}

function textFrameXml(w: Writer, ctx: SlideCtx, item: Extract<SlideItem, { kind: "text" }>): string {
  const id = ctx.id();
  const wrap = singleLine(item.paragraphs, item.height, w.d) ? "none" : "square";
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Text ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr>${xfrm(w, item.x, item.y, item.width, item.height)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>` +
    txBodyXml(w, ctx, item.paragraphs, `<a:bodyPr wrap="${wrap}" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="t"><a:noAutofit/></a:bodyPr>`) +
    "</p:sp>"
  );
}

// --- Drawings ---

function shapeXml(w: Writer, ctx: SlideCtx, s: ShapeDrawing): string {
  const id = ctx.id();
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr>${xfrm(w, s.x, s.y, s.width, s.height)}${geometryXml(w, s)}${styleXml(w, s.style)}</p:spPr>` +
    "</p:sp>"
  );
}

function textBoxXml(w: Writer, ctx: SlideCtx, b: TextBoxDrawing): string {
  const id = ctx.id();
  const fill = b.fill ? `<a:solidFill>${colorXml(b.fill)}</a:solidFill>` : "<a:noFill/>";
  const line = b.border ? `<a:ln w="${Math.min(20116800, Math.max(1, w.e(b.border.width)))}"><a:solidFill>${colorXml(b.border.color)}</a:solidFill></a:ln>` : "<a:ln><a:noFill/></a:ln>";
  const paragraphs = b.blocks.map((p) => ({ ...p, inlines: p.inlines.filter((i) => i.type !== "drawing") }));
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Text Box ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr>${xfrm(w, b.x, b.y, b.width, b.height, b.rotation)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill}${line}</p:spPr>` +
    txBodyXml(w, ctx, paragraphs, `<a:bodyPr vert="${b.vertical}" wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="t"><a:noAutofit/></a:bodyPr>`) +
    "</p:sp>"
  );
}

function pictureXml(w: Writer, ctx: SlideCtx, pic: PictureChild): string {
  const id = ctx.id();
  const rid = ctx.image(pic.image);
  let crop = "";
  if (pic.crop) {
    const c = pic.crop;
    const v = (f: number) => Math.round(Math.max(0, Math.min(1, f)) * 100000);
    if (c.left + c.top + c.right + c.bottom > 0.0005) crop = `<a:srcRect l="${v(c.left)}" t="${v(c.top)}" r="${v(c.right)}" b="${v(c.bottom)}"/>`;
  }
  return (
    `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}" descr="${esc(pic.description)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>` +
    `<p:blipFill><a:blip r:embed="${rid}"/>${crop}<a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
    `<p:spPr>${xfrm(w, pic.x, pic.y, pic.width, pic.height, pic.rotation, pic.flipH, pic.flipV)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
    "</p:pic>"
  );
}

function groupXml(w: Writer, ctx: SlideCtx, g: GroupDrawing): string {
  const id = ctx.id();
  const off = `<a:off x="${w.e(g.x)}" y="${w.e(g.y)}"/>`;
  const ext = `<a:ext cx="${w.ext(g.width)}" cy="${w.ext(g.height)}"/>`;
  const children = g.children
    .map((c) => (c.kind === "shape" ? shapeXml(w, ctx, c) : c.kind === "textbox" ? textBoxXml(w, ctx, c) : pictureXml(w, ctx, c)))
    .join("");
  return (
    `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${id}" name="Group ${id}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    `<p:grpSpPr><a:xfrm>${off}${ext}<a:chOff x="${w.e(g.x)}" y="${w.e(g.y)}"/><a:chExt cx="${w.ext(g.width)}" cy="${w.ext(g.height)}"/></a:xfrm></p:grpSpPr>` +
    children +
    "</p:grpSp>"
  );
}

// --- Tables ---

function borderLine(w: Writer, tag: string, b: Border | undefined): string {
  if (!b) return `<a:${tag} w="0"><a:noFill/></a:${tag}>`;
  const dash = b.style === "dashed" ? "dash" : b.style === "dotted" ? "sysDot" : "solid";
  const cmpd = b.style === "double" ? ' cmpd="dbl"' : "";
  return `<a:${tag} w="${Math.min(20116800, Math.max(1, w.e(b.width)))}"${cmpd}><a:solidFill>${colorXml(b.color)}</a:solidFill><a:prstDash val="${dash}"/></a:${tag}>`;
}

function cellXml(w: Writer, ctx: SlideCtx, cell: Cell | null, merge: string): string {
  const c: Cell = cell ?? { gridSpan: 1, vMerge: null, borders: {}, shading: null, vAlign: "top", margins: { top: 0, left: 0, bottom: 0, right: 0 }, blocks: [] };
  const paragraphs = c.blocks.flatMap((b): Paragraph[] => (b.type === "p" ? [b] : b.rows.flatMap((r) => r.cells.flatMap((x) => x.blocks.filter((y): y is Paragraph => y.type === "p")))));
  const usable = paragraphs.filter((p) => hasText(pieces(p.inlines, w.d)) || p === paragraphs[0]);
  const m = c.margins;
  const anchor = c.vAlign === "center" ? "ctr" : c.vAlign === "bottom" ? "b" : "t";
  const tcPr =
    `<a:tcPr marL="${w.e(m.left)}" marR="${w.e(m.right)}" marT="${w.e(m.top)}" marB="${w.e(m.bottom)}" anchor="${anchor}">` +
    borderLine(w, "lnL", c.borders.left) +
    borderLine(w, "lnR", c.borders.right) +
    borderLine(w, "lnT", c.borders.top) +
    borderLine(w, "lnB", c.borders.bottom) +
    (c.shading ? `<a:solidFill>${colorXml(c.shading)}</a:solidFill>` : "<a:noFill/>") +
    "</a:tcPr>";
  return `<a:tc${merge}>${txBodyXml(w, ctx, usable, "<a:bodyPr/>", "a:txBody")}${tcPr}</a:tc>`;
}

function tableXml(w: Writer, ctx: SlideCtx, item: Extract<SlideItem, { kind: "table" }>): string {
  const t: Table = item.table;
  const rows = t.rows.filter((r) => r.cells.length > 0);
  const n = t.columns.length;
  if (rows.length === 0 || n === 0) return "";
  // Grid position of every cell, and how many rows each vertical merge spans.
  const grid: (Cell | null)[][] = rows.map((r) => {
    const line: (Cell | null)[] = Array(n).fill(null);
    let col = 0;
    for (const c of r.cells) {
      if (col < n) line[col] = c;
      col += Math.max(1, c.gridSpan);
    }
    return line;
  });
  const spanOf = (c: Cell) => Math.max(1, Math.min(c.gridSpan, n));
  let body = "";
  rows.forEach((row, ri) => {
    let x = "";
    for (let col = 0; col < n; ) {
      const cell = grid[ri]![col] ?? null;
      const span = cell ? Math.min(spanOf(cell), n - col) : 1;
      let merge = span > 1 ? ` gridSpan="${span}"` : "";
      if (cell?.vMerge === "restart") {
        let down = 1;
        while (ri + down < rows.length && grid[ri + down]![col]?.vMerge === "continue") down++;
        if (down > 1) merge += ` rowSpan="${down}"`;
      } else if (cell?.vMerge === "continue") merge += ' vMerge="1"';
      x += cellXml(w, ctx, cell, merge);
      for (let k = 1; k < span; k++) x += cellXml(w, ctx, null, cell?.vMerge === "continue" ? ' hMerge="1" vMerge="1"' : ' hMerge="1"');
      col += span;
    }
    body += `<a:tr h="${w.ext(row.height)}">${x}</a:tr>`;
  });
  const id = ctx.id();
  const width = t.columns.reduce((a, b) => a + b, 0);
  const height = rows.reduce((a, r) => a + r.height, 0);
  return (
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>` +
    xfrm(w, item.x, item.y, width, height, 0, false, false, "p:xfrm") +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/>' +
    `<a:tblGrid>${t.columns.map((c) => `<a:gridCol w="${w.ext(c)}"/>`).join("")}</a:tblGrid>` +
    body +
    "</a:tbl></a:graphicData></a:graphic></p:graphicFrame>"
  );
}

// --- Parts ---

const EMPTY_TREE =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

function slideXml(w: Writer, ctx: SlideCtx, items: SlideItem[]): string {
  let tree = "";
  for (const it of items) {
    if (it.kind === "text") tree += textFrameXml(w, ctx, it);
    else if (it.kind === "table") tree += tableXml(w, ctx, it);
    else {
      const d = it.drawing;
      tree += d.kind === "shape" ? shapeXml(w, ctx, d) : d.kind === "textbox" ? textBoxXml(w, ctx, d) : d.kind === "group" ? groupXml(w, ctx, d) : pictureXml(w, ctx, d);
    }
  }
  return `${HEADER}<p:sld ${NSDECL}><p:cSld><p:spTree>${EMPTY_TREE}${tree}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

function themeXml(font: string): string {
  const f = esc(font);
  const solid = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const line = (wd: number) => `<a:ln w="${wd}" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/><a:miter lim="800000"/></a:ln>`;
  const clr = (tag: string, v: string) => `<a:${tag}><a:srgbClr val="${v}"/></a:${tag}>`;
  return (
    `${HEADER}<a:theme xmlns:a="${NS.a}" name="Office Theme"><a:themeElements>` +
    '<a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>' +
    clr("dk2", "44546A") + clr("lt2", "E7E6E6") + clr("accent1", "4472C4") + clr("accent2", "ED7D31") + clr("accent3", "A5A5A5") +
    clr("accent4", "FFC000") + clr("accent5", "5B9BD5") + clr("accent6", "70AD47") + clr("hlink", "0563C1") + clr("folHlink", "954F72") +
    "</a:clrScheme>" +
    `<a:fontScheme name="Office"><a:majorFont><a:latin typeface="${f}"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>` +
    `<a:minorFont><a:latin typeface="${f}"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>` +
    '<a:fmtScheme name="Office">' +
    `<a:fillStyleLst>${solid}${solid}${solid}</a:fillStyleLst>` +
    `<a:lnStyleLst>${line(6350)}${line(12700)}${line(19050)}</a:lnStyleLst>` +
    "<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>" +
    `<a:bgFillStyleLst>${solid}${solid}${solid}</a:bgFillStyleLst>` +
    "</a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>"
  );
}

function masterXml(): string {
  const lvl = (sz: number) => `<a:lvl1pPr><a:defRPr sz="${sz}"/></a:lvl1pPr>`;
  return (
    `${HEADER}<p:sldMaster ${NSDECL}><p:cSld>` +
    '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>' +
    `<p:spTree>${EMPTY_TREE}</p:spTree></p:cSld>` +
    '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
    '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>' +
    `<p:txStyles><p:titleStyle>${lvl(4400)}</p:titleStyle><p:bodyStyle>${lvl(2800)}</p:bodyStyle>` +
    '<p:otherStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr><a:lvl1pPr marL="0" algn="l"><a:defRPr sz="1800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr></p:otherStyle>' +
    "</p:txStyles></p:sldMaster>"
  );
}

function layoutXml(): string {
  return `${HEADER}<p:sldLayout ${NSDECL} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${EMPTY_TREE}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
}

function relsXml(rels: [string, string, string][]): string {
  return (
    HEADER +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    rels.map(([id, type, target]) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`).join("") +
    "</Relationships>"
  );
}

function coreXml(props: SlideDeck["properties"]): string {
  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const el = (tag: string, v: string | null) => (v ? `<${tag}>${esc(v)}</${tag}>` : "");
  return (
    HEADER +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    el("dc:title", props.title) +
    el("dc:subject", props.subject) +
    el("dc:creator", props.author) +
    el("cp:keywords", props.keywords) +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>` +
    "</cp:coreProperties>"
  );
}

/** Writes a PowerPoint presentation (.pptx) from a slide deck. */
export function writePptx(deck: SlideDeck): Uint8Array {
  const w = new Writer(deck);
  const files: Zippable = {};
  const overrides: [string, string][] = [];
  const slides = deck.slides.length > 0 ? deck.slides : [{ items: [] }];

  slides.forEach((s, i) => {
    const ctx = new SlideCtx(w);
    files[`ppt/slides/slide${i + 1}.xml`] = strToU8(slideXml(w, ctx, s.items));
    files[`ppt/slides/_rels/slide${i + 1}.xml.rels`] = strToU8(ctx.relsXml());
    overrides.push([`/ppt/slides/slide${i + 1}.xml`, CT.slide]);
  });

  const cx = Math.max(MIN_SLIDE, Math.min(MAX_SLIDE, w.e(deck.width)));
  const cy = Math.max(MIN_SLIDE, Math.min(MAX_SLIDE, w.e(deck.height)));
  files["ppt/presentation.xml"] = strToU8(
    `${HEADER}<p:presentation ${NSDECL} saveSubsetFonts="1">` +
      '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
      `<p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join("")}</p:sldIdLst>` +
      `<p:sldSz cx="${cx}" cy="${cy}"/><p:notesSz cx="6858000" cy="9144000"/>` +
      "</p:presentation>",
  );
  const n = slides.length;
  files["ppt/_rels/presentation.xml.rels"] = strToU8(
    relsXml([
      ["rId1", REL.slideMaster, "slideMasters/slideMaster1.xml"],
      ...slides.map((_, i): [string, string, string] => [`rId${i + 2}`, REL.slide, `slides/slide${i + 1}.xml`]),
      [`rId${n + 2}`, REL.presProps, "presProps.xml"],
      [`rId${n + 3}`, REL.viewProps, "viewProps.xml"],
      [`rId${n + 4}`, REL.theme, "theme/theme1.xml"],
      [`rId${n + 5}`, REL.tableStyles, "tableStyles.xml"],
    ]),
  );
  files["ppt/slideMasters/slideMaster1.xml"] = strToU8(masterXml());
  files["ppt/slideMasters/_rels/slideMaster1.xml.rels"] = strToU8(
    relsXml([
      ["rId1", REL.slideLayout, "../slideLayouts/slideLayout1.xml"],
      ["rId2", REL.theme, "../theme/theme1.xml"],
    ]),
  );
  files["ppt/slideLayouts/slideLayout1.xml"] = strToU8(layoutXml());
  files["ppt/slideLayouts/_rels/slideLayout1.xml.rels"] = strToU8(relsXml([["rId1", REL.slideMaster, "../slideMasters/slideMaster1.xml"]]));
  files["ppt/theme/theme1.xml"] = strToU8(themeXml(w.d.font));
  files["ppt/presProps.xml"] = strToU8(`${HEADER}<p:presentationPr ${NSDECL}/>`);
  files["ppt/viewProps.xml"] = strToU8(`${HEADER}<p:viewPr ${NSDECL}/>`);
  files["ppt/tableStyles.xml"] = strToU8(`${HEADER}<a:tblStyleLst xmlns:a="${NS.a}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`);
  for (const f of w.media.files.values()) files[`ppt/media/${f.name}`] = [f.data, { level: 0 }];
  files["docProps/core.xml"] = strToU8(coreXml(deck.properties));
  files["docProps/app.xml"] = strToU8(
    `${HEADER}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>PDF ToolBox</Application><Slides>${n}</Slides></Properties>`,
  );
  files["_rels/.rels"] = strToU8(
    relsXml([
      ["rId1", REL.officeDocument, "ppt/presentation.xml"],
      ["rId2", REL.core, "docProps/core.xml"],
      ["rId3", REL.app, "docProps/app.xml"],
    ]),
  );
  overrides.push(
    ["/ppt/presentation.xml", CT.presentation],
    ["/ppt/slideMasters/slideMaster1.xml", CT.master],
    ["/ppt/slideLayouts/slideLayout1.xml", CT.layout],
    ["/ppt/theme/theme1.xml", CT.theme],
    ["/ppt/presProps.xml", CT.presProps],
    ["/ppt/viewProps.xml", CT.viewProps],
    ["/ppt/tableStyles.xml", CT.tableStyles],
    ["/docProps/core.xml", CT.core],
    ["/docProps/app.xml", CT.app],
  );
  const types =
    HEADER +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Default Extension="png" ContentType="image/png"/>' +
    '<Default Extension="jpeg" ContentType="image/jpeg"/>' +
    overrides.map(([part, type]) => `<Override PartName="${part}" ContentType="${type}"/>`).join("") +
    "</Types>";
  const ordered: Zippable = { "[Content_Types].xml": strToU8(types) };
  for (const [k, v] of Object.entries(files)) ordered[k] = v;
  return zipSync(ordered, { level: 6 });
}
