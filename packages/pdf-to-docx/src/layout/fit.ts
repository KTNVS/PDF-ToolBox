import type { Inline } from "../doc.ts";
import { charAdvance, mapFont, sizeRatio, wordAdvance, wordSize, type Metrics } from "./fonts.ts";
import type { StyledChar } from "./lines.ts";

/**
 * Word wraps greedily; PDFs (TeX especially) often don't. This finds a small change to a paragraph's
 * width and letter spacing (for the whole paragraph, or else line by line) that makes greedy
 * wrapping reproduce the PDF's line breaks, so the text stays reflowable but lays out like the
 * original. Widths are Word's: its fonts at its half-point sizes.
 */

interface Token {
  /** Width of the word itself. */
  width: number;
  /** Width of the space that follows it (0 at a soft hyphen or line end). */
  space: number;
  chars: number;
  spaceChars: number;
  /** A soft-hyphen break: the word continues on the next line with a hyphen. */
  hyphen: number;
  /** Index of the original line this token starts on. */
  line: number;
}

export interface FitInput {
  /** Trimmed characters of each original line (marker removed). */
  lines: StyledChar[][];
  /** Letter spacing chosen for each character's run. */
  spacing: Map<StyledChar, number>;
  /** Available text width per line, without adjustments. */
  firstWidth: number;
  restWidth: number;
  /**
   * Lines set beside a float, by line: a left float takes `shift` off the line's width (the
   * paragraph's width still changes it); a right float caps the width at `cut` less than usual
   * (the float's edge stays put however the paragraph is widened).
   */
  narrow?: ({ shift: number; cut: number } | null)[];
  metrics: Metrics;
  /** Whether the paragraph joined lines with a soft hyphen after line i. */
  softHyphenAfter: boolean[];
  /** Whether a space joins line i to the next (none after a hard hyphen, a slash or CJK text). */
  spaceAfter: boolean[];
  /**
   * Justified text: Word 2013+ (compatibility mode 15) squeezes a line's spaces when that fits one
   * more word, by up to 20% (LibreOffice, which copies it, by 25%).
   */
  justified: boolean;
  /**
   * Unstretched word space of justified text, as a fraction of the font size. The PDF's own spaces
   * are stretched or squeezed, so fonts measured from the PDF use this instead.
   */
  naturalSpace: number | null;
  /**
   * How far from its advances a renderer may set the text, either way, as a fraction (0 by
   * default). Line breaks must then hold for widths that much narrower or wider too.
   */
  slack?: number;
}

export interface FitResult {
  /** Extra width to give the paragraph (reduce right indent by this). */
  widen: number;
  /** Extra letter spacing for the runs of each original line. */
  spacing: number[];
}

function advance(c: StyledChar, metrics: Metrics, next: StyledChar | undefined): number {
  const w = charAdvance(mapFont(c.font), metrics, c);
  if (w !== null) return w * wordSize(c.size);
  // Same font in Word as in the PDF: its own advance, scaled to Word's size, is right.
  const scale = sizeRatio(c.size);
  if (next && next.oy === c.oy && next.ox > c.ox && next.ox - c.ox < c.size * 1.5) return (next.ox - c.ox) * scale;
  return (c.x1 - c.x0) * scale;
}

/** A space's width in Word: the font's own space, or the natural one when measured from the PDF. */
function spaceAdvance(c: StyledChar, input: FitInput): number | null {
  if (wordAdvance(mapFont(c.font), input.metrics, " ") !== null || !input.naturalSpace) return null;
  return input.naturalSpace * wordSize(c.size);
}

