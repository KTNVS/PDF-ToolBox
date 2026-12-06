import type { GraphicItem, PathItem, Rect } from "../model.ts";
import type { Box, Rule } from "./graphics.ts";
import { area, clusterValues, contains, DisjointSet, intersect, median, overlap1 } from "./geom.ts";
import { dominantTag, lineText, type Line } from "./lines.ts";

export interface EdgeStyle {
  width: number;
  color: string;
  dashed: boolean;
}

export interface CellRegion {
  /** Grid rows [r0, r1) and columns [c0, c1). */
  r0: number;
  r1: number;
  c0: number;
  c1: number;
  rect: Rect;
  top: EdgeStyle | null;
  bottom: EdgeStyle | null;
  left: EdgeStyle | null;
  right: EdgeStyle | null;
  fill: string | null;
  lines: Line[];
  /** Alignment shared by the column's cells, when they line up on the right or centre. */
  align: "right" | "center" | null;
}

export interface TableRegion {
  bbox: Rect;
  xs: number[];
  ys: number[];
  cells: CellRegion[];
}

/** X-intervals inside [x0, x1] that no rect covers, at least `minGap` wide. */
export function xGaps(rects: Rect[], x0: number, x1: number, minGap: number): [number, number][] {
  const spans = rects.map((r) => [Math.max(x0, r[0]), Math.min(x1, r[2])] as [number, number]).filter(([a, b]) => b > a);
  spans.sort((a, b) => a[0] - b[0]);
  const gaps: [number, number][] = [];
  let cursor = x0;
  let started = false;
  for (const [a, b] of spans) {
    if (started && a - cursor >= minGap) gaps.push([cursor, a]);
    if (!started) {
      started = true;
      cursor = b;
      continue;
    }
    cursor = Math.max(cursor, b);
  }
  return gaps;
}

/** Y-intervals between rects (in projection), any size. */
export function yGaps(rects: Rect[]): [number, number][] {
  const spans = rects.map((r) => [r[1], r[3]] as [number, number]).sort((a, b) => a[0] - b[0]);
  const gaps: [number, number][] = [];
  let cursor = -Infinity;
  for (const [a, b] of spans) {
    if (cursor > -Infinity && a > cursor) gaps.push([cursor, a]);
    cursor = Math.max(cursor, b);
  }
  return gaps;
}

const TOL = 2;

function connected(a: Rule, b: Rule): boolean {
  if (a.orient === b.orient) {
    return Math.abs(a.pos - b.pos) <= TOL && overlap1(a.from - TOL, a.to + TOL, b.from, b.to) > 0;
  }
  const [h, v] = a.orient === "h" ? [a, b] : [b, a];
  return v.pos >= h.from - TOL && v.pos <= h.to + TOL && h.pos >= v.from - TOL && h.pos <= v.to + TOL;
}

function edgeRule(rules: Rule[], orient: "h" | "v", pos: number, from: number, to: number): Rule | null {
  let best: Rule | null = null;
  let bestCover = 0;
  for (const r of rules) {
    if (r.orient !== orient || Math.abs(r.pos - pos) > TOL + r.thickness / 2) continue;
    const cover = overlap1(r.from, r.to, from, to) / Math.max(0.1, to - from);
    if (cover > bestCover) [best, bestCover] = [r, cover];
  }
  return bestCover >= 0.6 ? best : null;
}

const style = (r: Rule | null): EdgeStyle | null => (r && !r.invisible ? { width: r.thickness, color: r.color, dashed: r.dashed } : null);

