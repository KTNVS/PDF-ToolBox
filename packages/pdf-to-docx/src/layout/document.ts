import type { Block, Border, Drawing, Footnote, HeaderFooter, Inline, Paragraph, ParagraphStyleDef, Section, TextBoxDrawing, WordDocument } from "../doc.ts";
import type { PdfSource } from "../extract/document.ts";
import type { MuPdf } from "../extract/mupdfLoader.ts";
import type { FontInfo, Fragment, GraphicItem, OutlineEntry, PageModel, PathItem, Rect } from "../model.ts";
import { applyDecorations, applyLinks, vectorBullets } from "./decorations.ts";
import { buildFigures, mergeDotRuns, textBoxForRotated, type FigureContext, type PlacedDrawing } from "./figures.ts";
import { borderOf, layoutFlow, type FlowItem } from "./flow.ts";
import type { Float, FloatCandidate } from "./floats.ts";
import { mapFont, Metrics, wordSize } from "./fonts.ts";
import { area, intersect, median, overlapArea } from "./geom.ts";
import { classify, dedupe, type Rule } from "./graphics.ts";
import { detectRepeated, type RepeatedBand } from "./headerFooter.ts";
import { buildLines, type Line } from "./lines.ts";
import type { FlowContext, ParagraphMeta } from "./paragraphs.ts";
import { buildMath, setCmIsMath, type MathRule } from "./math.ts";
import { detectFootnotes, type FoundNote } from "./footnotes.ts";
import { joinAcrossPages } from "./pages.ts";
import { detectTables, taggedTables, type TableRegion } from "./tables.ts";
import { styleOf } from "./runs.ts";
import { boxBottom, boxTop } from "./vertical.ts";

export interface LayoutOptions {
  onProgress?: (done: number, total: number) => void;
  signal?: { throwIfAborted(): void };
}

export interface PageAnalysis {
  /** Footnotes moved out of the page flow, and where the footnote area ends. */
  notes: FoundNote[];
  noteBottom: number;
  page: PageModel;
  lines: Line[];
  tables: TableRegion[];
  drawings: PlacedDrawing[];
  backgrounds: PlacedDrawing[];
  rotated: Fragment[];
  /** Lines removed as header/footer. */
  hf: Set<Line>;
  /** A rule along the running header (under it) or footer (over it), as wide as its text or wider. */
  bandRules: { header: Rule | null; footer: Rule | null };
}

/**
 * Marks the fonts the PDF kerns: at least 2% of their letter pairs sit closer than the letters'
 * advances (Calibri printed by a browser), not none or a stray few (PowerPoint's own export, or
 * Times, which has few pairs to kern).
 */
function markKerned(lines: Line[]): void {
  const stats = new Map<string, { fonts: Set<FontInfo>; pairs: number; kerned: number }>();
  for (const l of lines) {
    const cs = l.chars;
    for (let i = 0; i + 1 < cs.length; i++) {
      const a = cs[i]!;
      const b = cs[i + 1]!;
      if (a.font !== b.font || a.size !== b.size || Math.abs(a.oy - b.oy) > 0.01 || !/\p{L}/u.test(a.c) || !/\p{L}/u.test(b.c)) continue;
      let s = stats.get(a.font.name);
      if (!s) stats.set(a.font.name, (s = { fonts: new Set(), pairs: 0, kerned: 0 }));
      s.fonts.add(a.font);
      s.pairs++;
      if (b.x0 - a.x1 < -0.012 * a.size) s.kerned++;
    }
  }
  for (const s of stats.values()) {
    const kerned = s.kerned >= 5 && s.kerned >= 0.02 * s.pairs;
    for (const f of s.fonts) f.kerned = kerned;
  }
}

export function emptyParagraph(): Paragraph {
  return {
    type: "p",
    styleId: null,
    align: "left",
    indentLeft: 0,
    indentRight: 0,
    firstLine: 0,
    spaceBefore: 0,
    spaceAfter: 0,
    line: { rule: "auto", value: 1 },
    tabs: [],
    numbering: null,
    keepNext: false,
    keepLines: false,
    pageBreakBefore: false,
    shading: null,
    borders: null,
    outlineLevel: null,
    bidi: false,
    inlines: [],
    markStyle: null,
    section: null,
  };
}

