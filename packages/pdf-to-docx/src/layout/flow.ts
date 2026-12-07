import type { Block, Border, Cell, Drawing, Inline, Paragraph, Row, RunStyle, Table } from "../doc.ts";
import { assignLists } from "./lists.ts";
import type { Rect } from "../model.ts";
import { median, unionAll } from "./geom.ts";
import { dominantTag, type Line } from "./lines.ts";
import { alignedBlock, buildAlignedMath, buildParagraph, groupParagraphs, mergeRows, type Container, type FlowContext } from "./paragraphs.ts";
import { clearOfFloats, findFloat, type Float } from "./floats.ts";
import { xGaps, yGaps, type CellRegion, type EdgeStyle, type TableRegion } from "./tables.ts";

export type FlowItem =
  | { kind: "line"; line: Line; bbox: Rect }
  | { kind: "table"; table: TableRegion; bbox: Rect }
  /** A picture or drawing that sits in the text flow; `bbox` is its frame. */
  | { kind: "figure"; drawing: Drawing; bbox: Rect };

type Node =
  | { kind: "leaf"; items: FlowItem[] }
  | { kind: "stack"; children: Node[] }
  | { kind: "cols"; cols: Node[]; bounds: [number, number][] };

function split<T extends { bbox: Rect }>(items: T[], cuts: number[], axis: 0 | 1): T[][] {
  const parts: T[][] = cuts.map(() => []);
  parts.push([]);
  for (const it of items) {
    const mid = (it.bbox[axis] + it.bbox[axis + 2]) / 2;
    let k = 0;
    while (k < cuts.length && mid > cuts[k]!) k++;
    parts[k]!.push(it);
  }
  return parts.filter((p) => p.length > 0);
}

function typicalSize(items: FlowItem[]): number {
  const sizes = items.filter((i) => i.kind === "line").map((i) => (i as { line: Line }).line.size);
  return sizes.length ? median(sizes) : 10;
}

/** Recursive XY-cut: big horizontal gaps first, then column gutters, then the remaining rows. */
function xyCut(items: FlowItem[], depth = 0): Node {
  if (items.length <= 1 || depth > 40) return { kind: "leaf", items };
  const size = typicalSize(items);
  const hg = yGaps(items.map((i) => i.bbox));
  if (hg.length > 0) {
    const sizes = hg.map(([a, b]) => b - a);
    const typical = median(sizes);
    // A blank line or more always separates blocks; smaller gaps only when they stand out.
    const threshold = Math.max(0.6 * size, Math.min(Math.max(typical * 1.6, typical + 0.35 * size), 1.2 * size));
    const big = hg.filter(([a, b]) => b - a >= threshold);
    if (big.length > 0) {
      const parts = split(items, big.map(([a, b]) => (a + b) / 2), 1);
      if (parts.length > 1) return { kind: "stack", children: parts.map((p) => xyCut(p, depth + 1)) };
    }
  }
  const x0 = Math.min(...items.map((i) => i.bbox[0]));
  const x1 = Math.max(...items.map((i) => i.bbox[2]));
  const vg = xGaps(items.map((i) => i.bbox), x0, x1, Math.max(4, 0.45 * size));
  if (vg.length > 0) {
    const parts = split(items, vg.map(([a, b]) => (a + b) / 2), 0);
    if (parts.length > 1) {
      return {
        kind: "cols",
        cols: parts.map((p) => xyCut(p, depth + 1)),
        bounds: parts.map((p) => [Math.min(...p.map((i) => i.bbox[0])), Math.max(...p.map((i) => i.bbox[2]))] as [number, number]),
      };
    }
  }
  if (hg.length > 0) {
    const parts = split(items, hg.map(([a, b]) => (a + b) / 2), 1);
    if (parts.length > 1) return { kind: "stack", children: parts.map((p) => xyCut(p, depth + 1)) };
  }
  return { kind: "leaf", items };
}

type Unit =
  | { kind: "lines"; lines: Line[] }
  | { kind: "table"; table: TableRegion }
  | { kind: "figure"; drawing: Drawing; bbox: Rect }
  | { kind: "cols"; cols: Node[]; bounds: [number, number][]; bbox: Rect };

function nodeItems(n: Node): FlowItem[] {
  if (n.kind === "leaf") return n.items;
  if (n.kind === "stack") return n.children.flatMap(nodeItems);
  return n.cols.flatMap(nodeItems);
}

