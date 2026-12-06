import type { Inline, RunStyle } from "../doc.ts";
import type { LinkItem } from "../model.ts";
import { charAdvance, mapFont, sizeRatio, wordSize, type Metrics } from "./fonts.ts";
import type { StyledChar } from "./lines.ts";

export interface RunOptions {
  metrics: Metrics;
  /** Baseline the characters sit on; chars off it are raised or lowered. */
  baseline: number;
  /** Justified text stretches spaces, so their PDF width is replaced by `naturalSpace`. */
  justified: boolean;
  /** Unstretched word space as a fraction of the font size, when known. */
  naturalSpace?: number | null;
  /** Receives the letter spacing given to each character. */
  spacingOut?: Map<StyledChar, number>;
  /** Font for characters a symbol font can't show. */
  fallbackFont: string;
  /** Internal link targets: page index to bookmark name. */
  pageAnchor: (page: number) => string | null;
  /** Digits of the page number or page count in a running header or footer: they become fields. */
  fields?: ReadonlyMap<StyledChar, "PAGE" | "NUMPAGES">;
}

const isPua = (c: string) => {
  const cp = c.codePointAt(0)!;
  return cp >= 0xe000 && cp <= 0xf8ff;
};

export function styleOf(c: StyledChar, baseline: number, fallbackFont: string): RunStyle {
  const m = mapFont(c.font);
  const family = m.symbol && !isPua(c.c) && !SYMBOL_PUA[c.c] ? fallbackFont : m.family;
  const shift = baseline - c.oy;
  const style: RunStyle = {
    font: family,
    size: wordSize(c.size),
    bold: m.bold,
    italic: m.italic,
    underline: c.underline ? "single" : "none",
    strike: c.strike,
    color: c.color,
    shading: c.shading,
    vertAlign: "baseline",
    charSpacing: 0,
    position: Math.abs(shift) > Math.max(0.6, c.size * 0.1) ? Math.round(shift * 2) / 2 : 0,
    smallCaps: c.smallCaps ?? false,
    scale: 100,
    rtl: isRtl(c.c),
  };
  if (c.font.kerned && !m.embedded && !m.substitute && !m.symbol && family === m.family) style.kern = true;
  return style;
}

const RTL_RE = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
export const isRtl = (c: string) => RTL_RE.test(c);
const isLtrStrong = (c: string) => /[\p{L}\p{N}]/u.test(c) && !isRtl(c);

/** True when a line is mostly right-to-left script. */
export function isRtlText(chars: { c: string }[]): boolean {
  let rtl = 0;
  let ltr = 0;
  for (const ch of chars) {
    if (isRtl(ch.c)) rtl++;
    else if (/\p{L}/u.test(ch.c)) ltr++;
  }
  return rtl > ltr;
}

/**
 * mupdf returns right-to-left text in logical order, except that punctuation ending the
 * sentence (drawn leftmost) comes first. Moves such leading neutrals to the end.
 */
export function logicalOrder<T extends { c: string; x0: number }>(chars: T[]): T[] {
  let k = 0;
  while (k < chars.length && !isRtl(chars[k]!.c) && !isLtrStrong(chars[k]!.c)) k++;
  if (k === 0 || k >= chars.length) return chars;
  const lead = chars.slice(0, k);
  const firstStrong = chars[k]!;
  // Only when they sit visually after (left of) the text that follows them.
  if (lead.every((c) => c.x0 < firstStrong.x0)) return [...chars.slice(k), ...lead];
  return chars;
}

/** Characters a symbol font draws at a private-use code point (Word's convention for Symbol/Wingdings). */
export const SYMBOL_PUA: Record<string, string> = { "•": "", "·": "" };

const styleKey = (s: RunStyle) =>
  `${s.font}|${s.size}|${s.bold}|${s.italic}|${s.underline}|${s.strike}|${s.color}|${s.shading}|${s.position}|${s.rtl}|${s.smallCaps}|${s.kern}`;

