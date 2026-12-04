import type { Inline } from "../doc.ts";
import { mapFont, type Metrics } from "./fonts.ts";
import type { StyledChar } from "./lines.ts";

/**
 * Word wraps greedily; PDFs (TeX especially) often don't. This finds a small change to a paragraph's
 * width and letter spacing that makes greedy wrapping reproduce the PDF's line breaks, so the text
 * stays reflowable but lays out like the original.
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
  metrics: Metrics;
  /** Whether the paragraph joined lines with a soft hyphen after line i. */
  softHyphenAfter: boolean[];
}

export interface FitResult {
  /** Extra width to give the paragraph (reduce right indent by this). */
  widen: number;
  /** Extra letter spacing for every run. */
  spacing: number;
}

function advance(c: StyledChar, metrics: Metrics, next: StyledChar | undefined): number {
  const m = mapFont(c.font);
  if (m.metrics) {
    const w = metrics.advance(m.metrics, m.bold, m.italic, c.c);
    if (w !== null) return w * c.size;
  }
  // Same font in Word as in the PDF: its own advance is right.
  if (next && next.oy === c.oy && next.ox > c.ox && next.ox - c.ox < c.size * 1.5) return next.ox - c.ox;
  return c.x1 - c.x0;
}

function tokens(input: FitInput): Token[] {
  const out: Token[] = [];
  input.lines.forEach((all, li) => {
    let cur: Token | null = null;
    // A line ending in a soft hyphen: the hyphen only shows when Word breaks there.
    const chars = input.softHyphenAfter[li] ? all.slice(0, -1) : all;
    chars.forEach((c, k) => {
      const w = advance(c, input.metrics, chars[k + 1]) + (input.spacing.get(c) ?? 0);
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
    } else if (li < input.lines.length - 1 && last.space === 0) {
      // Lines are joined with a space of the last character's style.
      const sp = chars[chars.length - 1];
      if (sp) {
        const m = mapFont(sp.font);
        const w = m.metrics ? (input.metrics.advance(m.metrics, m.bold, m.italic, " ") ?? 0.25) * sp.size : sp.size * 0.25;
        last.space = w;
        last.spaceChars = 1;
      }
    }
  });
  return out;
}

/** Greedy wrap; returns the token index each line starts at. */
function wrap(tokens: Token[], first: number, rest: number, delta: number): number[] {
  const starts = [0];
  let width = 0;
  let avail = first;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const w = t.width + delta * t.chars;
    const prev = tokens[i - 1];
    // Joined to the previous token without a space (soft hyphen join).
    const glued = i > 0 && prev!.space === 0 && prev!.hyphen > 0;
    const gap = i === starts[starts.length - 1] ? 0 : glued ? 0 : prev!.space + delta * prev!.spaceChars;
    const need = width + gap + w + (t.hyphen > 0 ? t.hyphen : 0);
    if (i > starts[starts.length - 1]! && need > avail + 0.01) {
      starts.push(i);
      width = w;
      avail = rest;
      if (starts.length > tokens.length + 1) break;
    } else {
      width += gap + w;
    }
  }
  return starts;
}

export function fitLineBreaks(input: FitInput): FitResult | null {
  const toks = tokens(input);
  if (toks.length === 0) return null;
  const target: number[] = [];
  toks.forEach((t, i) => {
    if (i === 0 || t.line !== toks[i - 1]!.line) target.push(i);
  });
  const same = (s: number[]) => s.length === target.length && s.every((v, i) => v === target[i]);
  if (same(wrap(toks, input.firstWidth, input.restWidth, 0))) return { widen: 0, spacing: 0 };
  // Width first (invisible for ragged text), then letter spacing in Word's 1/20 pt steps.
  for (const spacing of [0, 0.05, -0.05, 0.1, -0.1, 0.15, -0.15, 0.2, -0.2, 0.3, -0.3]) {
    const valid: number[] = [];
    for (let widen = -2; widen <= 2.001; widen += 0.1) {
      if (same(wrap(toks, input.firstWidth + widen, input.restWidth + widen, spacing))) valid.push(widen);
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
      return { widen: Math.round(mid * 20) / 20, spacing };
    }
  }
  return null;
}

/** Adds letter spacing to every text run of a paragraph. */
export function addSpacing(inlines: Inline[], delta: number): void {
  for (const i of inlines) {
    if (i.type === "text" || i.type === "tab" || i.type === "softHyphen") {
      if (i.type === "text") i.style = { ...i.style, charSpacing: Math.round((i.style.charSpacing + delta) * 20) / 20 };
    } else if (i.type === "link") addSpacing(i.children, delta);
  }
}