/** Edges of touching fill boxes laid out as a grid (tables drawn with cell shading only). */
function fillGridRules(boxes: Box[], lines: Line[]): Rule[] {
  const ds = new DisjointSet(boxes.length);
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!.rect;
      const b = boxes[j]!.rect;
      if (a[0] <= b[2] + 1 && b[0] <= a[2] + 1 && a[1] <= b[3] + 1 && b[1] <= a[3] + 1) ds.join(i, j);
    }
  const out: Rule[] = [];
  for (const g of ds.groups()) {
    if (g.length < 3) continue;
    const bs = g.map((i) => boxes[i]!);
    const xs = clusterValues(bs.flatMap((b) => [b.rect[0], b.rect[2]]), 1.5);
    const ys = clusterValues(bs.flatMap((b) => [b.rect[1], b.rect[3]]), 1.5);
    if (xs.length < 3 || ys.length < 3) continue;
    const bbox: Rect = [xs[0]!, ys[0]!, xs[xs.length - 1]!, ys[ys.length - 1]!];
    if (lines.filter((l) => contains(bbox, l.bbox, 2)).length < 2) continue;
    for (const b of bs) {
      const [x0, y0, x1, y1] = b.rect;
      const base = { thickness: 0, color: "000000", dashed: false, source: b.source, sources: [b.source], invisible: true };
      out.push(
        { ...base, orient: "h", pos: y0, from: x0, to: x1 },
        { ...base, orient: "h", pos: y1, from: x0, to: x1 },
        { ...base, orient: "v", pos: x0, from: y0, to: y1 },
        { ...base, orient: "v", pos: x1, from: y0, to: y1 },
      );
    }
  }
  return out;
}

/** Row boundaries from text: gaps between visual rows inside [y0, y1]. */
function textRowSplits(lines: Line[], y0: number, y1: number): number[] {
  const inside = lines.filter((l) => (l.bbox[1] + l.bbox[3]) / 2 > y0 && (l.bbox[1] + l.bbox[3]) / 2 < y1);
  return yGaps(inside.map((l) => l.bbox)).map(([a, b]) => (a + b) / 2);
}

/** Left and right of a line's ink, and the width of its first word. */
function inkSpan(l: Line): { x0: number; x1: number; firstWord: number } {
  const ink = l.chars.filter((c) => c.c.trim());
  if (ink.length === 0) return { x0: l.bbox[0], x1: l.bbox[2], firstWord: 0 };
  const start = l.chars.indexOf(ink[0]!);
  let end = start;
  while (end + 1 < l.chars.length && l.chars[end + 1]!.c.trim()) end++;
  return { x0: ink[0]!.x0, x1: ink[ink.length - 1]!.x1, firstWord: l.chars[end]!.x1 - ink[0]!.x0 };
}

/**
 * Rows of text between two rules of a grid ruled only around them ("F T F" under a header rule).
 * A row starts where lines in two or more columns follow a break that wasn't a wrap.
 */
function textRows(lines: Line[], ys: number[], xs: number[]): number[] {
  const nC = xs.length - 1;
  const colOf = (l: Line) => {
    const mx = (l.bbox[0] + l.bbox[2]) / 2;
    return Math.max(0, xs.findIndex((x, i) => i < nC && mx >= x && mx <= xs[i + 1]!));
  };
  const pad = xs.slice(0, -1).map((x, c) => Math.max(0, Math.min(Infinity, ...lines.filter((l) => colOf(l) === c).map((l) => inkSpan(l).x0 - x))));
  const out: number[] = [];
  for (let i = 0; i + 1 < ys.length; i++) {
    const splits = textRowSplits(lines, ys[i]!, ys[i + 1]!).filter((s) => s - ys[i]! > TOL + 1 && ys[i + 1]! - s > TOL + 1);
    if (splits.length === 0) continue;
    const edges = [ys[i]!, ...splits, ys[i + 1]!];
    const bands = splits.concat(ys[i + 1]!).map((b, k) =>
      lines.filter((l) => {
        const my = (l.bbox[1] + l.bbox[3]) / 2;
        return my > edges[k]! && my < b;
      }),
    );
    const columns = (ls: Line[]) => new Set(ls.map(colOf)).size;
    if (columns(bands[0]!) < 2) continue;
    // Only clean rows: one baseline each, and no line running across a column rule.
    const oneBaseline = (ls: Line[]) => Math.max(...ls.map((l) => l.baseline)) - Math.min(...ls.map((l) => l.baseline)) < 0.5 * Math.min(...ls.map((l) => l.size));
    const crosses = (l: Line) => xs.slice(1, -1).some((x) => l.bbox[0] < x - 2 && l.bbox[2] > x + 2);
    if (!bands.every(oneBaseline) || bands.some((ls) => ls.some(crosses))) continue;
    let above = bands[0]!;
    for (let k = 1; k < bands.length; k++) {
      const below = bands[k]!;
      // The next line's first word would have fitted on the one above it: a new row, not a wrap.
      const forced = below.some((n) => {
        const c = colOf(n);
        const prev = above.filter((l) => colOf(l) === c).sort((a, b) => b.baseline - a.baseline)[0];
        if (!prev) return false;
        const a = inkSpan(prev);
        return a.x1 - a.x0 + 0.3 * prev.size + inkSpan(n).firstWord < xs[c + 1]! - xs[c]! - 2 * pad[c]! - 1;
      });
      if (columns(below) >= 2 && forced) {
        out.push(splits[k - 1]!);
        above = below;
      } else above = above.concat(below);
    }
  }
  return out;
}