export function hashBytes(data: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < data.length; i++) {
    h ^= data[i]!;
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(16)}-${data.length}`;
}

/** Most common value by weight. */
function mode<T>(entries: Iterable<[T, number]>, fallback: T): T {
  const m = new Map<T, number>();
  let best = fallback;
  let n = -1;
  for (const [k, w] of entries) {
    const v = (m.get(k) ?? 0) + w;
    m.set(k, v);
    if (v > n) [best, n] = [k, v];
  }
  return best;
}

export interface AnalyseOptions extends LayoutOptions {
  /** Move footnotes out of the page flow (default true). Slides keep them as page text. */
  footnotes?: boolean;
  /** Fit justified lines with Word's squeezed spaces (default true). Slides don't squeeze. */
  squeeze?: boolean;
  /**
   * Leave the running header's and footer's rules out of the page's drawings (default true): the
   * flowing layout draws them as the parts' paragraph borders. Slides keep them as drawn.
   */
  bandRules?: boolean;
}

/** Everything pass 1 learns about the pages, shared by the flowing (Word) and positioned (slides) layouts. */
export interface DocumentAnalysis {
  meta: ReturnType<PdfSource["meta"]>;
  pageCount: number;
  analyses: PageAnalysis[];
  header: RepeatedBand | null;
  footer: RepeatedBand | null;
  bodySize: number;
  bodyFont: string;
  bodyColor: string;
  lineRatio: number;
  runCtx: FlowContext["run"];
  flowCtx: FlowContext;
  paraMeta: Map<Paragraph, ParagraphMeta>;
  anchorName: (page: number) => string | null;
}

/**
 * Pass 1: extracts and analyses every page: lines, maths, decorations, tables, figures, footnotes,
 * and repeated headers and footers.
 */
export function analyseDocument(mupdf: MuPdf, src: PdfSource, indices: number[], options: AnalyseOptions): DocumentAnalysis {
  const metrics = new Metrics(mupdf);
  const meta = src.meta();
  const pageCount = indices.length;

  // Pass 1: extract and analyse every page.
  const pages: PageModel[] = [];
  for (const index of indices) {
    options.signal?.throwIfAborted();
    pages.push(src.extractPage(index));
    options.onProgress?.(pages.length, indices.length * 2);
  }
  const allLines = pages.map((p) => buildLines(p.fragments));
  markKerned(allLines.flatMap((a) => a.lines));

  // Document statistics.
  const sizeEntries: [number, number][] = [];
  const fontEntries: [string, number][] = [];
  const colorEntries: [string, number][] = [];
  const ratios: number[] = [];
  for (const { lines } of allLines) {
    for (const l of lines) {
      for (const c of l.chars) {
        if (!c.c.trim()) continue;
        sizeEntries.push([Math.round(c.size * 2) / 2, 1]);
        fontEntries.push([mapFont(c.font).family, 1]);
        colorEntries.push([c.color, 1]);
      }
    }
    const sorted = [...lines].sort((a, b) => a.baseline - b.baseline);
    for (let i = 1; i < sorted.length; i++) {
      const a = sorted[i - 1]!;
      const b = sorted[i]!;
      if (Math.abs(a.size - b.size) > 0.3) continue;
      const r = (b.baseline - a.baseline) / b.size;
      if (r > 0.95 && r < 1.8 && Math.min(a.bbox[2], b.bbox[2]) > Math.max(a.bbox[0], b.bbox[0])) ratios.push(r);
    }
  }
  const bodySize = mode(sizeEntries, 11);
  // Papers set in Times with Computer Modern maths: CM text fonts there are maths only.
  {
    let cm = 0;
    let all = 0;
    for (const { lines } of allLines)
      for (const l of lines)
        for (const c of l.chars) {
          if (!c.c.trim()) continue;
          all++;
          if (c.font.tex === "tx") cm++;
        }
    setCmIsMath(all > 0 && cm / all < 0.25);
  }
  const bodyFont = mode(fontEntries, "Arial");
  const bodyColor = mode(colorEntries, "000000");
  const lineRatio = ratios.length ? Math.min(1.6, Math.max(1.05, median(ratios))) : 1.2;

  // Internal link targets.
  const targets = new Set<number>();
  for (const p of pages) for (const l of p.links) if (l.page !== null) targets.add(l.page);
  const anchorName = (page: number) => (targets.has(page) && indices.includes(page) ? `page_${page + 1}` : null);

  const paraMeta = new Map<Paragraph, ParagraphMeta>();
  const runCtx = { metrics, fallbackFont: bodyFont, pageAnchor: anchorName };
  const flowCtx: FlowContext = { run: runCtx, lineRatio, emptyParagraph, meta: paraMeta, lists: [], squeeze: options.squeeze !== false };

  // Headers and footers.
  const pageInfo = pages.map((p, i) => ({
    lines: allLines[i]!.lines,
    height: p.height,
    shapes: p.graphics.filter((g) => g.kind === "path" && (g.fill || g.stroke)).map((g) => g.bbox),
    index: indices[i]!,
  }));
  const header = detectRepeated(pageInfo, "top");
  const footer = detectRepeated(pageInfo, "bottom");

  const analyses: PageAnalysis[] = [];
  let footnoteCount = 0;
  pages.forEach((page, pi) => {
    options.signal?.throwIfAborted();
    const { lines: rawLines, rotated } = allLines[pi]!;
    const hf = new Set<Line>([...(header?.perPage[pi] ?? []), ...(footer?.perPage[pi] ?? [])]);
    let lines = rawLines.filter((l) => !hf.has(l));
    // Footnotes leave the page flow; their marks in the body become references.
    const fn = options.footnotes === false ? null : detectFootnotes(lines, page.graphics, page.height, bodySize);
    if (fn) {
      lines = lines.filter((l) => !fn.lines.has(l));
      for (const n of fn.notes) {
        n.refChars[0]!.footnote = { id: ++footnoteCount, mark: n.mark };
        for (const c of n.refChars.slice(1)) c.footnoteRest = true;
      }
    }
    const pageRect: Rect = [0, 0, page.width, page.height];

    let graphics = dedupe(page.graphics).filter((g) => g !== fn?.separator);
    // Scanned pages with an OCR text layer: keep the text, drop the page image.
    const invisible = page.fragments.filter((f) => f.invisible).length;
    if (invisible > 0 && invisible >= page.fragments.length * 0.5) {
      graphics = graphics.filter((g) => !(g.kind === "image" && area(g.visible) > area(pageRect) * 0.5));
    }
    // Mathematics first: fraction bars and radical signs must not be read as underlines or rules.
    {
      const pre = classify(graphics, pageRect);
      const mathRules: MathRule[] = pre.rules
        .filter((r) => r.orient === "h" && r.thickness <= 1.5 && !r.invisible && r.to - r.from < page.width * 0.5)
        .map((r) => ({ x0: r.from, x1: r.to, y: r.pos, sources: r.sources }));
      const mp = buildMath(lines, mathRules);
      lines = mp.lines;
      const usedMath = new Set(mp.usedRules);
      // Footnotes hold maths too (their lines left the flow before this pass).
      for (const n of fn?.notes ?? []) {
        const np = buildMath(
          n.lines,
          mathRules.filter((r) => !r.sources.some((s) => usedMath.has(s))),
        );
        n.lines = np.lines.sort((a, b) => a.baseline - b.baseline);
        for (const s of np.usedRules) usedMath.add(s);
      }
      if (usedMath.size > 0) graphics = graphics.filter((g) => !(g.kind === "path" && usedMath.has(g)));
    }
    const bulletPaths = vectorBullets(lines, graphics);
    graphics = graphics.filter((g) => !(g.kind === "path" && bulletPaths.has(g)));
    graphics = mergeDotRuns(graphics);
    const cls = classify(graphics, pageRect);
    // Underlines, highlights and links in the running header and footer and in footnotes too.
    const asideLines = [...hf, ...(fn?.notes.flatMap((n) => n.lines) ?? [])];
    const usedDeco = applyDecorations([...lines, ...asideLines], cls.rules, cls.boxes);
    applyLinks([...lines, ...asideLines], page.links);
    let rules = cls.rules.filter((r) => !r.sources.some((s) => usedDeco.has(s)));
    // A line under the running header or over the footer belongs to it, not to the page's text:
    // as a drawing in the body it would stretch Word's text area into the footer (footnotes
    // then sit on the footer's rule).
    const bandRule = (band: Line[], kind: "header" | "footer"): Rule | null => {
      if (band.length === 0) return null;
      const x0 = Math.min(...band.map((l) => l.bbox[0]));
      const x1 = Math.max(...band.map((l) => l.bbox[2]));
      const size = Math.max(...band.map((l) => l.size));
      const edge = kind === "header" ? Math.max(...band.map((l) => l.bbox[3])) : Math.min(...band.map((l) => l.bbox[1]));
      const near = (r: Rule) => (kind === "header" ? r.pos > edge - 1 && r.pos < edge + 1.5 * size : r.pos < edge + 1 && r.pos > edge - 1.5 * size);
      return rules.find((r) => r.orient === "h" && !r.invisible && r.thickness <= 2 && r.from <= x0 + 2 && r.to >= x1 - 2 && near(r)) ?? null;
    };
    const bandRules = { header: bandRule(header?.perPage[pi] ?? [], "header"), footer: bandRule(footer?.perPage[pi] ?? [], "footer") };
    const bandPaths = new Set<PathItem>([bandRules.header, bandRules.footer].flatMap((r) => r?.sources ?? []));
    if (options.bandRules !== false && bandPaths.size > 0) rules = rules.filter((r) => !r.sources.some((s) => bandPaths.has(s)));
    const boxes = cls.boxes.filter((b) => !usedDeco.has(b.source));
    const det = detectTables(rules, boxes, lines, cls.others, bodySize);
    if (page.tagged) {
      const tt = taggedTables(lines.filter((l) => !det.usedLines.has(l)));
      det.tables.push(...tt.tables);
      for (const l of tt.usedLines) det.usedLines.add(l);
    }
    const used = new Set<PathItem>([...usedDeco, ...det.usedPaths, ...cls.ignored, ...(options.bandRules !== false ? bandPaths : [])]);
    // Remaining graphics in painting order.
    const leftover: GraphicItem[] = [];
    const seen = new Set<GraphicItem>();
    for (const g of graphics) {
      if (g.kind === "path" && used.has(g)) continue;
      if (seen.has(g)) continue;
      seen.add(g);
      leftover.push(g);
    }
    const freeLines = lines.filter((l) => !det.usedLines.has(l));
    const figCtx: FigureContext = {
      run: runCtx,
      raster: (region) => src.renderRegion(page.index, region, { dpi: 200 * page.scale, withoutText: true, transparent: false }, page.scale),
      hashBytes,
      emptyParagraph,
    };
    const rot = [...rotated];
    const fig = buildFigures(leftover, boxes.filter((b) => !used.has(b.source)), freeLines, rot, figCtx, area(pageRect));
    analyses.push({
      notes: fn?.notes ?? [],
      noteBottom: fn ? Math.max(...[...fn.lines].map((l) => l.bbox[3])) : 0,
      page,
      lines: freeLines.filter((l) => !fig.usedLines.has(l)),
      tables: det.tables,
      drawings: fig.drawings,
      backgrounds: fig.backgrounds,
      rotated: rot,
      hf,
      bandRules,
    });
    options.onProgress?.(indices.length + pi + 1, indices.length * 2);
  });
  // Footnotes: Word numbers them when the PDF did 1, 2, 3...; otherwise the marks are kept. Decided
  // before any text is laid out, so references and notes agree.
  const allNotes = analyses.flatMap((a) => a.notes);
  if (allNotes.every((n, i) => n.mark === String(i + 1))) for (const n of allNotes) n.refChars[0]!.footnote!.mark = null;

  return { meta, pageCount, analyses, header, footer, bodySize, bodyFont, bodyColor, lineRatio, runCtx, flowCtx, paraMeta, anchorName };
}

export function layoutDocument(mupdf: MuPdf, src: PdfSource, indices: number[], options: LayoutOptions): WordDocument {
  const { meta, analyses, header, footer, bodySize, bodyFont, bodyColor, lineRatio, runCtx, flowCtx, paraMeta, anchorName } = analyseDocument(mupdf, src, indices, options);
  // Margins per page size, from the flow content of all pages of that size.
  const sizeKey = (p: PageModel) => `${Math.round(p.width)}x${Math.round(p.height)}`;
  const margins = new Map<string, Section["margins"]>();
  const groups = new Map<string, PageAnalysis[]>();
  for (const a of analyses) {
    const k = sizeKey(a.page);
    let g = groups.get(k);
    if (!g) groups.set(k, (g = []));
    g.push(a);
  }
  // Page numbers: Word's PAGE field counts on from the first page's shown number.
  const pageOffset = header?.pageOffset ?? footer?.pageOffset ?? null;
  const firstNumber = pageOffset !== null ? Math.max(0, indices[0]! + pageOffset) : 1;
  // The pages whose band lines make the parts: the odd pages' and, in books, the even pages'.
  const repsOf = (band: RepeatedBand | null): [number, number | null] | null => {
    if (!band) return null;
    if (!band.alternate) return [band.representative, null];
    const [a, b] = band.alternate;
    return (firstNumber + a) % 2 === 1 ? [a, b] : [b, a];
  };
  const headerReps = repsOf(header);
  const footerReps = repsOf(footer);
  const bandLines = (band: RepeatedBand | null, reps: [number, number | null] | null) =>
    band && reps ? reps.flatMap((r) => (r === null ? [] : band.perPage[r]!)) : [];
  const headerLines = bandLines(header, headerReps);
  const footerLines = bandLines(footer, footerReps);
  for (const [k, group] of groups) {
    const W = group[0]!.page.width;
    const H = group[0]!.page.height;
    let x0 = Infinity;
    let x1 = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    for (const a of group) {
      for (const l of a.lines) {
        x0 = Math.min(x0, l.bbox[0]);
        x1 = Math.max(x1, l.bbox[2]);
        top = Math.min(top, boxTop(l, l.size * lineRatio));
        bottom = Math.max(bottom, boxBottom(l));
      }
      // The footnote area is part of Word's text area too.
      if (a.noteBottom) bottom = Math.max(bottom, a.noteBottom);
      // Drawings may become inline, so they bound the body vertically.
      for (const d of a.drawings) {
        top = Math.min(top, d.bbox[1]);
        bottom = Math.max(bottom, d.bbox[3]);
      }
      for (const t of a.tables) {
        x0 = Math.min(x0, t.bbox[0]);
        x1 = Math.max(x1, t.bbox[2]);
        top = Math.min(top, t.bbox[1]);
        bottom = Math.max(bottom, t.bbox[3]);
      }
    }
    // Without footnotes the text area reaches down to the footer's rule, as the PDF page's does
    // (a page that stops well short of it ended early). With them it ends at the notes, which
    // Word sets at its foot, clear of the footer.
    if (!group.some((a) => a.notes.length > 0)) {
      for (const a of group) {
        const r = a.bandRules.footer;
        if (r) bottom = Math.max(bottom, r.pos + r.thickness / 2);
      }
    }
    if (!Number.isFinite(x0)) {
      x0 = 36;
      x1 = W - 36;
      top = 36;
      bottom = H - 36;
    }
    const hRule = headerReps ? analyses[headerReps[0]]!.bandRules.header : null;
    const fRule = footerReps ? analyses[footerReps[0]]!.bandRules.footer : null;
    const hBottom = headerLines.length ? Math.max(...headerLines.map(boxBottom), hRule ? hRule.pos + hRule.thickness / 2 : 0) : 0;
    const fTop = footerLines.length ? Math.min(...footerLines.map((l) => boxTop(l, l.size * lineRatio)), fRule ? fRule.pos - fRule.thickness / 2 : H) : H;
    const m: Section["margins"] = {
      left: Math.max(0, Math.floor(x0 * 2) / 2),
      right: Math.max(0, W - x1 - 2),
      top: Math.max(0, Math.min(top, H / 3) - 0.5, hBottom + 1),
      bottom: Math.max(12, footerLines.length ? H - fTop + 1 : Math.min(36, (H - bottom) / 2)),
      header: headerLines.length ? Math.max(0, Math.min(...headerLines.map((l) => boxTop(l, l.size * lineRatio)))) : 18,
      footer: footerLines.length ? Math.max(0, H - Math.max(...footerLines.map(boxBottom))) : 18,
    };
    // The text area ends where the PDF's does (a little slack), so Word breaks pages in the same places.
    m.bottom = Math.max(0, H - bottom - 3);
    if (footerLines.length) m.footerTop = Math.min(m.bottom, H - fTop + 1);
    margins.set(k, m);
  }

  // Header/footer parts.
  const headersFooters: HeaderFooter[] = [];
  const bandPart = (band: RepeatedBand | null, page: number | null | undefined, kind: "header" | "footer", id: string): string | null => {
    if (!band || page === null || page === undefined) return null;
    const rep = analyses[page]!;
    const m = margins.get(sizeKey(rep.page))!;
    const c = { x0: m.left, x1: rep.page.width - m.right };
    const lines = band.perPage[page]!;
    const start = kind === "header" ? m.header : Math.min(...lines.map((l) => boxTop(l, l.size * lineRatio)));
    const items: FlowItem[] = lines.map((line) => ({ kind: "line", line, bbox: line.bbox }));
    const { blocks } = layoutFlow(items, c, start, { ...flowCtx, run: { ...flowCtx.run, fields: band.fields } });
    if (blocks[0]?.type === "p") blocks[0].spaceBefore = 0;
    // Its rule: under the header's last block, over the footer's first (a paragraph's border, or
    // the edge row's cell borders when the band is a table of left and right parts).
    const rule = rep.bandRules[kind];
    const edge = kind === "header" ? blocks[blocks.length - 1] : blocks[0];
    if (rule && edge) {
      const side = kind === "header" ? "bottom" : "top";
      const gap = kind === "header" ? rule.pos - Math.max(...lines.map((l) => l.bbox[3])) : Math.min(...lines.map((l) => l.bbox[1])) - rule.pos;
      const border: Border = { style: rule.dashed ? "dashed" : "single", width: rule.thickness, color: rule.color, space: Math.max(0, gap - rule.thickness / 2) };
      if (edge.type === "p") edge.borders = { ...(edge.borders ?? {}), [side]: border };
      else {
        const row = kind === "header" ? edge.rows[edge.rows.length - 1] : edge.rows[0];
        for (const cell of row?.cells ?? []) cell.borders = { ...cell.borders, [side]: { ...border, space: 0 } };
      }
    }
    headersFooters.push({ id, kind, blocks });
    return id;
  };
  const headerId = bandPart(header, headerReps?.[0], "header", "header");
  const footerId = bandPart(footer, footerReps?.[0], "footer", "footer");
  const evenHeaderId = bandPart(header, headerReps?.[1], "header", "header_even");
  const evenFooterId = bandPart(footer, footerReps?.[1], "footer", "footer_even");
  const evenOdd = evenHeaderId !== null || evenFooterId !== null;
  const emptyPart = (kind: "header" | "footer") => {
    const id = `${kind}_empty`;
    if (!headersFooters.some((h) => h.id === id)) {
      const p = emptyParagraph();
      p.line = { rule: "exact", value: 0.05 };
      headersFooters.push({ id, kind, blocks: [p] });
    }
    return id;
  };

  // Pass 2: lay out the pages and let them flow. Pages of the same size and header/footer share a
  // section; a hard page break is kept only where the PDF page ended early. Paragraphs and tables
  // cut by a natural page break are joined again.
  interface PageOut {
    blocks: Block[];
    /** Word y where the page's content ends, and where its text area ends. */
    end: number;
    limit: number;
    pi: number;
    size: string;
    hdr: string | null;
    ftr: string | null;
    margins: Section["margins"];
    W: number;
    H: number;
    /** Starts with a hard page break (the previous page ended early). */
    breakBefore: boolean;
  }
  const outPages: PageOut[] = [];
  const bodyLine = bodySize * lineRatio;
  const zBase = 1;
  // A page continues onto the next only when its text ran to the foot of the text area;
  // anything shorter ended on purpose (slides, chapter ends) and keeps its page break.
  const ended = (p: PageOut) => p.limit - p.end > 1.8 * bodyLine;
  analyses.forEach((a, pi) => {
    const W = a.page.width;
    const H = a.page.height;
    const m = margins.get(sizeKey(a.page))!;
    const c = { x0: m.left, x1: W - m.right };
    // Pictures and drawings with no text over or beside them flow with the text (inline);
    // the rest are anchored near the paragraph they sit beside.
    const inline: PlacedDrawing[] = [];
    const anchored: PlacedDrawing[] = [];
    for (const d of a.drawings) {
      const dr = d.drawing;
      const w = dr.kind === "picture" ? dr.width : dr.kind === "group" ? dr.width : 0;
      const h = dr.kind === "picture" ? dr.height : dr.kind === "group" ? dr.height : 0;
      const frame: Rect = [d.origin[0], d.origin[1], d.origin[0] + w, d.origin[1] + h];
      const rotated = dr.kind === "picture" && dr.rotation !== 0;
      const sideText = a.lines.some((l) => l.bbox[1] < frame[3] - 1 && l.bbox[3] > frame[1] + 1);
      const sideTable = a.tables.some((t) => t.bbox[1] < frame[3] - 1 && t.bbox[3] > frame[1] + 1);
      const others = [...a.drawings, ...a.backgrounds].some((o) => o !== d && o.bbox[1] < frame[3] - 1 && o.bbox[3] > frame[1] + 1);
      const fits = frame[0] >= m.left - 1 && frame[2] <= W - m.right + 3 && frame[1] >= m.top - 1;
      if ((dr.kind === "picture" || dr.kind === "group") && !rotated && !sideText && !sideTable && !others && fits && w > 0 && h > 0) inline.push({ ...d, bbox: frame });
      else anchored.push(d);
    }
    // Floats: pictures and boxed asides with text beside them on one side, which Word wraps around
    // them (see floats.ts). They are found while the flow is laid out, column by column; a boxed
    // aside found to be one becomes a text box and leaves the flow.
    interface Cand extends FloatCandidate {
      drawing: PlacedDrawing;
      table: TableRegion | null;
    }
    const cands: Cand[] = [];
    const rectsBut = (skip: unknown) => [...a.drawings.filter((o) => o !== skip).map((o) => o.bbox), ...a.tables.filter((t) => t !== skip).map((t) => t.bbox)];
    for (const d of anchored) {
      const dr = d.drawing;
      if (!((dr.kind === "picture" && dr.rotation === 0) || dr.kind === "group")) continue;
      cands.push({ frame: [d.origin[0], d.origin[1], d.origin[0] + dr.width, d.origin[1] + dr.height], others: rectsBut(d), drawing: d, table: null });
    }
    for (const t of a.tables) {
      const cell = t.cells[0];
      if (t.cells.length !== 1 || !cell || cell.lines.length === 0 || !(cell.fill || cell.top || cell.bottom || cell.left || cell.right)) continue;
      const inner = layoutFlow(
        cell.lines.map((line) => ({ kind: "line" as const, line, bbox: line.bbox })),
        { x0: t.bbox[0], x1: t.bbox[2] },
        t.bbox[1],
        flowCtx,
      );
      const paras = inner.blocks.filter((b): b is Paragraph => b.type === "p");
      if (paras.length !== inner.blocks.length) continue;
      const edges = [cell.top, cell.right, cell.bottom, cell.left];
      const e0 = edges[0];
      const border = e0 && edges.every((e) => e && e.width === e0.width && e.color === e0.color && e.dashed === e0.dashed) ? (borderOf(e0) ?? null) : null;
      const box: TextBoxDrawing = {
        kind: "textbox",
        x: t.bbox[0],
        y: t.bbox[1],
        width: t.bbox[2] - t.bbox[0],
        height: t.bbox[3] - t.bbox[1],
        rotation: 0,
        blocks: paras,
        vertical: "horz",
        fill: cell.fill,
        border,
        placement: { kind: "inline" },
        wrap: true,
      };
      cands.push({ frame: t.bbox, others: rectsBut(t), drawing: { drawing: box, origin: [t.bbox[0], t.bbox[1]], bbox: t.bbox, z: 0 }, table: t });
    }
    let tops = new Map<Paragraph, number>();
    let paraColumn = new Map<Paragraph, { x0: number; x1: number }>();
    let found = new Map<FloatCandidate, Float>();
    const dropped = new Set<Cand>();
    const flowPage = () => {
      const live = cands.filter((k) => !dropped.has(k));
      const asides = new Set(live.map((k) => k.table));
      const items: FlowItem[] = [
        ...a.lines.map((line) => ({ kind: "line" as const, line, bbox: line.bbox })),
        ...a.tables.filter((t) => !asides.has(t)).map((table) => ({ kind: "table" as const, table, bbox: table.bbox })),
        ...inline.map((d) => ({ kind: "figure" as const, drawing: d.drawing, bbox: d.bbox })),
      ];
      tops = new Map();
      paraColumn = new Map();
      found = new Map();
      const floatClash = new Set<FloatCandidate>();
      const ctx = live.length ? { floatCandidates: live, floatsFound: found, floatClash, flowBoxes: [], paraColumn } : {};
      return { ...layoutFlow(items, c, m.top, { ...flowCtx, pageLevel: true, tops, pageArea: [m.top, H - m.bottom], ...ctx }), floatClash };
    };
    // Lay the page out again without the candidates that clashed, and with the boxed asides that
    // weren't floats back in the flow (and without the lists the last try made).
    const listCount = flowCtx.lists.length;
    let flowed = flowPage();
    for (;;) {
      const out = cands.filter((k) => !dropped.has(k) && (flowed.floatClash.has(k) || (k.table !== null && !found.has(k))));
      if (out.length === 0) break;
      for (const k of out) dropped.add(k);
      flowCtx.lists.length = listCount;
      flowed = flowPage();
    }
    const { blocks, cursor } = flowed;
    // Word counts a paragraph's space before as part of its first line when it wraps text around
    // a float (LibreOffice doesn't): a paragraph starting under a float whose space before reaches
    // up beside it would have its first line pushed aside. That space goes after the paragraph
    // above instead.
    if (found.size > 0) {
      const flows = [blocks, ...blocks.flatMap((b) => (b.type === "table" && b.asColumns ? b.rows[0]!.cells.map((cell) => cell.blocks) : []))];
      for (const list of flows) {
        for (let i = 1; i < list.length; i++) {
          const p = list[i]!;
          const prev = list[i - 1]!;
          const t = p.type === "p" ? tops.get(p) : undefined;
          if (p.type !== "p" || prev.type !== "p" || t === undefined || p.spaceBefore <= 0) continue;
          const col = paraColumn.get(p);
          const under = [...found.values()].some((f) => {
            if (col && (f.frame[0] < col.x0 - 2 || f.frame[2] > col.x1 + 2)) return false;
            const bottom = f.frame[3] + f.dist.bottom;
            return t >= bottom - 0.5 && t - p.spaceBefore < bottom && t > f.frame[1];
          });
          if (!under) continue;
          prev.spaceAfter += p.spaceBefore;
          p.spaceBefore = 0;
        }
      }
    }
    // Footnotes take the foot of the page: text that runs down to them ran to the foot.
    const noteTop = Math.min(H - m.bottom, ...a.notes.flatMap((n) => n.lines.map((l) => l.bbox[1])));
    const out: PageOut = {
      blocks,
      end: cursor,
      limit: noteTop,
      pi,
      size: sizeKey(a.page),
      hdr: header ? (header.perPage[pi]!.length ? headerId : emptyPart("header")) : null,
      ftr: footer ? (footer.perPage[pi]!.length ? footerId : emptyPart("footer")) : null,
      margins: m,
      W,
      H,
      breakBefore: false,
    };

    // Continue the previous page when it ran to its foot: rejoin a split paragraph or table.
    // Join with the last page that still has content (a page wholly merged into its predecessor
    // passes the join on).
    // How the previous page ended decides; the blocks join the last page that still has some.
    const prev = outPages[outPages.length - 1];
    const target = [...outPages].reverse().find((o) => o.blocks.length > 0);
    const emptyBefore = blocks.length === 0;
    let joined = false;
    if (prev && target && prev.size === out.size) {
      // A table continuing with the same columns joins even across a short gap at the page foot
      // (rows that don't fit move to the next page whole).
      const tableGap = prev.limit - prev.end < 8 * bodyLine;
      const before = blocks.length;
      if (!ended(prev) || tableGap) joinAcrossPages(target.blocks, blocks, c, paraMeta, !ended(prev));
      joined = blocks.length !== before;
      out.breakBefore = ended(prev) && !joined;
    }

    // Paragraphs drawings can hang from: the main flow and newspaper columns (not table cells).
    const anchorable: Paragraph[] = [];
    for (const b of blocks) {
      if (b.type === "p") anchorable.push(b);
      else if (b.asColumns) for (const cell of b.rows[0]!.cells) for (const x of cell.blocks) if (x.type === "p") anchorable.push(x);
    }
    const candidates = anchorable.filter((p) => tops.has(p)).sort((p, q) => tops.get(p)! - tops.get(q)!);
    let fallback: Paragraph | null = candidates[0] ?? null;
    // The paragraph a drawing hangs from: the nearest one starting above it. Drawings above all
    // text are placed on the page instead, held by the page's first paragraph.
    const holder = (y: number): [Paragraph, number | null] => {
      let best: Paragraph | null = null;
      for (const p of candidates) if (tops.get(p)! <= y + 0.5) best = p;
      // Measured from the paragraph's outer top, space before included (how readers lay it out).
      if (best) return [best, tops.get(best)! - best.spaceBefore];
      if (!fallback) {
        fallback = emptyParagraph();
        fallback.line = { rule: "exact", value: 0.05 };
        blocks.unshift(fallback);
        tops.set(fallback, m.top);
      }
      return [fallback, null];
    };
    const place = (d: PlacedDrawing, behind: boolean): boolean => {
      const [p, top] = holder(d.origin[1]);
      const drawing: Drawing = d.drawing;
      drawing.placement =
        top === null
          ? { kind: "anchor", x: d.origin[0], y: d.origin[1], yFrom: "page", behindText: behind, z: zBase + d.z, wrap: "none" }
          : { kind: "anchor", x: d.origin[0], y: d.origin[1] - top, yFrom: "paragraph", behindText: behind, z: zBase + d.z, wrap: "none" };
      p.inlines.unshift({ type: "drawing", drawing });
      return top === null;
    };
    // Text in the flow and in tables: drawings over it go behind.
    const flowRects = [...a.lines.map((l) => l.bbox), ...a.tables.flatMap((t) => t.cells.flatMap((cl) => cl.lines.map((l) => l.bbox)))];
    for (const b of a.backgrounds) place(b, true);
    // A figure above all the page's text is placed on the page and the first paragraph's space
    // before keeps it clear. On a page that continues the last one, the reader may drop that space
    // or push the paragraph down with overflow, and the figure would cover text. There the space
    // becomes an empty line that holds the figure, so they move together. The same goes for any
    // drawing inside that space, such as the top rule of a boxed algorithm.
    let topFigure = false;
    const floatDrawings = new Set<PlacedDrawing>();
    for (const k of cands) {
      const f = found.get(k);
      if (!f || dropped.has(k)) continue;
      const d = k.drawing;
      floatDrawings.add(d);
      // Over no text, and wrapped: the text beside it keeps clear of it on the side it sits.
      if (k.table) d.z = Math.max(0, ...a.drawings.map((o) => o.z)) + 1;
      // Held by the nearest paragraph above it in its own column (a float in a newspaper column).
      const own = candidates.filter((p) => {
        const pc = paraColumn.get(p);
        return !pc || (pc.x0 - 2 <= f.frame[0] && f.frame[2] <= pc.x1 + 2);
      });
      let at: Paragraph | null = null;
      for (const p of own) if (tops.get(p)! <= d.origin[1] + 0.5) at = p;
      const drawing = d.drawing;
      const wrap = { wrap: "square" as const, wrapSide: f.side === "left" ? ("right" as const) : ("left" as const), wrapDist: f.dist };
      if (at) {
        drawing.placement = { kind: "anchor", x: d.origin[0], y: d.origin[1] - (tops.get(at)! - at.spaceBefore), yFrom: "paragraph", behindText: false, z: zBase + d.z, ...wrap };
        at.inlines.unshift({ type: "drawing", drawing });
      } else {
        if (place(d, false) && (d.bbox[3] - d.bbox[1] > 3 * bodyLine || d.bbox[1] > m.top + 1)) topFigure = true;
        const pl = drawing.placement;
        if (pl.kind === "anchor") drawing.placement = { ...pl, ...wrap };
      }
    }
    for (const d of anchored) {
      if (floatDrawings.has(d)) continue;
      const overText = flowRects.some((r) => overlapArea(r, d.bbox) > area(r) * 0.3 && area(intersect(r, d.bbox)) > 0);
      if (place(d, overText && area(d.bbox) > 0) && (d.bbox[3] - d.bbox[1] > 3 * bodyLine || d.bbox[1] > m.top + 1)) topFigure = true;
    }
    const first = blocks[0];
    if (topFigure && prev && prev.size === out.size && !joined && !out.breakBefore && first?.type === "p" && first.spaceBefore > 0) {
      const spacer = emptyParagraph();
      spacer.line = { rule: "exact", value: first.spaceBefore };
      first.spaceBefore = 0;
      for (const i of first.inlines) {
        if (i.type !== "drawing" || i.drawing.placement.kind !== "anchor") continue;
        const pl = i.drawing.placement;
        // Drawings above the text area (a rule under the running header) stay on the page.
        if (pl.yFrom === "page" && pl.y < m.top) continue;
        if (pl.yFrom === "page") i.drawing.placement = { ...pl, yFrom: "paragraph", y: pl.y - m.top };
        spacer.inlines.push(i);
      }
      first.inlines = first.inlines.filter((i) => !spacer.inlines.includes(i));
      blocks.unshift(spacer);
    }
    for (const f of a.rotated) {
      const tb = textBoxForRotated(f, { run: runCtx, raster: () => ({ png: new Uint8Array(), width: 0, height: 0 }), hashBytes, emptyParagraph });
      if (tb) place({ drawing: tb, origin: [tb.x, tb.y], bbox: f.bbox, z: 100000 }, false);
    }
    // Internal links land on the page's first paragraph.
    const bookmark = anchorName(indices[pi]!);
    if (bookmark) {
      let first = blocks.find((b): b is Paragraph => b.type === "p");
      if (!first) {
        first = emptyParagraph();
        first.line = { rule: "exact", value: 0.05 };
        blocks.unshift(first);
      }
      first.inlines.unshift({ type: "bookmark", name: bookmark });
    }
    if (blocks.length === 0 && (emptyBefore || out.breakBefore)) {
      const p = emptyParagraph();
      p.line = { rule: "exact", value: 0.05 };
      blocks.push(p);
    }
    outPages.push(out);
  });
  // Source page of each paragraph, for matching the PDF's outline.
  const pageOf = new Map<Paragraph, number>();
  const visitPage = (blocks: Block[], page: number) => {
    for (const b of blocks) {
      if (b.type === "p") pageOf.set(b, page);
      else for (const r of b.rows) for (const cell of r.cells) visitPage(cell.blocks, page);
    }
  };
  for (const o of outPages) visitPage(o.blocks, indices[o.pi]!);

  const footnotes: Footnote[] = [];
  analyses.forEach((a) => {
    const m = margins.get(sizeKey(a.page))!;
    const c = { x0: m.left, x1: a.page.width - m.right };
    for (const n of a.notes) {
      const ref = n.refChars[0]!.footnote!;
      const markSet = new Set(n.markChars);
      const lines = n.lines.map((l, i) => (i === 0 ? { ...l, chars: l.chars.filter((ch) => !markSet.has(ch)) } : l));
      const items: FlowItem[] = lines.map((line) => ({ kind: "line", line, bbox: line.bbox }));
      const top = Math.min(...lines.map((l) => l.bbox[1]));
      // A note in the right column of two is laid out in its column (Word sets notes full width).
      const x0 = Math.min(...lines.map((l) => l.bbox[0]));
      const own = x0 > c.x0 + 0.25 * (c.x1 - c.x0) ? { x0: x0 - 1, x1: Math.max(...lines.map((l) => l.bbox[2])) + 2 } : c;
      const { blocks } = layoutFlow(items, own, top, flowCtx);
      const paras = blocks.filter((b): b is Paragraph => b.type === "p");
      if (paras.length === 0) continue;
      paras[0]!.spaceBefore = 0;
      // Writers make the mark superscript: it keeps the size of the note's text.
      const mark = styleOf(n.markChars[0]!, n.lines[0]!.baseline, bodyFont);
      const style = { ...mark, size: Math.max(mark.size, wordSize(n.lines[0]!.size)) };
      paras[0]!.inlines.unshift({ type: "footnoteMark", mark: ref.mark, style }, { type: "text", text: " ", style: { ...style, position: 0 } });
      footnotes.push({ id: ref.id, blocks: paras });
    }
  });

  // Sections: one per run of pages sharing size and header/footer. A first page that only lacks
  // the header/footer joins the next page's section with its own first-page header (titlePg).
  interface Segment {
    blocks: Block[];
    section: Section;
  }
  const segments: Segment[] = [];
  const sectionFor = (o: PageOut, breakType: Section["breakType"], columns: Section["columns"]): Section => ({
    pageWidth: o.W,
    pageHeight: o.H,
    margins: o.margins,
    columns,
    breakType,
    headerId: o.hdr,
    footerId: o.ftr,
    // With even-page parts anywhere, every section names its own (Word would inherit them).
    ...(evenOdd ? { evenHeaderId: o.hdr === headerId ? (evenHeaderId ?? headerId) : o.hdr, evenFooterId: o.ftr === footerId ? (evenFooterId ?? footerId) : o.ftr } : {}),
  });
  let firstRefs: { hdr: string | null; ftr: string | null } | null = null;
  if (outPages.length > 1) {
    const [p0, p1] = [outPages[0]!, outPages[1]!];
    if (p0.size === p1.size && (p0.hdr !== p1.hdr || p0.ftr !== p1.ftr)) {
      firstRefs = { hdr: p0.hdr, ftr: p0.ftr };
      p0.hdr = p1.hdr;
      p0.ftr = p1.ftr;
    }
  }
  // Word and LibreOffice may drop space before at the top of a page, but not an empty line's
  // height: the page's top gap goes into a spacer paragraph that carries the break. Drawings
  // anchored to the first paragraph move to the spacer, whose top is where theirs was measured from.
  const pageBreakBefore = (blocks: Block[]) => {
    const first = blocks[0];
    if (first && first.type === "p" && first.spaceBefore < 0.5) {
      first.pageBreakBefore = true;
      return;
    }
    const p = emptyParagraph();
    p.line = { rule: "exact", value: 0.05 };
    p.pageBreakBefore = true;
    if (first && first.type === "p") {
      p.line.value = first.spaceBefore;
      first.spaceBefore = 0;
      const anchored = (i: Inline) => i.type === "drawing" && i.drawing.placement.kind === "anchor" && i.drawing.placement.yFrom === "paragraph";
      p.inlines = first.inlines.filter(anchored);
      first.inlines = first.inlines.filter((i) => !anchored(i));
    }
    blocks.unshift(p);
  };
  let current: Segment | null = null;
  // The last paragraph of each page, where a heading that ends a page in the PDF stays.
  const pageEnds = new Set<Paragraph>();
  outPages.forEach((o, k) => {
    const last = o.blocks[o.blocks.length - 1];
    if (last?.type === "p" && k < outPages.length - 1) pageEnds.add(last);
    const prev = outPages[k - 1];
    const newGroup = !prev || prev.size !== o.size || prev.hdr !== o.hdr || prev.ftr !== o.ftr;
    if (newGroup) {
      current = { blocks: [], section: sectionFor(o, "nextPage", null) };
      if (k === 0 && firstRefs) {
        current.section.firstHeaderId = firstRefs.hdr ?? (o.hdr ? emptyPart("header") : null);
        current.section.firstFooterId = firstRefs.ftr ?? (o.ftr ? emptyPart("footer") : null);
      }
      segments.push(current);
    } else if (o.breakBefore) pageBreakBefore(o.blocks);
    for (const b of o.blocks) {
      if (b.type === "table" && b.asColumns) {
        // Newspaper columns: their own continuous section, with a column break after each column.
        const cols: Block[] = [];
        b.rows[0]!.cells.forEach((cell, i, all) => {
          const blocks = [...cell.blocks];
          if (i < all.length - 1) {
            // The break gets its own hairline paragraph: a break at the end of a text paragraph
            // would leave that paragraph's mark as an empty line atop the next column.
            const p = emptyParagraph();
            p.line = { rule: "exact", value: 0.05 };
            p.inlines.push({ type: "break", kind: "column" });
            blocks.push(p);
          }
          cols.push(...blocks);
        });
        segments.push({ blocks: cols, section: sectionFor(o, current!.blocks.length || segments.length > 1 ? "continuous" : current!.section.breakType, b.asColumns) });
        current = { blocks: [], section: sectionFor(o, "continuous", null) };
        segments.push(current);
        continue;
      }
      current!.blocks.push(b);
    }
  });
  // A section can't be empty: drop empty segments (their properties carry over unchanged).
  const filled = segments.filter((sg) => sg.blocks.length > 0);
  // A segment that starts a page group must begin on a new page.
  for (let k = 0; k < filled.length; k++) {
    const sg = filled[k]!;
    const prev = filled[k - 1];
    if (prev && (prev.section.pageWidth !== sg.section.pageWidth || prev.section.pageHeight !== sg.section.pageHeight || prev.section.headerId !== sg.section.headerId || prev.section.footerId !== sg.section.footerId)) {
      sg.section.breakType = "nextPage";
    }
  }
  if (pageOffset !== null && firstNumber !== 1 && filled[0]) filled[0].section.pageNumberStart = firstNumber;
  const body: Block[] = [];
  let finalSection: Section | null = null;
  filled.forEach((sg, k) => {
    if (k === filled.length - 1) finalSection = sg.section;
    else {
      const last = sg.blocks[sg.blocks.length - 1];
      if (last && last.type === "p" && !last.section) last.section = sg.section;
      else {
        const p = emptyParagraph();
        p.line = { rule: "exact", value: 0.05 };
        p.section = sg.section;
        sg.blocks.push(p);
      }
    }
    body.push(...sg.blocks);
  });

  // Headings may sit in a layout table's cell (a section number set apart from its title).
  const nested: Paragraph[] = [];
  const visitCells = (blocks: Block[]) => {
    for (const b of blocks) {
      if (b.type !== "table" || b.rows.some((r) => r.cells.some((cl) => cl.shading || Object.keys(cl.borders).length > 0))) continue;
      for (const r of b.rows) for (const cl of r.cells) {
        for (const x of cl.blocks) if (x.type === "p") nested.push(x);
        visitCells(cl.blocks);
      }
    }
  };
  visitCells(body);
  const inRange = new Set(indices);
  const styles = assignHeadings(body.filter((b): b is Paragraph => b.type === "p"), paraMeta, bodySize, {
    nested,
    outline: meta.outline.filter((e) => inRange.has(e.page)),
    pageOf,
  });
  // Kept with the next paragraph, a heading at the foot of a page would move to the next one.
  for (const p of pageEnds) p.keepNext = false;

  return {
    body,
    footnotes,
    finalSection: finalSection ?? {
      pageWidth: 612,
      pageHeight: 792,
      margins: { top: 72, right: 72, bottom: 72, left: 72, header: 36, footer: 36 },
      columns: null,
      breakType: "nextPage",
      headerId: null,
      footerId: null,
    },
    headersFooters,
    styles,
    defaults: { font: bodyFont, size: bodySize, color: bodyColor },
    lists: flowCtx.lists,
    properties: { title: meta.title, author: meta.author, subject: meta.subject, keywords: meta.keywords },
    fonts: src.fonts?.files() ?? [],
  };
}

const plainText = (inlines: Inline[]): string =>
  inlines.map((i) => (i.type === "text" ? i.text : i.type === "tab" ? " " : i.type === "link" ? plainText(i.children) : i.type === "field" ? i.placeholder : "")).join("");
/** Text compared with outline titles: letters and digits only, without a leading section number. */
const titleKey = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^\s*(?:\d{1,3}(?:\.\d{1,3})*\.?|[a-z](?:\.\d{1,3})+\.?|[a-z]\.|[ivx]{1,5}\.)\s+(?=\S)/u, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");

export interface HeadingOptions {
  /** Paragraphs in layout tables' cells: headings only by size or by the outline. */
  nested?: Paragraph[];
  /** The PDF's bookmarks; when most of them are found, they decide the headings and their levels. */
  outline?: OutlineEntry[];
  /** Source page index of each paragraph (for the outline). */
  pageOf?: Map<Paragraph, number>;
}

/**
 * Headings: short paragraphs larger than the body text (a level per size, largest first), bold
 * and a little larger, or bold at body size (the level below). With a usable outline, its entries
 * give the headings and levels; other paragraphs become headings only when they look like an
 * outline level, or are larger than all of them (a title). Sets the style ids and returns the
 * heading styles used.
 */
export function assignHeadings(paragraphs: Paragraph[], paraMeta: Map<Paragraph, ParagraphMeta>, bodySize: number, options: HeadingOptions = {}): ParagraphStyleDef[] {
  const nested = new Set(options.nested ?? []);
  const all = [...paragraphs, ...nested];
  const textOf = new Map(all.map((p) => [p, plainText(p.inlines).trim()]));
  const sizeKey = (m: ParagraphMeta) => Math.round(m.size * 2) / 2;
  const candidates: { p: Paragraph; m: ParagraphMeta; bySize: boolean }[] = [];
  // A bold line set at the line pitch right under body text, on the same page, is a line of a
  // list or a listing ("end while" in an algorithm): headings have space above. Under a bold or
  // large line it continues a heading of several lines. (Only where spacing is known: the
  // document layout passes the pages.)
  const order = new Map(paragraphs.map((p, i) => [p, i]));
  const tight = (p: Paragraph) => {
    const i = order.get(p);
    const pages = options.pageOf;
    if (!pages || !i) return false;
    const prev = paragraphs[i - 1]!;
    const pm = paraMeta.get(prev);
    const m = paraMeta.get(p);
    if (!pm || !m || pm.bold || pm.size > bodySize * 1.1) return false;
    // Lines centred one under the other are a title block.
    const [a, b] = [pm.lastLine.bbox, m.firstLine.bbox];
    if (Math.abs(a[0] + a[2] - b[0] - b[2]) < 0.5 * m.size && Math.abs(a[0] - b[0]) > m.size) return false;
    return p.spaceBefore < 0.2 * bodySize && pages.get(prev) === pages.get(p);
  };
  for (const p of all) {
    const m = paraMeta.get(p);
    if (!m || m.list || m.lines > 3 || m.chars === 0 || m.chars > 160) continue;
    // A number alone, or a sentence set large (a notice, a line of foreign script), is no heading.
    const text = textOf.get(p)!;
    if (!/\p{L}/u.test(text)) continue;
    if (/[.!?;]["”’)]?$/u.test(text) && text.split(/\s+/).length > 6) continue;
    if (m.size >= bodySize * 1.18 || (m.bold && m.size >= bodySize * 1.1 && !nested.has(p))) candidates.push({ p, m, bySize: true });
    else if (!nested.has(p) && m.bold && m.lines === 1 && m.chars <= 90 && Math.abs(m.size - bodySize) < 0.6 && !tight(p)) candidates.push({ p, m, bySize: false });
  }
  const levelOf = new Map<Paragraph, number>();

  // A tagged PDF names its headings. When it has any, they decide: levels from H1-H6, Title at the
  // top, and a bare H ranked by size among the others.
  const tagLevel = (p: Paragraph): number | null => {
    const b = paraMeta.get(p)?.tag?.block;
    if (b === "Title") return 0;
    const k = b ? /^H([1-6]?)$/.exec(b) : null;
    return k ? (k[1] ? Number(k[1]) - 1 : -1) : null;
  };
  const tagged = all.filter((p) => tagLevel(p) !== null);
  if (tagged.length > 0) {
    const bare = [...new Set(tagged.filter((p) => tagLevel(p) === -1).map((p) => sizeKey(paraMeta.get(p)!)))].sort((a, b) => b - a);
    for (const p of tagged) {
      const l = tagLevel(p)!;
      levelOf.set(p, l >= 0 ? l : bare.indexOf(sizeKey(paraMeta.get(p)!)));
    }
  } else {
    // The outline: each entry's paragraph is a short one with its title, on its page (or one either side).
    const outline = options.outline ?? [];
    const pageOf = options.pageOf;
    const matched = new Map<Paragraph, number>();
    if (outline.length > 0 && pageOf) {
      const byKey = new Map<string, Paragraph[]>();
      for (const p of all) {
        const m = paraMeta.get(p);
        if (!m || m.lines > 3 || m.chars > 200) continue;
        const k = titleKey(textOf.get(p)!);
        if (!k) continue;
        let list = byKey.get(k);
        if (!list) byKey.set(k, (list = []));
        list.push(p);
      }
      for (const e of outline) {
        const list = byKey.get(titleKey(e.title))?.filter((p) => !matched.has(p));
        if (!list?.length) continue;
        const score = (p: Paragraph) => {
          const m = paraMeta.get(p)!;
          return Math.abs(pageOf.get(p)! - e.page) * 10 - (m.bold ? 2 : 0) - m.size / bodySize;
        };
        const best = list.filter((p) => pageOf.has(p) && Math.abs(pageOf.get(p)! - e.page) <= 1).sort((a, b) => score(a) - score(b))[0];
        if (best) matched.set(best, e.level);
      }
    }
    if (matched.size > 0 && matched.size >= outline.length * 0.5) {
      // What each outline level looks like: size and weight of its paragraphs.
      const looks = new Map<string, number>();
      let top = 0;
      for (const [p, level] of matched) {
        const m = paraMeta.get(p)!;
        top = Math.max(top, m.size);
        const k = `${sizeKey(m)}|${m.bold}`;
        looks.set(k, Math.min(looks.get(k) ?? Infinity, level));
      }
      const larger = [...new Set(candidates.filter((c) => c.bySize && !matched.has(c.p) && c.m.size > top + 0.5).map((c) => sizeKey(c.m)))].sort((a, b) => b - a).slice(0, 2);
      for (const [p, level] of matched) levelOf.set(p, larger.length + level);
      for (const c of candidates) {
        if (matched.has(c.p)) continue;
        const rank = larger.indexOf(sizeKey(c.m));
        const look = looks.get(`${sizeKey(c.m)}|${c.m.bold}`);
        if (rank >= 0) levelOf.set(c.p, rank);
        else if (look !== undefined) levelOf.set(c.p, larger.length + look);
      }
    } else {
      const levels = [...new Set(candidates.filter((c) => c.bySize).map((c) => sizeKey(c.m)))].sort((a, b) => b - a);
      for (const c of candidates) levelOf.set(c.p, Math.min(c.bySize ? levels.indexOf(sizeKey(c.m)) : levels.length, 5));
    }
  }
  const used = new Set<number>();
  for (const [p, l] of levelOf) {
    const level = Math.min(l, 8);
    p.styleId = `Heading${level + 1}`;
    p.outlineLevel = null;
    // Not left alone at the foot of a page.
    if (!nested.has(p)) p.keepNext = true;
    used.add(level);
  }
  return [...used]
    .sort()
    .map((level) => ({ id: `Heading${level + 1}`, name: `heading ${level + 1}`, basedOn: "Normal", next: "Normal", outlineLevel: level, run: {} }));
}
