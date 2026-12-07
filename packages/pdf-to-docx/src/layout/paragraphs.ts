import type { Inline, ListDef, MathNode, Paragraph, TabStop } from "../doc.ts";
import type { TagRef } from "../model.ts";
import { median } from "./geom.ts";
import { dominantTag, isBulletChar, isSymbolBullet, lineText, MARKER_RE, mergeChars, type Line, type StyledChar } from "./lines.ts";
import { charsToInlines, isRtlText, logicalOrder, styleOf, SYMBOL_PUA, type RunOptions } from "./runs.ts";
import { addSpacing, fitLineBreaks } from "./fit.ts";
import { isMathChar, mathFromChars } from "./math.ts";
import { boxTop } from "./vertical.ts";
import { besideFloat, type Float, type FloatCandidate } from "./floats.ts";
import { romanValue } from "./lists.ts";

export interface Container {
  x0: number;
  x1: number;
}

export interface ListMarker {
  kind: "bullet" | "enum";
  text: string;
  /** Marker and text start positions. */
  markerX: number;
  textX: number;
  char: StyledChar;
}

export interface ParagraphMeta {
  /** Dominant size and whether all text is bold (for heading detection). */
  size: number;
  bold: boolean;
  chars: number;
  lines: number;
  list: ListMarker | null;
  firstLine: Line;
  lastLine: Line;
  /** The structure element most of the paragraph's text is tagged with (Tagged PDF). */
  tag?: TagRef;
}

export interface FlowContext {
  /** True for the page's main text flow (not table cells): column bands may become Word columns. */
  pageLevel?: boolean;
  /** Top and bottom of the page's text area (page level only). */
  pageArea?: [number, number];
  /**
   * Frames on the page that may be floats, looked for in the main flow and newspaper columns (not
   * in table cells). Those found go in `floatsFound`, and the lines beside them are laid out as if
   * they weren't there.
   */
  floatCandidates?: FloatCandidate[];
  floatsFound?: Map<FloatCandidate, Float>;
  /**
   * Candidates found with something Word can't wrap around them beside them (a table, columns,
   * text laid out before they were found, a list or indented text beside a left float).
   */
  floatClash?: Set<FloatCandidate>;
  /** Blocks laid out so far on the page, with their column. */
  flowBoxes?: { box: [number, number, number, number]; c: Container }[];
  /** The column each main-flow paragraph was laid out in. */
  paraColumn?: Map<Paragraph, Container>;
  /** PDF top of each main-flow paragraph's first line, for anchoring drawings near it. */
  tops?: Map<Paragraph, number>;
  /** Baselines shared by lines in side-by-side columns: each such line is a row of its own. */
  rowBaselines?: number[];
  /** Word lists created so far (shared by the whole document). */
  lists: ListDef[];
  run: Omit<RunOptions, "baseline" | "justified">;
  /** Typical line pitch as a multiple of font size, for single-line paragraphs. */
  lineRatio: number;
  /**
   * Justified lines may squeeze their spaces when fitting breaks, as Word and LibreOffice Writer
   * do (default true). PowerPoint and Impress don't.
   */
  squeeze?: boolean;
  emptyParagraph: () => Paragraph;
  meta: Map<Paragraph, ParagraphMeta>;
}

const CJK = /[　-鿿가-힯豈-﫿]/;

/** Merges lines that share a baseline (side by side in one column) into one row. */
export function mergeRows(lines: Line[]): Line[] {
  const sorted = [...lines].sort((a, b) => a.baseline - b.baseline || a.bbox[0] - b.bbox[0]);
  const rows: Line[] = [];
  for (const l of sorted) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(last.baseline - l.baseline) <= 0.3 * Math.min(last.size, l.size)) {
      // Gaps short of a tab (see `segments`) are word spaces, often stretched by justification.
      const chars = mergeChars(last.chars, l.chars, true, 1.5);
      rows[rows.length - 1] = {
        ...last,
        chars,
        bbox: [Math.min(last.bbox[0], l.bbox[0]), Math.min(last.bbox[1], l.bbox[1]), Math.max(last.bbox[2], l.bbox[2]), Math.max(last.bbox[3], l.bbox[3])],
        size: last.chars.length >= l.chars.length ? last.size : l.size,
      };
    } else rows.push(l);
  }
  return rows;
}

function trimmed(line: Line): StyledChar[] {
  let a = 0;
  let b = line.chars.length;
  while (a < b && !line.chars[a]!.c.trim()) a++;
  while (b > a && !line.chars[b - 1]!.c.trim()) b--;
  return line.chars.slice(a, b);
}