function tokens(input: FitInput): Token[] {
  const out: Token[] = [];
  input.lines.forEach((all, li) => {
    let cur: Token | null = null;
    // A line ending in a soft hyphen: the hyphen only shows when Word breaks there.
    const chars = input.softHyphenAfter[li] ? all.slice(0, -1) : all;
    chars.forEach((c, k) => {
      const w = ((c.c === " " ? spaceAdvance(c, input) : null) ?? advance(c, input.metrics, chars[k + 1])) + (input.spacing.get(c) ?? 0);
      if (c.c === " ") {
        if (cur) {
          cur.space += w;
          cur.spaceChars++;
        }
        return;
      }
      if (!cur || cur.space > 0) {
        cur = { width: 0, space: 0, chars: 0, spaceChars: 0, hyphen: 0, line: li };
        out.push(cur);
      }
      cur.width += w;
      cur.chars++;
    });
    const last = out[out.length - 1];
    if (!last) return;
    if (input.softHyphenAfter[li]) {
      // The hyphen is dropped when joined; breaking here shows it again.
      const hyphen = all[all.length - 1];
      if (hyphen) last.hyphen = advance(hyphen, input.metrics, undefined);
    } else if (input.spaceAfter[li] && last.space === 0) {
      // Lines are joined with a space of the last character's style.
      const sp = chars[chars.length - 1];
      if (sp) {
        const w = spaceAdvance(sp, input) ?? (wordAdvance(mapFont(sp.font), input.metrics, " ") ?? 0.25) * wordSize(sp.size);
        last.space = w;
        last.spaceChars = 1;
      }
    }
  });
  return out;
}

/**
 * Greedy wrap; returns the token index each line starts at. `delta` is the extra letter spacing
 * of each original line; spaces may be squeezed to `shrink` times their width to fit a word.
 */
function wrap(tokens: Token[], width: (line: number) => number, delta: (line: number) => number, shrink: number): number[] {
  const starts = [0];
  let words = 0;
  let spaces = 0;
  let avail = width(0);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const w = t.width + delta(t.line) * t.chars;
    const prev = tokens[i - 1];
    // Joined to the previous token without a space (soft hyphen join).
    const glued = i > 0 && prev!.space === 0 && prev!.hyphen > 0;
    const gap = i === starts[starts.length - 1] ? 0 : glued ? 0 : prev!.space + delta(prev!.line) * prev!.spaceChars;
    const need = words + w + shrink * (spaces + gap) + (t.hyphen > 0 ? t.hyphen : 0);
    if (i > starts[starts.length - 1]! && need > avail + 0.01) {
      starts.push(i);
      words = w;
      spaces = 0;
      avail = width(starts.length - 1);
      if (starts.length > tokens.length + 1) break;
    } else {
      words += w;
      spaces += gap;
    }
  }
  return starts;
}

/** Room for Word's line `k` of the paragraph widened by `widen`. */
function widthAt(input: FitInput, k: number, widen: number): number {
  const base = k === 0 ? input.firstWidth : input.restWidth;
  const n = input.narrow?.[k];
  return n ? Math.min(base + widen - n.shift, base - n.cut) : base + widen;
}

const equal = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Letter spacing steps in Word's 1/20 pt, nearest zero first. */
const STEPS = [0, 0.05, -0.05, 0.1, -0.1, 0.15, -0.15, 0.2, -0.2, 0.25, -0.25, 0.3, -0.3];

/** Room a width keeps from the nearest one that breaks differently: renderers round text widths their own way. */
const EDGE = 0.5;

export function fitLineBreaks(input: FitInput): FitResult | null {
  const toks = tokens(input);
  if (toks.length === 0) return null;
  const target: number[] = [];
  toks.forEach((t, i) => {
    if (i === 0 || t.line !== toks[i - 1]!.line) target.push(i);
  });
  // Justified: a choice must hold for both squeeze limits; failing that, for Word's alone.
  for (const shrinks of input.justified ? [[0.8, 0.75], [0.8]] : [[1]]) {
    const fit = fitWith(input, toks, target, shrinks);
    if (fit) return fit;
  }
  return null;
}

