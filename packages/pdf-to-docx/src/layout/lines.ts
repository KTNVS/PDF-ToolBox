import type { MathNode } from "../doc.ts";
import type { Char, FontInfo, Fragment, LinkItem, Rect, TagRef } from "../model.ts";
import { overlap1, union } from "./geom.ts";

export interface StyledChar extends Char {
  font: FontInfo;
  size: number;
  color: string;
  underline: boolean;
  strike: boolean;
  shading: string | null;
  link: LinkItem | null;
  /** Set on pseudo characters that stand for a whole mathematical structure. */
  math?: MathNode;
  /** Footnote reference mark in the body: the footnote id (first char of the mark only). */
  footnote?: { id: number; mark: string | null };
  /** Part of a footnote mark that the first char already stands for. */
  footnoteRest?: boolean;
}

export interface Line {
  id: number;
  bbox: Rect;
  baseline: number;
  /** Dominant font size. */
  size: number;
  chars: StyledChar[];
  /** For rotated text: the writing direction. */
  dir: [number, number];
}

/** The tag most of these characters carry, if most carry one. */
export function dominantTag(chars: { c: string; tag?: TagRef }[]): TagRef | undefined {
  // By element: inline wrappers inside an element carry copies of its tag.
  const count = new Map<number, { tag: TagRef; n: number }>();
  let text = 0;
  for (const ch of chars) {
    if (!ch.c.trim()) continue;
    text++;
    if (!ch.tag) continue;
    const e = count.get(ch.tag.id);
    if (e) e.n++;
    else count.set(ch.tag.id, { tag: ch.tag, n: 1 });
  }
  let best: { tag: TagRef; n: number } | undefined;
  for (const e of count.values()) if (!best || e.n > best.n) best = e;
  return best && best.n * 2 > text ? best.tag : undefined;
}

const BULLETS = "•●○◦▪■□◆◇►▶▸➢➤✓✔✗✘❖➔→⁃∙·‣⦿⦾◘◙★☆♦";

/** Matches a list marker at the start of a line: a bullet, or an enumerator like "1." "a)" "(iv)". */
export const MARKER_RE = new RegExp(
  `^(?:[${BULLETS}]|[-–—*+o]|\\(?(?:\\d{1,3}|[a-zA-Z]|[ivxlcdmIVXLCDM]{1,6})[.)]|\\(\\d{1,3}\\)|\\d{1,3}(?:\\.\\d{1,3})+\\.?)$`,
);

export function isBulletChar(s: string): boolean {
  return s.length === 1 && BULLETS.includes(s);
}

/** A symbol font's glyph (Wingdings, Symbol put theirs at U+F021-F0FF). At the start of a line it is a bullet. */
export function isSymbolBullet(s: string): boolean {
  const cp = s.length === 1 ? s.charCodeAt(0) : 0;
  return cp >= 0xf021 && cp <= 0xf0ff;
}

export function lineText(line: Line): string {
  return line.chars.map((c) => c.c).join("");
}

function toChars(frag: Fragment): StyledChar[] {
  const out: StyledChar[] = [];
  for (const s of frag.spans) {
    for (const ch of s.chars) {
      out.push({ ...ch, font: s.font, size: s.size, color: s.color, underline: false, strike: false, shading: null, link: null });
    }
  }
  return out;
}

function fragText(frag: Fragment): string {
  return frag.spans.map((s) => s.chars.map((c) => c.c).join("")).join("").trim();
}

const isHorizontal = (f: Fragment) => Math.abs(f.dir[0] - 1) < 0.02 && Math.abs(f.dir[1]) < 0.02;

/**
 * Builds visual lines from horizontal fragments: fragments on the same baseline that are close
 * together (or a list marker followed by its text) become one line.
 */
export function buildLines(fragments: Fragment[]): { lines: Line[]; rotated: Fragment[] } {
  const horizontal = fragments.filter(isHorizontal);
  const rotated = fragments.filter((f) => !isHorizontal(f));
  const sorted = [...horizontal].sort((a, b) => a.baseline - b.baseline || a.bbox[0] - b.bbox[0]);
  const used = new Set<Fragment>();
  const lines: Line[] = [];
  // Fragment ids follow the PDF's text order: `b` continues `a`'s line when no text of another
  // line comes between them (the end of a paragraph at the top of the next column doesn't).
  const byId = new Map(horizontal.map((f) => [f.id, f]));
  const continues = (a: Fragment, b: Fragment) => {
    if (b.id <= a.id) return false;
    for (let id = a.id + 1; id < b.id; id++) {
      const f = byId.get(id);
      if (f && Math.abs(f.baseline - a.baseline) > Math.max(1, 0.25 * f.size)) return false;
    }
    return true;
  };
  for (const f of sorted) {
    if (used.has(f)) continue;
    used.add(f);
    const group = [f];
    let last = f;
    // Extend to the right with fragments on the same baseline.
    for (;;) {
      let next: Fragment | null = null;
      for (const g of sorted) {
        if (used.has(g)) continue;
        if (Math.abs(g.baseline - last.baseline) > Math.max(1, 0.25 * Math.min(g.size, last.size))) continue;
        if (g.bbox[0] < last.bbox[2] - 1) continue;
        if (!next || g.bbox[0] < next.bbox[0]) next = g;
      }
      if (!next) break;
      // Tagged text of two block elements (two table cells, two columns) stays apart; a list label
      // joins its item.
      const ta = fragTag(last);
      const tb = fragTag(next);
      if (ta?.block && tb?.block && ta.id !== tb.id && !ta.label) break;
      // Words of one block element on one baseline, in text order, are one line however loosely
      // justified (wide gaps inside it become tabs later).
      const sameBlock = !!ta?.block && ta.id === tb?.id && continues(last, next);
      const gap = next.bbox[0] - last.bbox[2];
      const size = Math.max(next.size, last.size);
      const markerJoin = group.length === 1 && MARKER_RE.test(fragText(last)) && gap < 5 * size;
      if (gap > 0.8 * size && !markerJoin && !sameBlock) break;
      used.add(next);
      group.push(next);
      last = next;
    }
    lines.push(makeLine(lines.length, group));
  }
  return { lines, rotated };
}