function flatten(n: Node, out: Unit[]): void {
  if (n.kind === "leaf") {
    const sorted = [...n.items].sort((a, b) => a.bbox[1] - b.bbox[1]);
    for (const it of sorted) {
      if (it.kind === "table") out.push({ kind: "table", table: it.table });
      else if (it.kind === "figure") out.push({ kind: "figure", drawing: it.drawing, bbox: it.bbox });
      else {
        const last = out[out.length - 1];
        if (last && last.kind === "lines") last.lines.push(it.line);
        else out.push({ kind: "lines", lines: [it.line] });
      }
    }
  } else if (n.kind === "stack") {
    for (const c of n.children) flatten(c, out);
  } else {
    out.push({ kind: "cols", cols: n.cols, bounds: n.bounds, bbox: unionAll(nodeItems(n).map((i) => i.bbox)) });
  }
}

const SLACK = 2;

function emptyRunStyle(font: string): RunStyle {
  return {
    font,
    size: 1,
    bold: false,
    italic: false,
    underline: "none",
    strike: false,
    color: "000000",
    shading: null,
    vertAlign: "baseline",
    charSpacing: 0,
    position: 0,
    smallCaps: false,
    scale: 100,
    rtl: false,
  };
}

export function borderOf(e: EdgeStyle | null): Border | undefined {
  return e ? { style: e.dashed ? "dashed" : "single", width: e.width, color: e.color, space: 0 } : undefined;
}