const left = (l: Line) => trimmed(l)[0]?.x0 ?? l.bbox[0];
/** Margin kerning (microtype) lets a line's trailing hyphen or punctuation stick out past the right edge. */
const OVERHANG_RE = /[-\u2010\u2011\u2013\u2014,.;:!?'\u2019"\u201d)\]]$/;
const overhang = (l: Line) => (OVERHANG_RE.test(trimmed(l).at(-1)?.c ?? "") ? 0.2 * l.size : 0);
/** Lines that end at the same right edge, allowing for overhanging punctuation. */
function sameRightEdge(a: Line, b: Line): boolean {
  const d = right(a) - right(b);
  const o = overhang(a) - overhang(b);
  return d < 1.5 + Math.max(0, o) && -d < 1.5 + Math.max(0, -o);
}
/** That edge: a line without overhang marks it. */
const edgeOf = (a: Line, b: Line) => (overhang(a) && !overhang(b) ? right(b) : overhang(b) && !overhang(a) ? right(a) : Math.min(right(a), right(b)));
/** A line beside a float ends where it would without the float (see `besideFloat`). */
const right = (l: Line) => {
  const t = trimmed(l);
  return (t[t.length - 1]?.x1 ?? l.bbox[2]) + (besideFloat(l)?.reach ?? 0);
};

/** Width of the first word of a line (for the "would it have fit" paragraph-break test). */
function firstWordWidth(line: Line): number {
  const t = trimmed(line);
  if (t.length === 0) return 0;
  let end = t[0]!.x1;
  for (const c of t) {
    if (!c.c.trim()) break;
    end = c.x1;
  }
  return end - t[0]!.x0;
}

/** The box around characters' ink (blank ones left out). */
function inkBox(chars: StyledChar[]): [number, number, number, number] {
  const ink = chars.filter((c) => c.math || c.c.trim());
  const all = ink.length > 0 ? ink : chars;
  return [Math.min(...all.map((c) => c.x0)), Math.min(...all.map((c) => c.y0)), Math.max(...all.map((c) => c.x1)), Math.max(...all.map((c) => c.y1))];
}

/**
 * Where a ragged paragraph's lines wrapped: at or past its widest line, and short of every point
 * where the next line's first word would have fitted. Null when the lines don't bear that out
 * (hyphenated or forced breaks).
 */
function wrapEdge(lines: Line[]): { lower: number; upper: number } | null {
  const lower = Math.max(...lines.map(right));
  let upper = Infinity;
  for (let i = 0; i + 1 < lines.length; i++) {
    const a = lines[i]!;
    upper = Math.min(upper, right(a) + 0.28 * a.size + firstWordWidth(lines[i + 1]!));
  }
  return upper > lower + 0.5 && Number.isFinite(upper) ? { lower, upper } : null;
}

/** The first word of a line and where the text after it starts. */
function leadWord(t: StyledChar[]): { word: string; end: number; next: number } {
  let i = 0;
  let word = "";
  while (i < t.length && t[i]!.c.trim() && word.length < 8) {
    word += t[i]!.c;
    i++;
    if (isBulletChar(word) || isSymbolBullet(word)) break;
  }
  let j = i;
  while (j < t.length && !t[j]!.c.trim()) j++;
  return { word, end: i, next: j };
}

/**
 * Rows starting with an enumerator that a neighbouring row continues ("1." then "2.", "h." then
 * "i."), with the text after both at one x. Their markers need no more than a word space.
 */
const sequenceItems = new WeakSet<Line>();

const ENUM_RE = /^(\(?)(\d{1,3}|[a-zA-Z]|[ivxlcdm]{1,6}|[IVXLCDM]{1,6})([.)])$/;

/** The values an enumerator can stand for, keyed by numbering scheme. */
function enumValues(word: string): Map<string, number> | null {
  const m = ENUM_RE.exec(word);
  if (!m || (m[1] && m[3] !== ")")) return null;
  const body = m[2]!;
  const key = (scheme: string) => `${scheme}|${m[1]}|${m[3]}`;
  const out = new Map<string, number>();
  if (/^\d+$/.test(body)) out.set(key("decimal"), Number(body));
  else {
    const lower = body === body.toLowerCase();
    if (body.length === 1) out.set(key(lower ? "lowerLetter" : "upperLetter"), body.toLowerCase().charCodeAt(0) - 96);
    const roman = romanValue(body);
    if (roman !== null) out.set(key(lower ? "lowerRoman" : "upperRoman"), roman);
  }
  return out.size ? out : null;
}

function markSequences(rows: Line[]): void {
  const items: { index: number; values: Map<string, number>; textX: number; markerX: number }[] = [];
  rows.forEach((row, index) => {
    const t = trimmed(row);
    const { word, end, next } = leadWord(t);
    if (end === 0 || next >= t.length || (next === end && t[next]!.x0 - t[end - 1]!.x1 < 0.15 * t[0]!.size)) return;
    const values = enumValues(word);
    if (values) items.push({ index, values, textX: t[next]!.x0, markerX: t[0]!.x0 });
  });
  for (let a = 0; a < items.length; a++) {
    const A = items[a]!;
    for (const [scheme, value] of A.values) {
      // The next item of the same scheme with its text at the same x must be the next number,
      // and every line between them sits right of the markers (wrapped text, nested items).
      const B = items.slice(a + 1).find((b) => b.values.has(scheme) && Math.abs(b.textX - A.textX) < 1.5);
      if (!B || B.values.get(scheme) !== value + 1) continue;
      if (rows.slice(A.index + 1, B.index).some((r) => left(r) < Math.max(A.markerX, B.markerX) + 1)) continue;
      sequenceItems.add(rows[A.index]!);
      sequenceItems.add(rows[B.index]!);
    }
  }
}

/**
 * The block element (paragraph, heading, list body, cell) a line's text is tagged with, its list
 * label aside. Text only in containers or inline elements has none: tools wrap each run of it
 * separately, so those wrappers say nothing about paragraphs.
 */
const lineTag = (l: Line) => {
  const t = dominantTag(trimmed(l).filter((c) => !c.tag?.label));
  return t?.block ? t : undefined;
};

function detectMarker(line: Line): ListMarker | null {
  const t = trimmed(line);
  if (t.length < 2) return null;
  // A tagged list label is a marker whatever its spacing.
  if (t[0]!.tag?.label) {
    const n = t.findIndex((c) => !c.tag?.label && c.c.trim());
    if (n > 0) {
      const word = t.slice(0, n).map((c) => c.c).join("").trim();
      const bullet = !/[\p{L}\p{N}]/u.test(word);
      return { kind: bullet ? "bullet" : "enum", text: word, markerX: t[0]!.x0, textX: t[n]!.x0, char: t[0]! };
    }
  }
  // The marker is the first word, followed by a space or a visible gap.
  const { word, end: i, next: j } = leadWord(t);
  const symbol = isSymbolBullet(word);
  if (!symbol && !MARKER_RE.test(word)) return null;
  if (j >= t.length) return null;
  const gap = t[j]!.x0 - t[i - 1]!.x1;
  const size = t[0]!.size;
  if (j === i && gap < size * 0.15) return null;
  if (sequenceItems.has(line)) return { kind: "enum", text: word, markerX: t[0]!.x0, textX: t[j]!.x0, char: t[0]! };
  // Plain hyphens and letters need a clear gap to count as markers ("a) " vs "a word").
  if (/^[-o*+]$/.test(word) && gap < size * 0.4) return null;
  if (/^[a-zA-Z][.)]$/.test(word) && !/^[a-hA-H][.)]$|^[ivxIVX][.)]$/.test(word)) return null;
  const bullet = symbol || isBulletChar(word) || /^[-–—*+o]$/.test(word);
  if (!bullet && gap < size * 0.45) return null;
  return { kind: bullet ? "bullet" : "enum", text: word, markerX: t[0]!.x0, textX: t[j]!.x0, char: t[0]! };
}