const fragTag = (f: Fragment) => dominantTag(f.spans.flatMap((s) => s.chars));

function makeLine(id: number, group: Fragment[]): Line {
  let bbox = group[0]!.bbox;
  const chars: StyledChar[] = [];
  for (const g of group) {
    bbox = union(bbox, g.bbox);
    const next = toChars(g);
    const prev = chars[chars.length - 1];
    const first = next[0];
    if (prev && first && prev.c.trim() && first.c.trim() && first.x0 - prev.x1 > 0.15 * Math.min(prev.size, first.size)) {
      // Separate text objects: the gap reads as a space.
      chars.push({ ...prev, c: " ", x0: prev.x1, x1: first.x0, ox: prev.x1, underline: prev.underline && first.underline });
    }
    chars.push(...next);
  }
  // A bullet drawn apart from its text reads as "bullet, space, text".
  const firstInk = chars.findIndex((c) => c.c.trim());
  const b = chars[firstInk];
  const after = chars[firstInk + 1];
  // Symbol fonts (Wingdings, Symbol) put their bullets in the private use area U+F000-F0FF.
  if (b && after && (isBulletChar(b.c) || isSymbolBullet(b.c)) && after.c.trim() && after.x0 - b.x1 > 0.1 * Math.min(b.size, after.size)) {
    chars.splice(firstInk + 1, 0, { ...b, c: " ", x0: b.x1, x1: after.x0, ox: b.x1 });
  }
  // The line's size: the largest one with a fair share of its characters (in maths, the
  // small script characters can outnumber the main ones).
  const counts = new Map<number, number>();
  let ink = 0;
  for (const c of chars) {
    if (!c.c.trim()) continue;
    ink++;
    const k = Math.round(c.size * 10) / 10;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  let size = group[0]!.size;
  let best = -1;
  for (const [s, n] of counts) if (n > best) [size, best] = [s, n];
  for (const [s, n] of counts) if (s > size + 0.3 && n >= Math.max(1, ink * 0.15)) size = s;
  // Baseline of the characters at that size.
  const atSize = chars.filter((c) => c.c.trim() && Math.abs(c.size - size) < 0.2);
  const bl = new Map<number, number>();
  for (const c of atSize) {
    const k = Math.round(c.oy * 4) / 4;
    bl.set(k, (bl.get(k) ?? 0) + 1);
  }
  let baseline = group[0]!.baseline;
  let bn = -1;
  for (const [b, n] of bl) if (n > bn) [baseline, bn] = [b, n];
  return { id, bbox, baseline, size, chars, dir: [1, 0] };
}

/**
 * Interleaves two lines' characters by position without reordering either line: a ligature's
 * zero-width second letter can sit a hair right of the next glyph ("fl" + "o" must not read "folw").
 * With `spaces`, a word-sized gap where the two lines meet reads as a space (when `spaces` says
 * so for the two characters on either side).
 */
export function mergeChars(
  a: StyledChar[],
  b: StyledChar[],
  spaces: boolean | ((prev: StyledChar, next: StyledChar) => boolean) = false,
  maxGap = 0.8,
): StyledChar[] {
  const out: StyledChar[] = [];
  let i = 0;
  let j = 0;
  let prevFromA: boolean | null = null;
  while (i < a.length || j < b.length) {
    const fromA = j >= b.length || (i < a.length && a[i]!.x0 <= b[j]!.x0);
    const next = fromA ? a[i++]! : b[j++]!;
    const prev = out[out.length - 1];
    if (spaces && prev && prevFromA !== null && prevFromA !== fromA && prev.c.trim() && next.c.trim()) {
      const size = Math.min(prev.size, next.size);
      const gap = next.x0 - prev.x1;
      if (gap > 0.15 * size && gap <= maxGap * size && (spaces === true || spaces(prev, next))) {
        const { math: _m, footnote: _f, footnoteRest: _r, ...plain } = prev;
        out.push({ ...plain, c: " ", x0: prev.x1, x1: next.x0, ox: prev.x1 });
      }
    }
    out.push(next);
    prevFromA = fromA;
  }
  return out;
}

/** Vertical overlap ratio of two lines relative to the shorter one. */
export function verticalOverlap(a: Line, b: Line): number {
  const o = overlap1(a.bbox[1], a.bbox[3], b.bbox[1], b.bbox[3]);
  return o / Math.max(0.1, Math.min(a.bbox[3] - a.bbox[1], b.bbox[3] - b.bbox[1]));
}