/** Lays out flow items inside a container; returns blocks and the Word y where they end. */
export function layoutFlow(items: FlowItem[], c: Container, cursor: number, ctx: FlowContext): { blocks: Block[]; cursor: number } {
  const units: Unit[] = [];
  flatten(xyCut(items), units);
  const blocks: Block[] = [];
  let y = cursor;
  for (let ui = 0; ui < units.length; ui++) {
    const u = units[ui]!;
    const ubox: Rect = u.kind === "lines" ? unionAll(u.lines.map((l) => l.bbox)) : u.kind === "table" ? u.table.bbox : u.bbox;
    // Anything but lines of text beside a float found already: Word can't wrap it.
    if (u.kind !== "lines" && ctx.floatsFound) for (const [cand, f] of ctx.floatsFound) if (besideOf(f, ubox)) ctx.floatClash?.add(cand);
    if (u.kind !== "lines") ctx.flowBoxes?.push({ box: ubox, c });
    if (u.kind === "lines") {
      let rows = mergeRows(u.lines);
      if (ctx.floatsFound) {
        for (const cand of ctx.floatCandidates ?? []) {
          if (ctx.floatsFound.has(cand)) continue;
          const f = findFloat(cand.frame, rows, c, cand.others);
          if (!f) continue;
          f.key = cand;
          ctx.floatsFound.set(cand, f);
          // Text laid out before it beside it wasn't set around it.
          if (ctx.flowBoxes?.some((b) => besideOf(f, b.box))) ctx.floatClash?.add(cand);
        }
        // Lines beside a float are laid out as if it weren't there (Word wraps them around it).
        rows = clearOfFloats(rows, [...ctx.floatsFound.values()], c);
      }
      ctx.flowBoxes?.push({ box: ubox, c });
      const built: Paragraph[] = [];
      const unitBlocks: Block[] = [];
      const paras = groupParagraphs(rows, c, ctx.lineRatio, ctx.rowBaselines);
      for (let pi = 0; pi < paras.length; pi++) {
        // Display rows aligned with each other are one equation.
        const block = alignedBlock(paras, pi, c);
        const b = block ? buildAlignedMath(paras.slice(pi, pi + block.count).flat(), block.x, c, y, ctx) : buildParagraph(paras[pi]!, c, y, ctx, paras[pi + 1]?.[0]);
        if (block) pi += block.count - 1;
        if (b.equationNumber) unitBlocks.push(numberedEquation(b.paragraph, b.equationNumber, c, ctx));
        else {
          built.push(b.paragraph);
          unitBlocks.push(b.paragraph);
        }
        ctx.tops?.set(b.paragraph, b.pdfTop);
        ctx.paraColumn?.set(b.paragraph, c);
        y = b.bottom;
      }
      assignLists(built, ctx.meta, ctx.lists, ctx.run.fallbackFont);
      blocks.push(...unitBlocks);
    } else if (u.kind === "figure") {
      const p = ctx.emptyParagraph();
      const [x0, y0, x1, y1] = u.bbox;
      const mid = (c.x0 + c.x1) / 2;
      if (Math.abs((x0 + x1) / 2 - mid) < 3 && x0 > c.x0 + 6) p.align = "center";
      else p.indentLeft = Math.max(0, x0 - c.x0);
      p.spaceBefore = Math.max(0, Math.round((y0 - y) * 20) / 20);
      p.line = { rule: "auto", value: 1 };
      // A tiny paragraph mark keeps the line no taller than the picture.
      p.markStyle = { ...emptyRunStyle(ctx.run.fallbackFont), size: 1 };
      u.drawing.placement = { kind: "inline" };
      p.inlines = [{ type: "drawing", drawing: u.drawing }];
      blocks.push(p);
      y = y + p.spaceBefore + (y1 - y0) + 0.5;
    } else if (u.kind === "table") {
      const r = ruledTable(u.table, c, y, ctx);
      blocks.push(r.table);
      y = r.cursor;
    } else {
      // Consecutive column bands with matching gutters form one borderless table.
      const band = [u];
      while (ui + 1 < units.length) {
        const nx = units[ui + 1]!;
        if (nx.kind !== "cols" || nx.cols.length !== u.cols.length || !compatible(u.bounds, nx.bounds)) break;
        band.push(nx);
        ui++;
      }
      // A single band of running text in 2-4 columns across the page is newspaper columns:
      // at page level it becomes a Word section with columns.
      // Stacked bands with the same columns (headings over text) make one block of columns.
      const n = band[0]!.cols.length;
      const single = {
        cols: Array.from({ length: n }, (_, i): Node => ({ kind: "stack", children: band.map((b) => b.cols[i]!) })),
        bounds: Array.from({ length: n }, (_, i) => [Math.min(...band.map((b) => b.bounds[i]![0])), Math.max(...band.map((b) => b.bounds[i]![1]))] as [number, number]),
        bbox: unionAll(band.map((b) => b.bbox)),
      };
      // Only columns that start and end on this page: ones cut by the page edge continue on the
      // next page, which section columns can't reproduce reliably.
      const area = ctx.pageArea;
      const inside = !!area && single.bbox[1] > area[0] + 6 && single.bbox[3] < area[1] - 24;
      if (ctx.pageLevel && inside && n >= 2 && n <= 4 && single.bbox[2] - single.bbox[0] > (c.x1 - c.x0) * 0.75 && proseColumns(single)) {
        const bounds = single.bounds;
        const containers: Container[] = bounds.map((b, i) => ({ x0: i === 0 ? c.x0 : b[0] - 1, x1: i === bounds.length - 1 ? c.x1 : b[1] + SLACK }));
        let bottom = y;
        const cells: Cell[] = single.cols.map((col, i) => {
          const r = layoutFlow(nodeItems(col), containers[i]!, y, ctx);
          bottom = Math.max(bottom, r.cursor);
          return { ...emptyCell(), blocks: r.blocks };
        });
        const asColumns = containers.map((cc, i) => ({ width: cc.x1 - cc.x0, space: i + 1 < containers.length ? containers[i + 1]!.x0 - cc.x1 : 0 }));
        blocks.push({
          type: "table",
          columns: asColumns.map((a) => a.width),
          indent: 0,
          rows: [{ height: 1, heightRule: "atLeast", cells, header: false, cantSplit: false }],
          spaceBefore: Math.max(0, single.bbox[1] - y - 1),
          asColumns,
        });
        y = bottom;
        continue;
      }
      const r = layoutTable(band, c, y, ctx);
      blocks.push(r.table);
      y = r.cursor;
    }
  }
  return { blocks, cursor: y };
}

/** Whether a block overlaps the text beside a float (not counting a block that holds the float). */
function besideOf(f: Float, b: Rect): boolean {
  const holds = b[0] <= f.frame[0] + 1 && b[2] >= f.frame[2] - 1 && b[1] <= f.frame[1] + 1 && b[3] >= f.frame[3] - 1;
  if (holds || b[1] >= f.bottom || b[3] <= f.top) return false;
  return f.side === "left" ? b[2] > f.frame[2] && b[0] < f.column.x1 : b[0] < f.frame[0] && b[2] > f.column.x0;
}