function fitWith(input: FitInput, toks: Token[], target: number[], shrinks: number[]): FitResult | null {
  const uniform = (d: number) => input.lines.map(() => d);
  const scales = input.slack ? [1 - input.slack, 1, 1 + input.slack] : [1];
  const fits = (widen: number, delta: (line: number) => number) =>
    shrinks.every((k) => scales.every((s) => equal(wrap(toks, (line) => widthAt(input, line, widen) * s, delta, k), target)));
  const asIs = fits(0, () => 0);
  // Already breaking as in the PDF: leave it, if ragged text has room to spare both ways (a
  // justified paragraph's width shows, so it stays).
  if (asIs && (input.justified || [-EDGE, EDGE].every((w) => fits(w, () => 0)))) return { widen: 0, spacing: uniform(0) };
  // Width first (invisible for ragged text), then letter spacing in Word's 1/20 pt steps.
  for (const spacing of STEPS) {
    const valid: number[] = [];
    for (let widen = -2; widen <= 2.001; widen += 0.1) {
      if (fits(widen, () => spacing)) valid.push(widen);
    }
    if (valid.length > 0) {
      // The middle of the widest valid range is the most robust against renderer rounding.
      let bestStart = 0;
      let bestLen = 0;
      let start = 0;
      for (let i = 1; i <= valid.length; i++) {
        if (i === valid.length || valid[i]! - valid[i - 1]! > 0.11) {
          if (i - start > bestLen) [bestStart, bestLen] = [start, i - start];
          start = i;
        }
      }
      const mid = valid[bestStart + Math.floor((bestLen - 1) / 2)]!;
      const whole: FitResult = { widen: Math.round(mid * 20) / 20, spacing: uniform(spacing) };
      // Slides keep one spacing for the paragraph: per-line spacing moves text against the
      // equation pictures placed over its blanks.
      if (spacing === 0 || input.slack) return whole;
      // Letter spacing for every line, set to suit one loose or tight line, can leave another
      // line with no room to spare (05-graphics p3: +0.15 pt to keep one word off a loose line
      // squeezed the next to its limit). Spacing just the lines that need it may cost less.
      const perLine = fitPerLine(input, toks, target, shrinks);
      const cost = (r: FitResult) => r.spacing.reduce((a, d) => a + Math.abs(d), 0);
      return perLine && cost(perLine) < cost(whole) ? perLine : whole;
    }
  }
  return fitPerLine(input, toks, target, shrinks);
}

/**
 * TeX breaks lines for the whole paragraph, so one line can be loose (Word would pull the next
 * word up) while another is squeezed (Word would push its last word down): no single setting
 * fits both. Letter spacing belongs to runs, so each line gets its own, the value nearest zero
 * that keeps the line's words and leaves the next line's first word off it. Lines are solved
 * last to first, since that word carries the next line's spacing.
 */
function fitPerLine(input: FitInput, toks: Token[], target: number[], shrinks: number[]): FitResult | null {
  // Prefer a choice that still holds with the line a little narrower or wider (renderer rounding).
  const MARGIN = 0.3;
  let best: FitResult | null = null;
  let bestCost = Infinity;
  for (const widen of [0, 0.5, -0.5, 1, -1, 1.5, -1.5, 2, -2]) {
    const s = input.lines.map(() => 0);
    let cost = 0;
    let ok = true;
    for (let k = target.length - 1; k >= 0 && ok; k--) {
      const a = target[k]!;
      const b = target[k + 1];
      const line = toks[a]!.line;
      const avail = widthAt(input, k, widen);
      const slice = toks.slice(a, b === undefined ? toks.length : b + 1);
      const want = b === undefined ? [0] : [0, b - a];
      const works = (d: number, m: number) => {
        s[line] = d;
        const at = (w: number) => shrinks.every((sh) => equal(wrap(slice, () => w, (l) => s[l]!, sh), want));
        return at(avail * (1 - (input.slack ?? 0)) - m) && at(avail * (1 + (input.slack ?? 0)) + m);
      };
      const d = STEPS.find((x) => works(x, MARGIN)) ?? STEPS.find((x) => works(x, 0));
      if (d === undefined) ok = false;
      else {
        s[line] = d;
        cost += Math.abs(d);
      }
    }
    if (ok && cost < bestCost - 1e-9) {
      best = { widen, spacing: s };
      bestCost = cost;
    }
  }
  return best;
}

/** Adds letter spacing to every text run in `inlines` (a paragraph, or one line of it). */
export function addSpacing(inlines: Inline[], delta: number): void {
  for (const i of inlines) {
    if (i.type === "text" || i.type === "tab" || i.type === "softHyphen") {
      if (i.type === "text") i.style = { ...i.style, charSpacing: Math.round((i.style.charSpacing + delta) * 20) / 20 };
    } else if (i.type === "link") addSpacing(i.children, delta);
  }
}