/** A line that is a single number or amount ("$1,229.46", "-$760.50", "12%"). */
const AMOUNT_RE = /^[(+\-−–]?\s?[$€£¥₹]?\s?[+\-−–]?\d[\d,.'\u00a0\u202f]*%?\s?[$€£¥₹]?\)?$/u;
const isAmount = (l: Line) => AMOUNT_RE.test(lineText(l).trim());

/** Bold text, not counting marks after it: "Noam Shazeer∗" (a maths ∗), "Title¹", "Name†". */
const isBoldLine = (l: Line) => {
  const text = trimmed(l).filter((c) => c.c.trim() && !c.math && !c.footnote && !c.footnoteRest && c.size >= 0.8 * l.size);
  return text.length > 0 && text.every((c) => c.font.bold);
};

/** Splits a run of rows (one column, reading order) into paragraphs. */
export function groupParagraphs(rows: Line[], container: Container, docRatio: number, rowBaselines: number[] = []): Line[][] {
  markSequences(rows);
  const maxWidth = Math.max(0, ...rows.map((l) => right(l) - left(l)));
  // Running text in side-by-side columns also shares baselines; only short lines are form rows.
  const short = (l: Line) => right(l) - left(l) < Math.max(maxWidth * 0.8, (container.x1 - container.x0) * 0.5);
  const isRow = (l: Line) => rowBaselines.some((b) => Math.abs(b - l.baseline) < 1) && short(l);
  const paras: Line[][] = [];
  let cur: Line[] = [];
  const pitches: number[] = [];
  for (let i = 1; i < rows.length; i++) {
    const d = rows[i]!.baseline - rows[i - 1]!.baseline;
    if (d > 0 && Math.abs(rows[i]!.size - rows[i - 1]!.size) < 0.5) pitches.push(d / rows[i]!.size);
  }
  // Local spacing, but never looser than the document's: a column of widely spaced cells is not one paragraph.
  const typicalPitch = Math.min(pitches.length ? median(pitches) : docRatio, docRatio * 1.15);
  // Edges of justified blocks narrower than the container (an indented abstract or quotation):
  // consecutive long lines sharing both edges. A line reaching such an edge is full there.
  const blocks: { left: number; right: number }[] = [];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1]!;
    const b = rows[i]!;
    const long = (l: Line) => right(l) - left(l) > 0.4 * (container.x1 - container.x0);
    if (long(a) && long(b) && Math.abs(left(a) - left(b)) < 1.5 && sameRightEdge(a, b)) blocks.push({ left: left(b), right: edgeOf(a, b) });
  }

  // Text wrapped in a frame narrower than its container (a slide's text box in a column) wraps at
  // about its widest line: trust that edge when several lines reach it.
  const textRight = rows.length > 0 ? Math.max(...rows.map(right)) : container.x1;
  const wrapsAtText = rows.filter((r) => right(r) > textRight - 0.15 * (textRight - container.x0)).length >= 3;

  // Lines split into columns by wide gaps (a table row, a tabbed line) are paragraphs of their own;
  // the gap after a list marker followed by words is the marker's tab, not a column ("1.2     An
  // inspector is ..."), while a number after it is table data ("(C)    256"). A justified line of
  // few words spreads them as wide as the lines beside it, its gaps still spaces.
  const justifiedRow = (i: number) => {
    const l = rows[i]!;
    if (!spacedGaps(trimmed(l))) return false;
    return [rows[i - 1], rows[i + 1]].some((n) => n && Math.abs(left(n) - left(l)) < 1.5 && sameRightEdge(n, l) && segments(trimmed(n)).length === 1);
  };
  const stretched = new Set(rows.filter((_, i) => justifiedRow(i)));
  const columnar = (l: Line) => {
    if (stretched.has(l)) return false;
    const t = trimmed(l);
    const marker = detectMarker(l);
    const body = marker ? t.filter((c) => c.x0 >= marker.textX - 0.5) : t;
    return segments(marker && /\p{L}/u.test(body[0]?.c ?? "") ? body : t).length > 1;
  };
  for (const row of rows) {
    if (cur.length === 0) {
      cur.push(row);
      continue;
    }
    const prev = cur[cur.length - 1]!;
    const size = Math.max(row.size, prev.size);
    const pitch = row.baseline - prev.baseline;
    let brk = false;
    // Tags: lines of different elements are different paragraphs; within one element, a number or
    // amount starting a line is just wrapped text.
    const tagA = lineTag(prev);
    const tagB = lineTag(row);
    const sameTag = !!tagA && tagA.id === tagB?.id && !trimmed(row)[0]?.tag?.label;
    if (tagA && tagB && tagA.id !== tagB.id) brk = true;
    else if ((detectMarker(row) && !sameTag) || isDisplayMath(row, container) || isDisplayMath(prev, container)) brk = true;
    else if (isAmount(prev) && isAmount(row) && !sameTag) brk = true;
    else if (isRow(prev) && isRow(row) && !(Math.abs(left(prev) - left(row)) < 1.5 && Math.abs(right(prev) - right(row)) < 1.5)) brk = true;
    else if (Math.abs(row.size - prev.size) > Math.max(0.6, 0.12 * prev.size)) brk = true;
    else if (pitch > Math.max(typicalPitch * 1.3, 1.45) * size || pitch < 0.5 * size) brk = true;
    else if (isBoldLine(prev) !== isBoldLine(row) && (cur.length === 1 || isBoldLine(prev))) brk = true;
    else if (columnar(prev) || columnar(row)) brk = true;
    // Lines that kept one left edge, then a line well left of it: the text wrapped around
    // something (a floated picture) and now runs wider. Even one tagged paragraph is split there,
    // or its lines would run under the picture.
    else if (cur.length >= 2 && cur.every((l) => Math.abs(left(l) - left(prev)) < 1.5) && left(row) < left(prev) - 2 * size) brk = true;
    else {
      // Would the next line's first word have fitted on this line? Then the break was forced.
      // Where the room is depends on how the lines are aligned.
      const spaceW = 0.28 * prev.size;
      const sameLeft = Math.abs(left(prev) - left(row)) < 1.5;
      const sameRight = sameRightEdge(prev, row);
      const sameCenter = Math.abs(left(prev) + right(prev) - left(row) - right(row)) < 4;
      let room = (wrapsAtText ? Math.min(container.x1, textRight) : container.x1) - right(prev);
      // Right-aligned blocks have room on the left; a full-width line under one indented as far as
      // a paragraph's first line is just a justified paragraph with a first-line indent.
      const fullWidth = left(row) - container.x0 < 1.5 && right(row) > container.x1 - 3 && left(prev) - container.x0 <= 4 * size;
      const block = blocks.find((b) => Math.abs(b.left - left(row)) < 1.5 && right(prev) - b.right < 1.5 + overhang(prev) && b.right - right(prev) < 1.5);
      if (block) room = Math.max(0, block.right - right(prev));
      else if (!sameLeft && sameRight && !fullWidth) room = left(prev) - container.x0;
      else if (!sameLeft && !sameRight && sameCenter) room = container.x1 - container.x0 - (right(prev) - left(prev));
      // Both edges shared by lines well short of the column's widest (two right-aligned values of
      // about one width): the room on either side counts.
      else if (sameLeft && sameRight && !fullWidth && right(prev) - left(prev) < 0.9 * maxWidth) room = Math.max(room, left(prev) - container.x0);
      if (room > firstWordWidth(row) + spaceW + 1) brk = true;
      // An indented line after a full line starts a new paragraph (first-line indent style),
      // unless it continues a hanging indent established by this paragraph.
      const indent = left(row) - left(prev);
      if (!brk && indent > 0.8 * size) {
        const first = cur[0]!;
        // A list item's wrapped lines sit right of its marker.
        const marker = cur.length === 1 ? detectMarker(first) : null;
        const hanging =
          cur.length === 1 && left(row) > left(first) && (marker === null || left(row) > marker.markerX + 0.6 * size) && room <= firstWordWidth(row) + spaceW + 1;
        if (!hanging && !(cur.length >= 2 && Math.abs(left(row) - left(cur[1]!)) < 1)) brk = true;
      }
      // A list item's continuation lines align with its text; a line back at the marker ends a
      // hanging item, unless the item has no hanging lines yet (then the number is plain text).
      const m = detectMarker(cur[0]!);
      if (m && cur.length >= 2 && left(cur[1]!) > m.markerX + 0.6 * size && left(row) < m.textX - 0.6 * size) brk = true;
    }
    if (brk) {
      paras.push(cur);
      cur = [row];
    } else cur.push(row);
  }
  if (cur.length) paras.push(cur);
  return paras;
}