export interface PlacedParagraph {
  paragraph: Paragraph;
  /** The column the paragraph's indents are measured from. */
  c: Container;
  /** Top and bottom of the paragraph's line boxes on the page (its space before is 0). */
  top: number;
  bottom: number;
  /** Top of the first line's text, when maths taller than the line raised `top`. */
  textTop?: number;
}

/**
 * Paragraphs found as `layoutFlow` finds them (columns, rows, lists), but each with its own column
 * and position on the page instead of a place in a flow. For positioned layouts such as slides.
 * The page's tables, placed separately, still shape the columns: text beside a boxed aside is a
 * column of its own, not part of the full-width text below it.
 */
export function placedParagraphs(lines: Line[], c: Container, ctx: FlowContext, tables: TableRegion[] = []): PlacedParagraph[] {
  const out: PlacedParagraph[] = [];
  const visit = (items: FlowItem[], cc: Container, rowBaselines: number[]) => {
    const units: Unit[] = [];
    flatten(xyCut(items), units);
    for (const u of units) {
      if (u.kind === "cols") {
        const shared = [...rowBaselines, ...sharedBaselines(u.cols)];
        u.cols.forEach((col, i) => visit(nodeItems(col), { x0: u.bounds[i]![0] - 1, x1: u.bounds[i]![1] + SLACK }, shared));
        continue;
      }
      if (u.kind !== "lines") continue;
      const built: Paragraph[] = [];
      for (const para of groupParagraphs(mergeRows(u.lines), cc, ctx.lineRatio, rowBaselines)) {
        // A cursor well above the paragraph, so its top and bottom are its own; its space before
        // (from that cursor) is then dropped.
        const b = buildParagraph(para, cc, Math.min(...para.map((l) => l.bbox[1])) - 100, ctx);
        const p = b.paragraph;
        if (b.equationNumber) p.inlines.push({ type: "tab", style: emptyRunStyle(ctx.run.fallbackFont) }, ...b.equationNumber);
        p.spaceBefore = 0;
        built.push(p);
        out.push({ paragraph: p, c: cc, top: b.top, bottom: Math.max(b.top + 1, b.bottom), textTop: b.textTop });
      }
      assignLists(built, ctx.meta, ctx.lists, ctx.run.fallbackFont);
    }
  };
  visit(
    [...lines.map((line) => ({ kind: "line" as const, line, bbox: line.bbox })), ...tables.map((table) => ({ kind: "table" as const, table, bbox: table.bbox }))],
    c,
    ctx.rowBaselines ?? [],
  );
  return out;
}

/** Columns of running text: several lines per column, filling most of the column's width. */
function proseColumns(band: { cols: Node[]; bounds: [number, number][] }): boolean {
  return band.cols.every((col, i) => {
    const lines = nodeItems(col).filter((it) => it.kind === "line");
    if (lines.length < 4) return false;
    const w = band.bounds[i]![1] - band.bounds[i]![0];
    const widths = lines.map((it) => it.bbox[2] - it.bbox[0]);
    return widths.filter((x) => x > w * 0.7).length >= lines.length * 0.6;
  });
}

function compatible(a: [number, number][], b: [number, number][]): boolean {
  for (let i = 1; i < a.length; i++) {
    // Each gutter of one band must overlap the matching gutter of the other.
    const ga: [number, number] = [a[i - 1]![1], a[i]![0]];
    const gb: [number, number] = [b[i - 1]![1], b[i]![0]];
    if (Math.min(ga[1], gb[1]) <= Math.max(ga[0], gb[0])) return false;
  }
  return true;
}

/** Baselines that line up across columns: they mark form and table rows. */
function sharedBaselines(cols: Node[]): number[] {
  const perCol = cols.map((col) => nodeItems(col).flatMap((it) => (it.kind === "line" ? [it.line.baseline] : [])));
  const shared: number[] = [];
  perCol.forEach((bls, i) => {
    for (const bl of bls) if (perCol.some((o, j) => j !== i && o.some((v) => Math.abs(v - bl) < 1))) shared.push(bl);
  });
  return shared;
}

function emptyCell(): Cell {
  return { gridSpan: 1, vMerge: null, borders: {}, shading: null, vAlign: "top", margins: { top: 0, left: 0, bottom: 0, right: 0 }, blocks: [] };
}