/** Average extra spacing per character that makes the substitute font as wide as the PDF text. */
function spacingCorrection(chars: StyledChar[], next: StyledChar | null, opts: RunOptions): number {
  const m = mapFont(chars[0]!.font);
  let pdf = 0;
  let sub = 0;
  let n = 0;
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    const after = i + 1 < chars.length ? chars[i + 1]! : next;
    const isSpace = c.c === " ";
    if (isSpace && opts.justified && !opts.naturalSpace) continue;
    // Pen advance in the PDF; the last char of a line uses its glyph box.
    let adv = after && after.oy === c.oy && after.ox > c.ox ? after.ox - c.ox : c.x1 - c.x0;
    if (adv > c.size * 1.5) adv = c.x1 - c.x0;
    if (isSpace && opts.justified && opts.naturalSpace) adv = opts.naturalSpace * c.size;
    // Word's width: the substitute's metrics, or (same font) the PDF's advance at Word's size.
    const known = charAdvance(m, opts.metrics, c);
    // A character the metrics don't cover (a dash or € missing from them) is left out of the
    // comparison; it still takes the spacing, so it still counts.
    if (known === null && (m.metrics || m.embedded)) {
      n++;
      continue;
    }
    pdf += adv;
    sub += known !== null ? known * wordSize(c.size) : adv * sizeRatio(c.size);
    n++;
  }
  if (n < 2 || pdf === 0) return 0;
  const delta = (pdf - sub) / n;
  const size = chars[0]!.size;
  return Math.max(-0.12 * size, Math.min(0.3 * size, delta));
}

/** Builds runs for a sequence of characters that flows without tabs. */
export function charsToInlines(chars: StyledChar[], opts: RunOptions, next: StyledChar | null = null): Inline[] {
  // Footnote marks become references and page numbers fields; the rest is ordinary runs.
  const fields = opts.fields;
  if (chars.some((c) => c.footnote || c.footnoteRest || fields?.has(c))) {
    const out: Inline[] = [];
    let run: StyledChar[] = [];
    const flush = (after: StyledChar | null) => {
      if (run.length) out.push(...charsToInlines(run, { ...opts, fields: undefined }, after));
      run = [];
    };
    for (let k = 0; k < chars.length; k++) {
      const c = chars[k]!;
      const code = fields?.get(c);
      if (code) {
        let j = k + 1;
        while (j < chars.length && fields!.get(chars[j]!) === code) j++;
        flush(c);
        const placeholder = chars.slice(k, j).map((x) => x.c).join("");
        out.push({ type: "field", code, placeholder, style: { ...styleOf(c, opts.baseline, opts.fallbackFont), charSpacing: 0 } });
        k = j - 1;
      } else if (c.footnoteRest) continue;
      else if (c.footnote) {
        flush(c);
        // Writers make the mark superscript, which shrinks it: it keeps the size of the text it follows.
        const size = markBaseSize(chars, k, opts.baseline) ?? c.size / 0.7;
        const style = styleOf(c, opts.baseline, opts.fallbackFont);
        out.push({ type: "footnoteRef", id: c.footnote.id, mark: c.footnote.mark, style: { ...style, size: Math.max(style.size, wordSize(size)), position: 0 } });
      } else run.push(c);
    }
    flush(next);
    return out;
  }
  const out: Inline[] = [];
  let i = 0;
  while (i < chars.length) {
    const style = styleOf(chars[i]!, opts.baseline, opts.fallbackFont);
    const key = styleKey(style);
    const link = chars[i]!.link;
    let j = i + 1;
    while (j < chars.length && chars[j]!.link === link && styleKey(styleOf(chars[j]!, opts.baseline, opts.fallbackFont)) === key) j++;
    const group = chars.slice(i, j);
    style.charSpacing = Math.round(spacingCorrection(group, j < chars.length ? chars[j]! : next, opts) * 20) / 20;
    if (opts.spacingOut) for (const c of group) opts.spacingOut.set(c, style.charSpacing);
    const symbol = mapFont(group[0]!.font).family === "Symbol";
    const text = group.map((c) => (symbol && SYMBOL_PUA[c.c] ? SYMBOL_PUA[c.c] : c.c)).join("");
    const run: Inline = { type: "text", text, style };
    const prev = out[out.length - 1];
    if (link && prev && prev.type === "link" && (link.uri ? prev.uri === link.uri : !prev.uri && prev.anchor === anchorFor(link, opts))) {
      prev.children.push(run);
    } else if (link) {
      out.push({ type: "link", uri: link.uri, anchor: anchorFor(link, opts), children: [run] });
    } else {
      out.push(run);
    }
    i = j;
  }
  return out;
}

/** Size of the unraised text next to a raised mark at `k` (the word before it, else the one after). */
function markBaseSize(chars: StyledChar[], k: number, baseline: number): number | null {
  const onBase = (c: StyledChar | undefined) => !!c && !c.footnote && !c.footnoteRest && c.c.trim() !== "" && Math.abs(baseline - c.oy) <= Math.max(0.6, c.size * 0.1);
  for (let i = k - 1; i >= 0; i--) if (onBase(chars[i])) return chars[i]!.size;
  for (let i = k + 1; i < chars.length; i++) if (onBase(chars[i])) return chars[i]!.size;
  return null;
}

function anchorFor(link: LinkItem, opts: RunOptions): string | null {
  return link.uri ? null : link.page !== null ? opts.pageAnchor(link.page) : null;
}