type Align = Paragraph["align"];

/** Median gap between words on a line, or null without word spaces. */
function wordGap(line: Line): number | null {
  const t = trimmed(line);
  const gaps: number[] = [];
  for (let k = 1; k + 1 < t.length; k++) if (t[k]!.c === " " && t[k - 1]!.c.trim() && t[k + 1]!.c.trim()) gaps.push(t[k + 1]!.x0 - t[k - 1]!.x1);
  return gaps.length ? median(gaps) : null;
}

function detectAlign(lines: Line[], c: Container): Align {
  const width = c.x1 - c.x0;
  if (lines.length === 1) {
    const l = left(lines[0]!);
    const r = right(lines[0]!);
    const lg = l - c.x0;
    const rg = c.x1 - r;
    if (lg > 6 && Math.abs(lg - rg) < Math.max(3, 0.03 * width)) return "center";
    if (rg < 4 && lg > 0.25 * width) return "right";
    return "left";
  }
  const lefts = lines.map(left);
  const rights = lines.map(right);
  const centers = lines.map((l) => (left(l) + right(l)) / 2);
  const spread = (v: number[]) => Math.max(...v) - Math.min(...v);
  const body = rights.slice(0, -1);
  const lastRight = rights[rights.length - 1]!;
  const restAligned = spread(lefts.slice(1)) < 1.5;
  // Every pair of lines ends at one edge (rights within 1.5pt, or punctuation overhanging it).
  const aligned = (ls: Line[]) => ls.every((a, i) => ls.every((b, j) => j <= i || sameRightEdge(a, b)));
  const indentFirst = lefts[0]! >= lefts[1]! - 1;
  if (aligned(lines.slice(0, -1)) && lastRight <= Math.max(...body) + 1 + overhang(lines[lines.length - 1]!) && restAligned && indentFirst) {
    // Full-width lines whose rights line up: justified. With two lines there's only one full line,
    // so it must show it: reaching the container's edge, or wider word spaces than the last line.
    if (lines.length > 2) return "both";
    if (right(lines[0]!) - left(lines[0]!) > width * 0.6) {
      const [a, b] = [wordGap(lines[0]!), wordGap(lines[1]!)];
      if (c.x1 - right(lines[0]!) < Math.max(3, 0.01 * width) || (a !== null && b !== null && a > b * 1.08 + 0.1)) return "both";
    }
  }
  if (spread(centers) < 2.5 && spread(lefts) > 3) return "center";
  if (aligned(lines) && spread(lefts) > 3) return "right";
  return "left";
}

/** Splits a line's characters at wide gaps; each piece after the first is preceded by a tab. */
function segments(chars: StyledChar[]): StyledChar[][] {
  const segs: StyledChar[][] = [];
  let cur: StyledChar[] = [];
  let lastInk: StyledChar | null = null;
  for (const c of chars) {
    if (c.c.trim() && lastInk) {
      const gap = c.x0 - lastInk.x1;
      if (gap > Math.max(1.5 * c.size, 12)) {
        while (cur.length && !cur[cur.length - 1]!.c.trim()) cur.pop();
        segs.push(cur);
        cur = [];
      }
    }
    if (!c.c.trim() && cur.length === 0 && segs.length > 0) continue;
    cur.push(c);
    if (c.c.trim()) lastInk = c;
  }
  segs.push(cur);
  return segs.filter((s) => s.length > 0);
}

/** Every wide gap between a line's segments holds a space: words spread by justification, not columns. */
function spacedGaps(chars: StyledChar[]): boolean {
  const segs = segments(chars);
  if (segs.length < 2) return false;
  for (let k = 1; k < segs.length; k++) {
    const a = chars.indexOf(segs[k - 1]![segs[k - 1]!.length - 1]!);
    const b = chars.indexOf(segs[k]![0]!);
    if (!chars.slice(a + 1, b).some((c) => c.c === " ")) return false;
  }
  return true;
}

const LEADER_RE = /^[.\s·…_-]{4,}$/;

export interface BuiltParagraph {
  paragraph: Paragraph;
  /** Word layout: top of the first line box and bottom of the last. */
  top: number;
  bottom: number;
  /** Top of the first line box on the PDF page (`top` drifts below it when the layout above ran taller). */
  pdfTop: number;
  /** Top of the first line's text when maths above it raised `top` (Word grows that line; slides don't). */
  textTop?: number;
  /** A display equation's number, set at the right margin: (1), (2.3)... */
  equationNumber?: Inline[];
}