/** The part of a drawing that shows (plot curves are clipped to their axes). */
function visibleBox(g: GraphicItem): Rect {
  if (g.kind === "image") return g.visible;
  if (g.kind === "path" && g.clip) return intersect(g.bbox, g.clip);
  return g.bbox;
}

interface FillBand {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** Fill boxes merged per row: same top and bottom, touching side by side. */
function fillBands(boxes: Box[]): FillBand[] {
  const sorted = [...boxes].sort((a, b) => a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0]);
  const out: FillBand[] = [];
  for (const b of sorted) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.y0 - b.rect[1]) < 1 && Math.abs(last.y1 - b.rect[3]) < 1 && b.rect[0] <= last.x1 + 1.5) {
      last.x1 = Math.max(last.x1, b.rect[2]);
    } else out.push({ x0: b.rect[0], x1: b.rect[2], y0: b.rect[1], y1: b.rect[3] });
  }
  return out;
}

export interface TableDetection {
  tables: TableRegion[];
  usedPaths: Set<PathItem>;
  usedLines: Set<Line>;
}

export function detectTables(rules: Rule[], boxes: Box[], lines: Line[], others: GraphicItem[], bodySize: number): TableDetection {
  const tables: TableRegion[] = [];
  const usedPaths = new Set<PathItem>();
  const usedLines = new Set<Line>();
  rules = [...rules, ...fillGridRules(boxes, lines)];
  const ds = new DisjointSet(rules.length);
  for (let i = 0; i < rules.length; i++) for (let j = i + 1; j < rules.length; j++) if (connected(rules[i]!, rules[j]!)) ds.join(i, j);
  // Groups of horizontal rules only: parallel rules of the same extent close together form one
  // booktabs-style table (top, middle and bottom rules with no verticals).
  const hasV = new Set<number>();
  rules.forEach((r, i) => {
    if (r.orient === "v") hasV.add(ds.find(i));
  });
  // Areas of tables with vertical rules; horizontal rules inside them are theirs.
  const gridBoxes: Rect[] = [];
  for (const g of ds.groups()) {
    if (!hasV.has(ds.find(g[0]!))) continue;
    const rs = g.map((i) => rules[i]!);
    gridBoxes.push([
      Math.min(...rs.map((r) => (r.orient === "h" ? r.from : r.pos))),
      Math.min(...rs.map((r) => (r.orient === "v" ? r.from : r.pos))),
      Math.max(...rs.map((r) => (r.orient === "h" ? r.to : r.pos))),
      Math.max(...rs.map((r) => (r.orient === "v" ? r.to : r.pos))),
    ]);
  }
  const inGrid = (r: Rule) => gridBoxes.some((b) => r.pos >= b[1] - 3 && r.pos <= b[3] + 3 && overlap1(r.from, r.to, b[0], b[2]) > 0);
  for (let i = 0; i < rules.length; i++) {
    const a = rules[i]!;
    if (a.orient !== "h" || a.invisible || hasV.has(ds.find(i)) || inGrid(a)) continue;
    for (let j = i + 1; j < rules.length; j++) {
      const b = rules[j]!;
      if (b.orient !== "h" || b.invisible || hasV.has(ds.find(j)) || inGrid(b)) continue;
      if (Math.abs(a.from - b.from) <= 3 && Math.abs(a.to - b.to) <= 3 && Math.abs(a.pos - b.pos) <= 150) ds.join(i, j);
    }
  }

  for (const group of ds.groups()) {
    const rs = group.map((i) => rules[i]!);
    const H = rs.filter((r) => r.orient === "h");
    const V = rs.filter((r) => r.orient === "v");
    const hPos = clusterValues(H.map((r) => r.pos), TOL);
    const vPos = clusterValues(V.map((r) => r.pos), TOL);
    if (hPos.length < 2) continue;
    let x0 = Math.min(...rs.map((r) => (r.orient === "h" ? r.from : r.pos)));
    let x1 = Math.max(...rs.map((r) => (r.orient === "h" ? r.to : r.pos)));
    let y0 = Math.min(...rs.map((r) => (r.orient === "v" ? r.from : r.pos)));
    let y1 = Math.max(...rs.map((r) => (r.orient === "v" ? r.to : r.pos)));
    // Shaded rows spanning the table's width just above or below it belong to it
    // (header rows are often a fill with no rule of their own).
    const fillEdges: number[] = [];
    const rowH = hPos.length > 1 ? (hPos[hPos.length - 1]! - hPos[0]!) / (hPos.length - 1) : bodySize * 2;
    for (let grew = true; grew; ) {
      grew = false;
      for (const band of fillBands(boxes)) {
        if (Math.abs(band.x0 - x0) > 3 || Math.abs(band.x1 - x1) > 3) continue;
        // A shaded row belonging to another ruled table is not ours.
        if (gridBoxes.some((b) => b[1] - 3 <= band.y0 && band.y1 <= b[3] + 3 && !(b[1] >= y0 - 3 && b[3] <= y1 + 3))) continue;
        const above = band.y1 <= y0 + 1 && band.y1 >= y0 - rowH * 1.5 && band.y0 < y0 - 1;
        const below = band.y0 >= y1 - 1 && band.y0 <= y1 + rowH * 1.5 && band.y1 > y1 + 1;
        if (!above && !below) continue;
        if (above) y0 = band.y0;
        if (below) y1 = band.y1;
        fillEdges.push(band.y0, band.y1);
        grew = true;
      }
    }
    let bbox: Rect = [x0, y0, x1, y1];
    let inner = lines.filter((l) => !usedLines.has(l) && contains(bbox, l.bbox, 2));
    if (inner.length === 0) continue;
    // Charts and framed figures: rules around lots of other drawing are not tables.
    const drawn = others.map(visibleBox).filter((r) => area(r) > 0 && contains(bbox, r, 2));
    const drawnArea = drawn.reduce((a, r) => a + area(r), 0);
    if (drawn.length >= 3 && drawnArea > area(bbox) * 0.05) continue;

    let xs: number[];
    let ys: number[];
    /** Row boundaries that come from text, not rules: cells are never merged across them. */
    let soft: number[] = [];
    if (vPos.length >= 2) {
      xs = clusterValues([...vPos, x0, x1], TOL);
      const hard = clusterValues([...hPos, y0, y1, ...fillEdges], TOL);
      soft = textRows(inner, hard, xs);
      ys = clusterValues([...hard, ...soft], TOL);
    } else {
      // Horizontal rules only (booktabs style): columns come from text gutters.
      if (Math.abs(Math.min(...H.map((r) => r.from)) - Math.max(...H.map((r) => r.from))) > 6) continue;
      const columnsOf = (ls: Line[]) => {
        const gaps = xGaps(ls.map((l) => l.bbox), x0, x1, Math.max(6, bodySize * 0.8));
        return gaps.length ? [x0, ...gaps.map(([a, b]) => (a + b) / 2), x1] : null;
      };
      const edges = clusterValues([...hPos, y0, y1, ...fillEdges], TOL);
      const splits: number[] = [];
      for (let i = 0; i + 1 < edges.length; i++) splits.push(...textRowSplits(inner, edges[i]!, edges[i + 1]!));
      ys = clusterValues([...edges, ...splits], TOL);
      let cols = columnsOf(inner);
      if (!cols) continue;
      // Rows with text in two or more columns are tabular; separator rules around plain text are not.
      const tabularRow = (r: number, c: number[]) => {
        const seen = new Set<number>();
        for (const l of inner) {
          const my = (l.bbox[1] + l.bbox[3]) / 2;
          if (my < ys[r]! || my > ys[r + 1]!) continue;
          const mx = (l.bbox[0] + l.bbox[2]) / 2;
          seen.add(c.findIndex((x, i) => i < c.length - 1 && mx >= x && mx <= c[i + 1]!));
        }
        return seen.size >= 2;
      };
      // Trim plain-text rows at either end (a page-header rule can line up with a table's rules).
      while (ys.length > 2 && !tabularRow(0, cols)) ys.shift();
      while (ys.length > 2 && !tabularRow(ys.length - 2, cols)) ys.pop();
      bbox = [x0, ys[0]!, x1, ys[ys.length - 1]!];
      inner = lines.filter((l) => !usedLines.has(l) && contains(bbox, l.bbox, 2));
      cols = columnsOf(inner);
      if (!cols) continue;
      xs = cols;
      // Columns of running text between two rules are not a table.
      if (median(inner.map((l) => lineText(l).trim().length)) > 32) continue;
      const rows = ys.length - 1;
      if (rows < 2 || inner.length < rows * 1.5) continue;
      let tabular = 0;
      for (let r = 0; r < rows; r++) if (tabularRow(r, xs)) tabular++;
      if (tabular < rows * 0.6) continue;
    }
    if (xs.length < 2 || ys.length < 2) continue;
    x0 = xs[0]!;
    x1 = xs[xs.length - 1]!;

    const nR = ys.length - 1;
    const nC = xs.length - 1;
    // Plots: tick marks on the axes and gridlines, with text in few of the cells they make.
    const ticks = rs.filter((r) => !r.invisible && r.to - r.from < 3).length;
    if (ticks >= 6) {
      const filled = new Set(
        inner.map((l) => {
          const mx = (l.bbox[0] + l.bbox[2]) / 2;
          const my = (l.bbox[1] + l.bbox[3]) / 2;
          return xs.findIndex((x, i) => i < nC && mx >= x && mx <= xs[i + 1]!) * nR + ys.findIndex((y, i) => i < nR && my >= y && my <= ys[i + 1]!);
        }),
      );
      if (filled.size < nR * nC * 0.3) continue;
    }
    const hasV = vPos.length >= 2;
    const softRow = new Set(soft.map((s) => ys.findIndex((y) => Math.abs(y - s) < 0.01)).filter((r) => r > 0));
    // Edge presence between grid cells.
    const vEdge = (r: number, c: number) => edgeRule(V, "v", xs[c]!, ys[r]!, ys[r + 1]!);
    const hEdge = (r: number, c: number) => edgeRule(H, "h", ys[r]!, xs[c]!, xs[c + 1]!);
    const cellDs = new DisjointSet(nR * nC);
    const id = (r: number, c: number) => r * nC + c;
    if (hasV) {
      for (let r = 0; r < nR; r++) for (let c = 1; c < nC; c++) if (!vEdge(r, c)) cellDs.join(id(r, c - 1), id(r, c));
      for (let r = 1; r < nR; r++) for (let c = 0; c < nC; c++) if (!hEdge(r, c) && !softRow.has(r)) cellDs.join(id(r - 1, c), id(r, c));
    }
    const regions: CellRegion[] = [];
    const owner = new Map<number, CellRegion>();
    for (const g of cellDs.groups()) {
      const rows = g.map((i) => Math.floor(i / nC));
      const cols = g.map((i) => i % nC);
      const r0 = Math.min(...rows);
      const r1 = Math.max(...rows) + 1;
      const c0 = Math.min(...cols);
      const c1 = Math.max(...cols) + 1;
      const pieces = (r1 - r0) * (c1 - c0) === g.length ? [[r0, r1, c0, c1]] : g.map((i) => [Math.floor(i / nC), Math.floor(i / nC) + 1, i % nC, (i % nC) + 1]);
      for (const [a, b, c, d] of pieces as [number, number, number, number][]) {
        const rect: Rect = [xs[c]!, ys[a]!, xs[d]!, ys[b]!];
        const region: CellRegion = {
          r0: a,
          r1: b,
          c0: c,
          c1: d,
          rect,
          top: style(edgeRule(H, "h", ys[a]!, xs[c]!, xs[d]!)),
          bottom: style(edgeRule(H, "h", ys[b]!, xs[c]!, xs[d]!)),
          left: style(edgeRule(V, "v", xs[c]!, ys[a]!, ys[b]!)),
          right: style(edgeRule(V, "v", xs[d]!, ys[a]!, ys[b]!)),
          fill: null,
          lines: [],
          align: null,
        };
        regions.push(region);
        for (let r = a; r < b; r++) for (let cc = c; cc < d; cc++) owner.set(id(r, cc), region);
      }
    }
    // Text into cells.
    for (const line of inner) {
      const mx = (line.bbox[0] + line.bbox[2]) / 2;
      const my = (line.bbox[1] + line.bbox[3]) / 2;
      let c = xs.findIndex((x, i) => i < nC && mx >= x - 0.5 && mx <= xs[i + 1]! + 0.5);
      let r = ys.findIndex((y, i) => i < nR && my >= y - 0.5 && my <= ys[i + 1]! + 0.5);
      if (c < 0) c = mx < x0 ? 0 : nC - 1;
      if (r < 0) r = my < y0 ? 0 : nR - 1;
      owner.get(id(r, c))!.lines.push(line);
      usedLines.add(line);
    }
    // Column alignment: single-column cells whose text shares a right edge or centre.
    for (let c = 0; c < nC; c++) {
      const cells = regions.filter((r) => r.c0 === c && r.c1 === c + 1 && r.lines.length > 0);
      if (cells.length < 2) continue;
      const lefts = cells.map((r) => Math.min(...r.lines.map((l) => l.bbox[0])));
      const rights = cells.map((r) => Math.max(...r.lines.map((l) => l.bbox[2])));
      const spread = (v: number[]) => Math.max(...v) - Math.min(...v);
      const centers = cells.map((r, i) => (lefts[i]! + rights[i]!) / 2 - (r.rect[0] + r.rect[2]) / 2);
      let align: CellRegion["align"] = null;
      if (spread(lefts) > 2 && spread(rights) < 1.5) align = "right";
      else if (spread(lefts) > 2 && spread(centers) < 1.5) align = "center";
      if (align) for (const r of cells) r.align = align;
    }
    // Fills: a cell takes the colour that covers most of it, summed over all boxes
    // (shading is often drawn per original cell, not per detected cell).
    const tableBoxes = boxes.filter((b) => contains(bbox, b.rect, 3));
    for (const cell of regions) {
      const a = area(cell.rect);
      if (a <= 0) continue;
      const cover = new Map<string, number>();
      for (const b of tableBoxes) {
        const o = area(intersect(cell.rect, b.rect));
        if (o > 0) cover.set(b.color, (cover.get(b.color) ?? 0) + o);
      }
      let best: string | null = null;
      let bestArea = 0;
      for (const [color, o] of cover) if (o > bestArea) [best, bestArea] = [color, o];
      if (best && bestArea >= a * 0.7) cell.fill = best;
    }
    for (const b of tableBoxes) {
      // Used when every cell it touches took its colour.
      // Slivers along a shared border don't count as touching.
      const touched = regions.filter((c) => area(intersect(c.rect, b.rect)) > Math.max(1, 0.1 * area(c.rect)));
      if (touched.length > 0 && touched.every((c) => c.fill === b.color)) usedPaths.add(b.source);
    }
    const top = ys[0]!;
    const bottom = ys[ys.length - 1]!;
    for (const r of rs) {
      // Rules trimmed off the table stay free.
      if (r.orient === "h" && (r.pos < top - TOL - 1 || r.pos > bottom + TOL + 1)) continue;
      for (const s of r.sources) usedPaths.add(s);
    }
    regions.sort((a, b) => a.r0 - b.r0 || a.c0 - b.c0);
    tables.push({ bbox: [x0, ys[0]!, x1, ys[nR]!], xs, ys, cells: regions });
  }
  return { tables, usedPaths, usedLines };
}