function layoutTable(band: { cols: Node[]; bounds: [number, number][]; bbox: Rect }[], c: Container, cursor: number, ctx: FlowContext): { table: Table; cursor: number } {
  const first = band[0]!;
  const n = first.cols.length;
  // Column boundaries: container edges and gutter midpoints (shared by every row of the band).
  const xs: number[] = [Math.min(c.x0, ...band.map((b) => b.bounds[0]![0]))];
  for (let i = 1; i < n; i++) {
    const lo = Math.max(...band.map((b) => b.bounds[i - 1]![1]));
    const hi = Math.min(...band.map((b) => b.bounds[i]![0]));
    xs.push((lo + hi) / 2);
  }
  xs.push(Math.max(c.x1, ...band.map((b) => b.bounds[n - 1]![1] + SLACK)));
  const top = Math.min(...band.map((b) => b.bbox[1]));
  const rows: Row[] = [];
  let y = cursor;
  // Space before the table becomes a spacer paragraph; the first row starts at the content top minus a little.
  const firstTop = Math.max(cursor, top - 1);
  const spaceBefore = Math.max(0, firstTop - cursor);
  y = cursor + spaceBefore;
  for (const b of band) {
    let rowBottom = y;
    const cells: Cell[] = [];
    const cellCtx: FlowContext = { ...ctx, rowBaselines: [...(ctx.rowBaselines ?? []), ...sharedBaselines(b.cols)], floatCandidates: undefined };
    b.cols.forEach((col, i) => {
      const cc: Container = { x0: xs[i]!, x1: xs[i + 1]! };
      const r = layoutFlow(nodeItems(col), cc, y, cellCtx);
      const cell = emptyCell();
      cell.blocks = r.blocks;
      cells.push(cell);
      rowBottom = Math.max(rowBottom, r.cursor);
    });
    // A row running to the foot of the page gets no minimum height: Word moves a row whose minimum
    // doesn't fit to the next page whole rather than breaking it (04-columns lost a third of page 1).
    const atFoot = !!ctx.pageArea && b.bbox[3] > ctx.pageArea[1] - 24;
    rows.push({ height: atFoot ? 1 : Math.max(1, rowBottom - y), heightRule: "atLeast", cells, header: false, cantSplit: false });
    y = rowBottom;
  }
  const columns = xs.slice(1).map((x, i) => x - xs[i]!);
  return { table: { type: "table", columns, indent: xs[0]! - c.x0, rows, spaceBefore }, cursor: y };
}

export function ruledTable(t: TableRegion, c: Container, cursor: number, ctx: FlowContext): { table: Table; cursor: number } {
  const { xs, ys } = t;
  const nR = ys.length - 1;
  const spaceBefore = Math.max(0, ys[0]! - cursor);
  let y = cursor + spaceBefore;
  const rows: Row[] = [];
  const header = headerRows(t);
  // Word y of each grid row's top, to lay out merged cells from their first row.
  for (let r = 0; r < nR; r++) {
    const cells: Cell[] = [];
    const rowTop = y;
    let rowBottom = y + (ys[r + 1]! - ys[r]!);
    const inRow = t.cells.filter((cell) => cell.r0 <= r && cell.r1 > r).sort((a, b) => a.c0 - b.c0);
    for (const region of inRow) {
      const cell = emptyCell();
      cell.gridSpan = region.c1 - region.c0;
      cell.borders = { top: borderOf(region.top), bottom: borderOf(region.bottom), left: borderOf(region.left), right: borderOf(region.right) };
      cell.shading = region.fill;
      if (region.r1 - region.r0 > 1) cell.vMerge = region.r0 === r ? "restart" : "continue";
      if (region.r0 === r) {
        const content = cellContent(region, rowTop, ctx);
        cell.blocks = content.blocks;
        cell.margins = content.margins;
        if (region.r1 - region.r0 === 1) rowBottom = Math.max(rowBottom, content.cursor);
        // A header row stays with the first row under it.
        if (r < header) for (const b of cell.blocks) if (b.type === "p") b.keepNext = true;
      }
      cells.push(cell);
    }
    rows.push({ height: ys[r + 1]! - ys[r]!, heightRule: "atLeast", cells, header: r < header, cantSplit: true });
    y = rowBottom;
  }
  const columns = xs.slice(1).map((x, i) => x - xs[i]!);
  return { table: { type: "table", columns, indent: xs[0]! - c.x0, rows, spaceBefore }, cursor: y };
}