const EQ_NUMBER_RE = /^\(\s*[\w.\-′']{1,8}\s*\)$/;

/** Splits a trailing equation number off a line ("... (3)" far to the right). */
function equationNumber(chars: StyledChar[], c: Container): { body: StyledChar[]; number: StyledChar[] } | null {
  const segs = segments(chars);
  if (segs.length < 2) return null;
  const last = segs[segs.length - 1]!;
  const text = last.map((ch) => ch.c).join("").trim();
  if (!EQ_NUMBER_RE.test(text) || c.x1 - last[last.length - 1]!.x1 > 6 * last[0]!.size) return null;
  return { body: segs.slice(0, -1).flat(), number: last };
}

/**
 * A display equation: a line that is mostly mathematics (maths fonts, maths structures, symbols)
 * with at most a couple of words of text (operator names like "softmax").
 */
export function isDisplayMath(line: Line, c: Container, gaps?: { above: number; below: number; nextIsMaths: boolean }): boolean {
  let chars = trimmed(line);
  const eq = equationNumber(chars, c);
  if (eq) chars = eq.body;
  const ink = chars.filter((ch) => ch.c.trim() || ch.math);
  if (ink.length === 0) return false;
  const structures = ink.filter((ch) => ch.math).length;
  const mathChars = ink.filter((ch) => isMathChar(ch)).length;
  if (mathChars === 0) return false;
  // Words in text fonts (runs of 3+ letters).
  let words = 0;
  let run = 0;
  for (const ch of chars) {
    if (/\p{L}/u.test(ch.c) && !isMathChar(ch)) run++;
    else {
      if (run >= 3) words++;
      run = 0;
    }
  }
  if (run >= 3) words++;
  const symbols = ink.filter((ch) => !isMathChar(ch) && !/\p{L}/u.test(ch.c)).length;
  const share = (mathChars + symbols) / ink.length;
  // Display maths is set apart: indented or centred, or numbered.
  const x0 = Math.min(...ink.map((ch) => ch.x0));
  const x1 = Math.max(...ink.map((ch) => ch.x1));
  const centred = Math.abs((x0 + x1) / 2 - (c.x0 + c.x1) / 2) < 0.12 * (c.x1 - c.x0);
  // Only indented, plain symbols must also be set off by space above or below, or go on in maths
  // below (a multi-line display): the nested lines of an algorithm are indented at the line pitch
  // ("t ← t + 1"). Structures (∫ with limits, fractions) are display maths whatever the spacing,
  // which their tall boxes make hard to measure.
  const spaced = !gaps || structures > 0 || gaps.nextIsMaths || Math.max(gaps.above, gaps.below) > 0.25 * line.size;
  const apart = eq !== null || centred || (x0 - c.x0 > 2 * line.size && spaced);
  if (!apart) return false;
  if (structures > 0 && words <= 1) return true;
  return words <= 1 && share >= 0.6 && ink.length >= 3;
}

/** Splits characters into plain text and maths stretches; only structured maths becomes an equation. */
function mathPieces(chars: StyledChar[], baseline: number): { math: boolean; chars: StyledChar[] }[] {
  const out: { math: boolean; chars: StyledChar[] }[] = [];

  // Symbols of TeX text fonts join maths next to them (digits, brackets, Greek capitals, operators).
  const mathy = (ch: StyledChar) => !ch.footnote && !ch.footnoteRest && (isMathChar(ch) || ((ch.font.tex === "tx" || ch.font.tex === "t1") && !/[A-Za-z]/.test(ch.c) && ch.c.trim() !== ""));
  // Words of the text font set small as scripts continue the maths they follow: 	ext{model} in
  // d_{model}. Prose never sits off the baseline in small type (footnote marks aside).
  const body = Math.max(0, ...chars.map((ch) => ch.size));
  const scriptWord = (ch: StyledChar) =>
    !ch.footnote && !ch.footnoteRest && /\p{L}/u.test(ch.c) && ch.size < 0.85 * body && Math.abs(ch.oy - baseline) > 0.15 * ch.size;
  const joins = (ch: StyledChar) => mathy(ch) || scriptWord(ch);
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i]!;
    // Spaces (even in a maths font) belong to the text around an equation.
    if (!isMathChar(ch) || !ch.c.trim() || ch.footnote || ch.footnoteRest) {
      const last = out[out.length - 1];
      if (last && !last.math) last.chars.push(ch);
      else out.push({ math: false, chars: [ch] });
      i++;
      continue;
    }
    // Take TeX symbols just before the maths ("(1 − β)" starts at the bracket).
    let start = i;
    while (start > 0 && mathy(chars[start - 1]!) && !isMathChar(chars[start - 1]!)) start--;
    if (start < i) {
      const last = out[out.length - 1]!;
      last.chars.splice(last.chars.length - (i - start), i - start);
      if (last.chars.length === 0) out.pop();
    }
    // Extend over maths characters, symbols and the spaces between them.
    let j = i;
    let end = i;
    while (j < chars.length) {
      const cj = chars[j]!;
      if (joins(cj)) end = j;
      else if (cj.c !== " " || !chars[j + 1] || !joins(chars[j + 1]!)) break;
      j++;
    }
    const span = chars.slice(start, end + 1);
    // Only stretches with structure (pseudo characters, scripts, accents) need an equation.
    const structured = span.some((s) => s.math || Math.abs(s.oy - baseline) > 0.15 * s.size || /[\u0300-\u036F\u20D0-\u20FF]/.test(s.c));
    if (structured) out.push({ math: true, chars: span });
    else {
      const last = out[out.length - 1];
      if (last && !last.math) last.chars.push(...span);
      else out.push({ math: false, chars: span });
    }
    i = end + 1;
  }
  return out;
}

/**
 * Builds one Word paragraph from its lines. `cursor` is where the previous block ends (Word layout);
 * the result's spacing places the first baseline where the PDF has it.
 */