/**
 * Tables a tagged PDF declares (Table, TR, TD/TH) among lines no ruled table took: the grid comes
 * from the tags, its geometry from the text. Rows follow TR; columns start where cells start; a
 * cell reaching past a column or row boundary spans it. Tables of one row or one column are left
 * to the text flow.
 */
export function taggedTables(lines: Line[]): { tables: TableRegion[]; usedLines: Set<Line> } {
  const tables: TableRegion[] = [];
  const usedLines = new Set<Line>();
  const byTable = new Map<number, Map<number, { lines: Line[]; row: number }>>();
  for (const l of lines) {
    const t = dominantTag(l.chars);
    if (t?.table == null || t.cell == null || t.row == null) continue;
    let cells = byTable.get(t.table);
    if (!cells) byTable.set(t.table, (cells = new Map()));
    let cell = cells.get(t.cell);
    if (!cell) cells.set(t.cell, (cell = { lines: [], row: t.row }));
    cell.lines.push(l);
  }
  for (const cellMap of byTable.values()) {
    const cells = [...cellMap.values()].map((c) => {
      const r = c.lines.map((l) => l.bbox);
      return { ...c, rect: [Math.min(...r.map((b) => b[0])), Math.min(...r.map((b) => b[1])), Math.max(...r.map((b) => b[2])), Math.max(...r.map((b) => b[3]))] as Rect };
    });
    const rowIds = [...new Set(cells.map((c) => c.row))].sort(
      (a, b) => Math.min(...cells.filter((c) => c.row === a).map((c) => c.rect[1])) - Math.min(...cells.filter((c) => c.row === b).map((c) => c.rect[1])),
    );
    const starts = clusterValues(cells.map((c) => c.rect[0]), 3).sort((a, b) => a - b);
    if (rowIds.length < 2 || starts.length < 2) continue;
    const col = (x: number) => {
      let k = 0;
      while (k + 1 < starts.length && starts[k + 1]! <= x + 3) k++;
      return k;
    };
    // Outer edges clear of the text by more than a cell's padding.
    const xs = [Math.min(...cells.map((c) => c.rect[0])) - 2];
    for (let k = 1; k < starts.length; k++) {
      const before = cells.filter((c) => col(c.rect[0]) === k - 1 && c.rect[2] < starts[k]! + 1).map((c) => c.rect[2]);
      xs.push(before.length ? (Math.max(...before) + starts[k]!) / 2 : starts[k]! - 3);
    }
    xs.push(Math.max(...cells.map((c) => c.rect[2])) + 2);
    const rowTop = (i: number) => Math.min(...cells.filter((c) => c.row === rowIds[i]).map((c) => c.rect[1]));
    const rowBottom = (i: number) => Math.max(...cells.filter((c) => c.row === rowIds[i]).map((c) => c.rect[3]));
    const ys = [rowTop(0) - 1];
    for (let i = 1; i < rowIds.length; i++) ys.push(Math.max(ys[i - 1]! + 1, (rowBottom(i - 1) + rowTop(i)) / 2));
    ys.push(rowBottom(rowIds.length - 1) + 1);
    const regions: CellRegion[] = [];
    const taken = new Set<string>();
    for (const c of cells) {
      const r0 = rowIds.indexOf(c.row);
      const c0 = col(c.rect[0]);
      let c1 = c0 + 1;
      while (c1 < starts.length && c.rect[2] > xs[c1]! + 2) c1++;
      let r1 = r0 + 1;
      while (r1 < rowIds.length && c.rect[3] > ys[r1]! + 2 && !cells.some((o) => o !== c && o.row === rowIds[r1] && col(o.rect[0]) < c1 && col(o.rect[0]) >= c0)) r1++;
      if ([...Array(r1 - r0)].some((_, i) => [...Array(c1 - c0)].some((_, j) => taken.has(`${r0 + i},${c0 + j}`)))) continue;
      for (let i = r0; i < r1; i++) for (let j = c0; j < c1; j++) taken.add(`${i},${j}`);
      regions.push({ r0, r1, c0, c1, rect: [xs[c0]!, ys[r0]!, xs[c1]!, ys[r1]!], top: null, bottom: null, left: null, right: null, fill: null, lines: c.lines, align: null });
    }
    for (let i = 0; i < rowIds.length; i++) {
      for (let j = 0; j < starts.length; j++) {
        if (taken.has(`${i},${j}`)) continue;
        regions.push({ r0: i, r1: i + 1, c0: j, c1: j + 1, rect: [xs[j]!, ys[i]!, xs[j + 1]!, ys[i + 1]!], top: null, bottom: null, left: null, right: null, fill: null, lines: [], align: null });
      }
    }
    regions.sort((a, b) => a.r0 - b.r0 || a.c0 - b.c0);
    tables.push({ bbox: [xs[0]!, ys[0]!, xs[xs.length - 1]!, ys[ys.length - 1]!], xs, ys, cells: regions });
    for (const c of regions) for (const l of c.lines) usedLines.add(l);
  }
  return { tables, usedLines };
}