/** Rows at the top that head the table: bold, shaded or ruled off from the rows below. 0 when none do. */
function headerRows(t: TableRegion): number {
  const nR = t.ys.length - 1;
  const h = Math.max(0, ...t.cells.filter((c) => c.r0 === 0).map((c) => c.r1));
  if (h === 0 || h >= nR || t.cells.some((c) => c.r0 < h && c.r1 > h)) return 0;
  const head = t.cells.filter((c) => c.r1 <= h);
  const body = t.cells.filter((c) => c.r0 >= h);
  const ink = (cs: CellRegion[]) => cs.flatMap((c) => c.lines.flatMap((l) => l.chars.filter((ch) => ch.c.trim())));
  const headInk = ink(head);
  const bodyInk = ink(body);
  if (headInk.length === 0 || bodyInk.length === 0) return 0;
  // A tagged PDF marks header cells (TH).
  const th = (cs: CellRegion[]) => cs.every((c) => c.lines.every((l) => dominantTag(l.chars)?.block === "TH"));
  if (th(head) && !th(body)) return h;
  const bold = headInk.every((ch) => ch.font.bold) && !bodyInk.every((ch) => ch.font.bold);
  const firstBody = body.filter((c) => c.r0 === h);
  const shaded = head.every((c) => c.fill) && firstBody.some((c) => c.fill !== head[0]!.fill);
  // A rule under the header where the rows below have none between them, or a heavier one.
  const under = head.filter((c) => c.r1 === h).map((c) => c.bottom);
  const inner = body.filter((c) => c.r0 > h).map((c) => c.top);
  const ruled =
    under.every((e) => e !== null) &&
    inner.length > 0 &&
    (inner.some((e) => e === null) || Math.min(...under.map((e) => e!.width)) > Math.max(...inner.map((e) => e!.width)) + 0.2);
  return bold || shaded || ruled ? h : 0;
}

function cellContent(region: CellRegion, rowTop: number, ctx: FlowContext): { blocks: Block[]; cursor: number; margins: Cell["margins"] } {
  const [x0, y0, x1] = region.rect;
  const pad = Math.min(1.5, (x1 - x0) / 10);
  const margins = { top: 0, left: pad, bottom: 0, right: pad };
  const cc: Container = { x0: x0 + pad, x1: x1 - pad };
  if (region.lines.length === 0) return { blocks: [], cursor: rowTop, margins };
  // Lay out as if the cell top were at the PDF cell top, then shift to the Word row top.
  const r = layoutFlow(region.lines.map((line) => ({ kind: "line" as const, line, bbox: line.bbox })), cc, y0, { ...ctx, floatCandidates: undefined });
  if (region.align) {
    // The column lines up on the right (numbers) or centre: say so instead of indenting.
    const textRight = Math.max(...region.lines.map((l) => l.bbox[2]));
    for (const b of r.blocks) {
      if (b.type !== "p" || b.numbering) continue;
      b.align = region.align;
      b.firstLine = 0;
      if (region.align === "right") {
        b.indentLeft = 0;
        b.indentRight = Math.max(0, cc.x1 - textRight);
      } else {
        b.indentLeft = 0;
        b.indentRight = 0;
      }
    }
  }
  return { blocks: r.blocks, cursor: rowTop + (r.cursor - y0), margins };
}

/**
 * A numbered display equation: a borderless row of three cells, so the equation stays in display
 * style and centred while its number sits at the right margin.
 */
function numberedEquation(eq: Paragraph, number: Inline[], c: Container, ctx: FlowContext): Table {
  const width = c.x1 - c.x0;
  const side = Math.min(width / 4, 48);
  const spaceBefore = eq.spaceBefore;
  eq.spaceBefore = 0;
  const num = ctx.emptyParagraph();
  num.align = "right";
  num.line = { rule: "auto", value: 1 };
  num.inlines = number;
  const spacer = ctx.emptyParagraph();
  spacer.line = { rule: "exact", value: 1 };
  const cell = (blocks: Block[], vAlign: Cell["vAlign"]): Cell => ({ ...emptyCell(), vAlign, blocks });
  return {
    type: "table",
    columns: [side, width - 2 * side, side],
    indent: 0,
    rows: [{ height: 1, heightRule: "atLeast", cells: [cell([spacer], "top"), cell([eq], "center"), cell([num], "center")], header: false, cantSplit: true }],
    spaceBefore,
  };
}