/** `next` is the first line of the paragraph that follows in the same flow, if any. */
export function buildParagraph(lines: Line[], c: Container, cursor: number, ctx: FlowContext, next?: Line): BuiltParagraph {
  if (lines.length === 1) {
    const l0 = lines[0]!;
    const gaps = { above: l0.bbox[1] - cursor, below: next ? next.bbox[1] - l0.bbox[3] : Infinity, nextIsMaths: !!next && isDisplayMath(next, c) };
    if (isDisplayMath(l0, c, gaps)) return buildDisplayMath(l0, c, cursor, ctx);
  }
  const p = ctx.emptyParagraph();
  const first = lines[0]!;
  let marker = detectMarker(first);
  // Wrapped lines back under the marker: an ordinary paragraph that starts with a number or symbol.
  if (marker && lines.length > 1 && left(lines[1]!) < marker.textX - 0.6 * first.size) marker = null;
  const align = marker ? "left" : detectAlign(lines, c);
  p.align = align;

  // Line pitch.
  let lh: number;
  if (lines.length > 1) {
    const ds: number[] = [];
    for (let i = 1; i < lines.length; i++) ds.push(lines[i]!.baseline - lines[i - 1]!.baseline);
    lh = median(ds);
  } else {
    lh = first.size * ctx.lineRatio;
    // One line set closer to the next than the usual pitch (one line per paragraph in a cell or
    // a slide's text): that pitch, or everything after it drifts down.
    const d = next ? next.baseline - first.baseline : Infinity;
    if (next && Math.abs(next.size - first.size) < 0.5 && d < lh) lh = d;
  }
  lh = Math.max(lh, first.size * 0.9);
  p.line = { rule: "exact", value: Math.round(lh * 20) / 20 };

  // Horizontal geometry.
  const l0 = left(first);
  const restLeft = lines.length > 1 ? Math.min(...lines.slice(1).map(left)) : l0;
  const maxRight = Math.max(...lines.map(right));
  if (marker) {
    p.indentLeft = marker.textX - c.x0;
    p.firstLine = -(marker.textX - marker.markerX);
  } else if (align === "center") {
    const mid = (c.x0 + c.x1) / 2;
    const center = lines.length === 1 ? (l0 + right(first)) / 2 : median(lines.map((l) => (left(l) + right(l)) / 2));
    const shift = center - mid;
    if (Math.abs(shift) > 1.5) {
      if (shift > 0) p.indentLeft = 2 * shift;
      else p.indentRight = -2 * shift;
    }
  } else if (align === "right") {
    p.indentRight = Math.max(0, c.x1 - maxRight);
  } else {
    p.indentLeft = (lines.length > 1 ? restLeft : l0) - c.x0;
    p.firstLine = l0 - (lines.length > 1 ? restLeft : l0);
    if (align === "both") p.indentRight = Math.max(0, c.x1 - maxRight - 0.5);
    else if (lines.length > 1 && maxRight < c.x1 - 2.5 * first.size) p.indentRight = Math.max(0, c.x1 - maxRight - 3);
  }
  // On slides, equations become pictures over blanks (spaces widened by letter spacing), which
  // renderers size less exactly than text: such paragraphs get a frame with room to spare
  // (slides/build.ts) instead of one fitted to hold either way.
  const fitSlide = ctx.squeeze === false && !lines.some((l) => l.chars.some((ch) => ch.math));
  // Ragged lines (and list items) wrapped at an edge between their widest line and the nearest
  // point where a next line's first word would have fitted: its middle is safest for any renderer.
  if (align === "left" && lines.length > 1) {
    const edge = wrapEdge(lines);
    if (edge) {
      // A slide's fitted frame may end a little past its container (the text's own box), as far
      // as the room slides used to get; a page's text stays in its column. (A justified first line
      // makes the window look wider than it is: its words take less room unstretched.)
      const right = c.x1 - (edge.lower + edge.upper) / 2;
      p.indentRight = fitSlide ? Math.max(right, -0.006 * (c.x1 - c.x0)) : Math.max(0, right);
      if (fitSlide) p.wrapRoom = (edge.upper - edge.lower) / 2;
    }
  }
  if (p.indentLeft < 0) p.indentLeft = 0;
  // Word starts every line beside a left float at the float's edge, taking up the paragraph's own
  // left indent there (LibreOffice adds it), and sets a list item's lines beside a right float
  // outside its hanging indent: a list or indented text beside a float isn't wrapped.
  for (const l of lines) {
    const f = besideFloat(l);
    if (f && (marker || p.indentLeft > 1.5 || p.firstLine < -1)) ctx.floatClash?.add(f.float.key as FloatCandidate);
  }

  // Vertical placement. Maths taller than a line makes Word grow that line ("at least" spacing).
  const tallTop = (l: Line) => Math.min(Infinity, ...l.chars.filter((ch) => ch.math).map((ch) => ch.y0));
  const tallBottom = (l: Line) => Math.max(-Infinity, ...l.chars.filter((ch) => ch.math).map((ch) => ch.y1));
  const hasMath = lines.some((l) => l.chars.some((ch) => ch.math));
  let top = boxTop(first, lh);
  let extraBelow = 0;
  if (hasMath) {
    p.line = { rule: "atLeast", value: p.line.value };
    top = Math.min(top, tallTop(first) - 0.5);
    const last = lines[lines.length - 1]!;
    extraBelow = Math.max(0, tallBottom(last) - (last.baseline + 0.25 * last.size));
  }
  p.spaceBefore = Math.max(0, Math.round((top - cursor) * 20) / 20);
  const wordTop = cursor + p.spaceBefore;
  const bottom = Math.max(wordTop + lh * lines.length, boxTop(first, lh) + lh * lines.length) + extraBelow;

  // Natural word space of justified text: the last line is not stretched.
  let naturalSpace: number | null = null;
  if (align === "both") {
    const advances = (l: Line) => {
      const t = trimmed(l);
      const out: number[] = [];
      for (let k = 1; k + 1 < t.length; k++) if (t[k]!.c === " " && t[k + 1]!.c.trim()) out.push((t[k + 1]!.ox - t[k]!.ox) / t[k]!.size);
      return out;
    };
    const lastAdv = advances(lines[lines.length - 1]!);
    const all = lines.flatMap(advances);
    if (lastAdv.length > 0) naturalSpace = median(lastAdv);
    else if (all.length > 0) naturalSpace = Math.min(...all);
  }

  // Content.
  const inlines: Inline[] = [];
  const tabs: TabStop[] = [];
  const spacing = new Map<StyledChar, number>();
  const fitLines: StyledChar[][] = [];
  const softHyphenAfter: boolean[] = [];
  const spaceAfter: boolean[] = [];
  /** Index in `inlines` where each line's runs start. */
  const lineStart: number[] = [];
  let anyRtl = false;
  let pendingLeader: TabStop["leader"] = "none";
  lines.forEach((line, li) => {
    lineStart.push(inlines.length);
    let chars = trimmed(line);
    if (li === 0 && marker) {
      // Drop the marker; numbering or an explicit marker run is added below.
      chars = chars.filter((ch) => ch.x0 >= marker.textX - 0.5);
      const markerStyle = styleOf(marker.char, line.baseline, ctx.run.fallbackFont);
      const markerText = markerStyle.font === "Symbol" && SYMBOL_PUA[marker.text] ? SYMBOL_PUA[marker.text]! : marker.text;
      inlines.push({ type: "text", text: markerText, style: markerStyle }, { type: "tab", style: markerStyle });
    }
    const rtl = isRtlText(chars);
    anyRtl ||= rtl;
    // A justified line spread to the paragraph's width keeps its wide spaces as spaces, not tabs.
    const spread = align === "both" && li < lines.length - 1 && Math.abs(right(line) - maxRight) < 1.5 && spacedGaps(chars);
    const segs = rtl ? [logicalOrder(chars)] : spread ? [chars] : segments(chars);
    fitLines.push(chars);
    softHyphenAfter.push(false);
    spaceAfter.push(false);
    const opts: RunOptions = { ...ctx.run, baseline: line.baseline, justified: align === "both", naturalSpace, spacingOut: spacing };
    segs.forEach((seg, si) => {
      if (si > 0) {
        const text = seg.map((ch) => ch.c).join("");
        if (LEADER_RE.test(text) && si < segs.length - 1) {
          pendingLeader = /_/.test(text) ? "underscore" : /-/.test(text) ? "hyphen" : "dot";
          return;
        }
        const segLeft = seg[0]!.x0;
        const segRight = seg[seg.length - 1]!.x1;
        const atRight = c.x1 - segRight < 4 && si === segs.length - 1;
        tabs.push({ pos: atRight ? c.x1 - c.x0 : segLeft - c.x0, align: atRight ? "right" : "left", leader: pendingLeader });
        pendingLeader = "none";
        inlines.push({ type: "tab", style: styleOf(seg[0]!, line.baseline, ctx.run.fallbackFont) });
      }
      for (const piece of mathPieces(seg, line.baseline)) {
        if (piece.math) {
          const lead = piece.chars.find((ch) => ch.c.trim() && !ch.math) ?? piece.chars[0]!;
          inlines.push({ type: "math", nodes: mathFromChars(piece.chars, line.baseline), display: false, size: line.size, color: lead.color, box: inkBox(piece.chars) });
        } else inlines.push(...charsToInlines(piece.chars, opts));
      }
    });
    // Join with the next line.
    if (li < lines.length - 1) {
      const last = chars[chars.length - 1];
      const nextFirst = trimmed(lines[li + 1]!)[0];
      if (!last || !nextFirst) return;
      const tail = inlines[inlines.length - 1];
      // A hyphen before a lowercase word is hyphenation, unless that word goes on with a hyphen of
      // its own: "English-" + "to-German" is one compound.
      const nextWord = lineText(lines[li + 1]!).trimStart().split(/\s/)[0]!;
      const compound = /\p{L}-\p{L}/u.test(nextWord);
      if (last.c === "-" && /\p{Ll}/u.test(nextFirst.c) && !compound && tail && tail.type === "text" && tail.text.endsWith("-")) {
        tail.text = tail.text.slice(0, -1);
        inlines.push({ type: "softHyphen", style: tail.style });
        softHyphenAfter[li] = true;
      } else if (!CJK.test(last.c) && !CJK.test(nextFirst.c) && last.c !== "-" && last.c !== "/") {
        const style = styleOf(last, line.baseline, ctx.run.fallbackFont);
        style.underline = last.underline && nextFirst.underline ? style.underline : "none";
        style.charSpacing = 0;
        style.position = 0;
        inlines.push({ type: "text", text: " ", style });
        spaceAfter[li] = true;
      }
    }
  });
  // Make Word's greedy wrapping break lines where the PDF does.
  if (tabs.length === 0 && !anyRtl) {
    const full = c.x1 - c.x0 - p.indentLeft - p.indentRight;
    const fit = fitLineBreaks({
      lines: fitLines,
      spacing,
      firstWidth: marker ? full : full - p.firstLine,
      restWidth: full,
      // Lines beside a float. Word starts them at a left float's edge, which takes up the
      // paragraph's indent (a positive first-line indent still counts from the edge); a right
      // float's edge ends them, the right indent then not counting.
      narrow: lines.map((l, li) => {
        const f = besideFloat(l);
        if (!f) return null;
        if (f.side === "left") return { shift: Math.max(0, f.edge - (c.x0 + p.indentLeft + (li === 0 ? Math.min(0, p.firstLine) : 0))), cut: -Infinity };
        return { shift: 0, cut: Math.max(0, c.x1 - p.indentRight - f.edge) };
      }),
      // Slides (no squeezing): PowerPoint and Impress set some fonts up to 0.6% wider or narrower
      // than their advances (Impress sets Arial at 28 pt 0.24% narrower). Lines must break the
      // same either way.
      slack: ctx.squeeze === false && (align === "both" || fitSlide) ? 0.006 : 0,
      metrics: ctx.run.metrics,
      softHyphenAfter,
      spaceAfter,
      justified: align === "both" && ctx.squeeze !== false,
      naturalSpace,
    });
    if (fit) {
      // Its width already holds for the renderers' spread: a slide frame needs no extra room.
      if (fitSlide) p.wrapRoom = 0;
      if (fit.widen !== 0) {
        if (align === "center") {
          p.indentLeft -= fit.widen / 2;
          p.indentRight -= fit.widen / 2;
        } else if (align === "right") p.indentLeft -= fit.widen;
        else p.indentRight -= fit.widen;
      }
      fit.spacing.forEach((d, li) => {
        if (d !== 0) addSpacing(inlines.slice(lineStart[li], lineStart[li + 1] ?? inlines.length), d);
      });
    }
  }
  p.inlines = mergeTextRuns(inlines);
  p.tabs = tabs;
  if (marker) {
    p.tabs = p.tabs.filter((t) => Math.abs(t.pos - (marker.textX - c.x0)) > 0.5);
    p.tabs.unshift({ pos: marker.textX - c.x0, align: "left", leader: "none" });
  }

  if (anyRtl && isRtlText(lines.flatMap(trimmed))) {
    // One right-to-left line ending at the column's right edge starts there: it is aligned right,
    // and its gap on the left is the ragged end, not an indent (a renderer that wraps it would
    // otherwise send the last word to the left).
    // (Its characters aren't in visual order: the edge is the rightmost one.)
    const visualRight = Math.max(...trimmed(first).map((ch) => ch.x1));
    if (lines.length === 1 && p.align === "left" && c.x1 - visualRight < Math.max(3, 0.01 * (c.x1 - c.x0))) {
      p.align = "right";
      p.indentRight = Math.max(0, c.x1 - visualRight);
      p.indentLeft = 0;
      p.firstLine = 0;
    }
    // Start/end swap for right-to-left paragraphs.
    p.bidi = true;
    p.align = p.align === "left" ? "right" : p.align === "right" ? "left" : p.align;
    [p.indentLeft, p.indentRight] = [p.indentRight, p.indentLeft];
    p.tabs = [];
  }
  // Empty-paragraph height and the paragraph mark follow the first character's style.
  const fc = trimmed(first)[0];
  if (fc) {
    const ms = styleOf(fc, first.baseline, ctx.run.fallbackFont);
    ms.underline = "none";
    ms.position = 0;
    ms.shading = null;
    p.markStyle = ms;
  }
  const textChars = lines.flatMap(trimmed).filter((ch) => ch.c.trim());
  ctx.meta.set(p, {
    size: first.size,
    bold: textChars.length > 0 && textChars.every((ch) => ch.font.bold),
    chars: textChars.length,
    lines: lines.length,
    list: marker,
    firstLine: first,
    lastLine: lines[lines.length - 1]!,
    tag: dominantTag(textChars),
  });
  return { paragraph: p, top: wordTop, bottom, pdfTop: top, textTop: hasMath ? boxTop(first, lh) : undefined };
}

/** Joins adjacent text runs with identical style. */
function mergeTextRuns(inlines: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const i of inlines) {
    const prev = out[out.length - 1];
    if (prev && prev.type === "text" && i.type === "text" && JSON.stringify(prev.style) === JSON.stringify(i.style)) {
      prev.text += i.text;
    } else if (i.type === "link") {
      out.push({ ...i, children: mergeTextRuns(i.children) });
    } else out.push(i.type === "text" ? { ...i } : i);
  }
  return out;
}

/** A display equation: Word display maths centred in the paragraph, number at the right margin. */
function buildDisplayMath(line: Line, c: Container, cursor: number, ctx: FlowContext): BuiltParagraph {
  const p = ctx.emptyParagraph();
  let chars = trimmed(line);
  const eq = equationNumber(chars, c);
  if (eq) chars = eq.body;
  const lead = chars.find((ch) => ch.c.trim() && !ch.math) ?? chars[0]!;
  p.inlines = [{ type: "math", nodes: mathFromChars(chars, line.baseline), display: true, size: line.size, color: lead.color, box: inkBox(chars) }];
  p.align = "center";
  p.line = { rule: "auto", value: 1 };
  const top = Math.min(line.bbox[1], ...chars.map((ch) => (ch.math ? ch.y0 : ch.oy - 0.75 * ch.size)));
  const bottom = Math.max(line.bbox[3], ...chars.map((ch) => (ch.math ? ch.y1 : ch.oy + 0.25 * ch.size)));
  p.spaceBefore = Math.max(0, Math.round((top - cursor) * 20) / 20);
  // Centre on the equation itself when it isn't centred in the column.
  const mid = (c.x0 + c.x1) / 2;
  const eqMid = (Math.min(...chars.map((ch) => ch.x0)) + Math.max(...chars.map((ch) => ch.x1))) / 2;
  const shift = eqMid - mid;
  if (!eq && Math.abs(shift) > 6) {
    if (shift > 0) p.indentLeft = 2 * shift;
    else p.indentRight = -2 * shift;
  }
  ctx.meta.set(p, { size: line.size, bold: false, chars: chars.length, lines: 1, list: null, firstLine: line, lastLine: line });
  const built: BuiltParagraph = { paragraph: p, top: cursor + p.spaceBefore, bottom: cursor + p.spaceBefore + (bottom - top), pdfTop: top };
  if (eq) built.equationNumber = charsToInlines(eq.number, { ...ctx.run, baseline: line.baseline, justified: false });
  return built;
}

/** Relations a block of display rows can align at (align, eqnarray). */
const ALIGN_AT = "=<>≤≥≠≈∼≃≡≅∝∈∉∋⊂⊃⊆⊇→←↔⇒⇐⇔↦≜≔≪≫≺≻⪯⪰⊢";

/** A display line's body, its number, and where its relation signs start (not in scripts or structures). */
function alignRow(line: Line, c: Container): { chars: StyledChar[]; number: StyledChar[] | null; at: number[] } {
  let chars = trimmed(line);
  const eq = equationNumber(chars, c);
  if (eq) chars = eq.body;
  const at = chars.filter((ch) => !ch.math && ALIGN_AT.includes(ch.c) && ch.size > 0.85 * line.size && Math.abs(ch.oy - line.baseline) < 0.15 * ch.size).map((ch) => ch.x0);
  return { chars, number: eq?.number ?? null, at };
}

/** A line holding only an equation number at the right margin. */
function numberOnly(line: Line, c: Container): boolean {
  const t = trimmed(line);
  return t.length > 0 && EQ_NUMBER_RE.test(t.map((ch) => ch.c).join("").trim()) && c.x1 - t[t.length - 1]!.x1 < 6 * line.size;
}

/**
 * Display lines one under the next with a relation sign at one place, as `align` and `eqnarray`
 * set them: rows of one equation aligned there. A number alone between two rows (one number for
 * the block) is part of it. Returns how many of the paragraphs from `start` the block takes and
 * where its rows align, or null.
 */
export function alignedBlock(paras: Line[][], start: number, c: Container): { count: number; x: number } | null {
  let xs: number[] | null = null;
  let rows = 0;
  let end = start;
  let prev: Line | null = null;
  for (let k = start; k < paras.length; k++) {
    const p = paras[k]!;
    if (p.length !== 1) break;
    const line = p[0]!;
    if (prev && numberOnly(line, c)) continue;
    if (!isDisplayMath(line, c)) break;
    if (prev && line.bbox[1] - prev.bbox[3] > 1.2 * line.size) break;
    const own = alignRow(line, c).at;
    const common: number[] = xs === null ? own : xs.filter((x) => own.some((y) => Math.abs(x - y) < 1));
    if (common.length === 0) break;
    xs = common;
    rows++;
    prev = line;
    end = k + 1;
  }
  if (rows < 2 || !xs) return null;
  // Rows that all start where the first does are lines set flush left, whose signs line up only
  // because their left sides match (2n² = (2k)² over 2n² = 4k²).
  const lefts = paras.slice(start, end).map((p) => alignRow(p[0]!, c).chars.find((ch) => ch.c.trim())?.x0 ?? p[0]!.bbox[0]);
  if (lefts.every((x) => Math.abs(x - lefts[0]!) < 1)) return null;
  return { count: end - start, x: Math.min(...xs) };
}

/**
 * An aligned block as one display equation: an equation array whose rows align where the PDF's
 * do. Numbers on the rows stand at the right margin beside their rows (an array of invisible
 * copies of the rows, each with its number, lines them up); a number alone between rows numbers
 * the whole block.
 */
export function buildAlignedMath(lines: Line[], x: number, c: Container, cursor: number, ctx: FlowContext): BuiltParagraph {
  const p = ctx.emptyParagraph();
  const rows = lines.filter((l) => !numberOnly(l, c));
  const lone = lines.find((l) => numberOnly(l, c));
  const parts = rows.map((l) => ({ line: l, ...alignRow(l, c) }));
  const nodes = parts.map((r) => {
    const before = r.chars.filter((ch) => ch.x0 < x - 0.5);
    const after = r.chars.filter((ch) => ch.x0 >= x - 0.5);
    return [mathFromChars(before, r.line.baseline), mathFromChars(after, r.line.baseline)];
  });
  const all = parts.flatMap((r) => r.chars);
  const lead = all.find((ch) => ch.c.trim() && !ch.math) ?? all[0]!;
  const size = rows[0]!.size;
  p.inlines = [{ type: "math", nodes: [{ k: "eqArr", rows: nodes }], display: true, size, color: lead.color, box: inkBox(all) }];
  p.align = "center";
  p.line = { rule: "auto", value: 1 };
  const top = Math.min(...rows.map((l) => l.bbox[1]), ...all.map((ch) => (ch.math ? ch.y0 : ch.oy - 0.75 * ch.size)));
  const bottom = Math.max(...rows.map((l) => l.bbox[3]), ...all.map((ch) => (ch.math ? ch.y1 : ch.oy + 0.25 * ch.size)));
  p.spaceBefore = Math.max(0, Math.round((top - cursor) * 20) / 20);
  const numbered = parts.some((r) => r.number);
  // Centre on the equation itself when it isn't centred in the column.
  const mid = (c.x0 + c.x1) / 2;
  const shift = (Math.min(...all.map((ch) => ch.x0)) + Math.max(...all.map((ch) => ch.x1))) / 2 - mid;
  if (!numbered && !lone && Math.abs(shift) > 6) {
    if (shift > 0) p.indentLeft = 2 * shift;
    else p.indentRight = -2 * shift;
  }
  ctx.meta.set(p, { size, bold: false, chars: all.length, lines: rows.length, list: null, firstLine: rows[0]!, lastLine: rows[rows.length - 1]! });
  const built: BuiltParagraph = { paragraph: p, top: cursor + p.spaceBefore, bottom: cursor + p.spaceBefore + (bottom - top), pdfTop: top };
  if (numbered) {
    const numberColumn: MathNode = {
      k: "eqArr",
      rows: parts.map((r, i) => {
        const text = r.number ? r.number.map((ch) => ch.c).join("").trim() : "";
        return [[{ k: "phant", e: nodes[i]!.flat() }, ...(text ? [{ k: "r" as const, text, sty: "p" as const, scr: null, nor: false }] : [])]];
      }),
    };
    built.equationNumber = [{ type: "math", nodes: [numberColumn], display: true, jc: "right", size, color: (parts.find((r) => r.number)?.number![0] ?? lead).color }];
  } else if (lone) {
    const t = trimmed(lone);
    built.equationNumber = charsToInlines(t, { ...ctx.run, baseline: lone.baseline, justified: false });
  }
  return built;
}
