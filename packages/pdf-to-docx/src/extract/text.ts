import type { Font, Page } from "mupdf";
import type { Char, FontInfo, Fragment, Point, Rect, Span } from "../model.ts";
import { rgbHex } from "./color.ts";
import { glyphKey, type FontLibrary, type GlyphHit } from "./fonts.ts";
import { remapTexChar, texKind } from "./texfonts.ts";

const BOLD_NAME = /bold|black|heavy|semibold|demi|extrab|ultrab|[,-]b$|cmbx|cmb\d|-bd/i;
const ITALIC_NAME = /italic|oblique|[,-]it$|-ital|cmti|cmmi|cmsl|[,-]i$|-obl/i;
const MONO_NAME = /mono|courier|consol|cmtt|typewriter|menlo|inconsolata/i;
const SERIF_NAME = /times|roman|serif|georgia|garamond|cambria|book|palat|cmr|cmmi|cmti|cmbx|nimbusrom|minion|caslon|baskerville/i;

/** Per-document state for text extraction. */
export interface TextContext {
  /** Font info by font name (with subset prefix). */
  fonts: Map<string, FontInfo>;
  /** Collects glyphs for font embedding; null when fonts aren't embedded. */
  library: FontLibrary | null;
}

function fontInfo(font: Font, ctx: TextContext): FontInfo {
  const raw = font.getName();
  let info = ctx.fonts.get(raw);
  if (!info) {
    const name = raw.replace(/^[A-Z]{6}\+/, "");
    info = {
      name,
      bold: font.isBold() || BOLD_NAME.test(name),
      italic: font.isItalic() || ITALIC_NAME.test(name),
      mono: font.isMono() || MONO_NAME.test(name),
      serif: font.isSerif() || (SERIF_NAME.test(name) && !/sans/i.test(name)),
      tex: texKind(name),
      embed: ctx.library?.program(raw) ?? null,
    };
    ctx.fonts.set(raw, info);
  }
  return info;
}

/** Fonts whose lowercase letters are small capitals (TeX's cmcsc, "…-SC" families). */
const SMALL_CAPS_NAME = /cmcsc|cmtcsc|lmromancaps|smallcaps|[a-z]SC$|[-_]SC\b/;

type StyledLetters = Char[];

/** How a lowercase letter was drawn, when not with the font's own glyph for it. */
interface AltGlyph {
  /** Drawn with the capital's glyph (synthesised small caps, usually at a smaller size). */
  synth: boolean;
  /** Advances of the drawn glyph and of the font's lowercase letter. */
  drawn: number;
  lower: number;
}

/**
 * Marks small capitals. The text of a small-caps word is lowercase; the glyphs aren't: a font's own
 * small capitals (OpenType smcp, wider than its lowercase letters) or the capitals drawn smaller.
 */
function markSmallCaps(spans: Span[], alt: Map<Char, AltGlyph>, size: number): void {
  for (const s of spans) {
    const chars = s.chars;
    // Words whose lowercase letters all have other glyphs; one clearly small-caps word (some,
    // like "caps", are barely wider than lowercase) settles it for the rest of the run.
    const words: StyledLetters[] = [];
    let sure = false;
    for (let i = 0; i < chars.length; ) {
      if (!/\p{L}/u.test(chars[i]!.c)) {
        i++;
        continue;
      }
      let j = i;
      while (j < chars.length && /\p{L}/u.test(chars[j]!.c)) j++;
      const lower = chars.slice(i, j).filter((c) => /\p{Ll}/u.test(c.c));
      const info = lower.map((c) => alt.get(c));
      if (lower.length > 0 && info.every((a) => a)) {
        words.push(lower);
        const drawn = info.reduce((n, a) => n + a!.drawn, 0);
        const plain = info.reduce((n, a) => n + a!.lower, 0);
        if (info.every((a) => a!.synth) || drawn > plain * 1.1) sure = true;
      }
      i = j;
    }
    if (sure) for (const w of words) for (const c of w) c.smallCaps = true;
    // Synthesised small capitals are drawn smaller; Word scales them itself.
    if (s.size < size * 0.95 && s.chars.some((c) => c.smallCaps) && s.chars.every((c) => c.smallCaps || !/\p{Ll}/u.test(c.c))) s.size = size;
  }
}

/** The glyph drawn at a character's origin: the only one there, or the one with the same Unicode. */
function glyphAt(glyphs: Map<string, GlyphHit[]>, font: string, origin: Point, cp: number): GlyphHit | null {
  const hits = glyphs.get(glyphKey(font, origin[0], origin[1]));
  if (!hits) return null;
  if (hits.length === 1) return hits[0]!;
  return hits.find((h) => h.uni === cp) ?? null;
}

function quadBox(q: number[]): [number, number, number, number] {
  const xs = [q[0]!, q[2]!, q[4]!, q[6]!];
  const ys = [q[1]!, q[3]!, q[5]!, q[7]!];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function unionRect(a: Rect, b: Rect): Rect {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

function dominant<T>(items: [T, number][]): T {
  const totals = new Map<T, number>();
  let best = items[0]![0];
  let bestCount = -1;
  for (const [key, weight] of items) {
    const total = (totals.get(key) ?? 0) + weight;
    totals.set(key, total);
    if (total > bestCount) {
      best = key;
      bestCount = total;
    }
  }
  return best;
}

/**
 * Reads text from the page's structured text.
 * `invisibleOrigins` holds rounded glyph origins ("x,y") of text drawn invisibly (render mode 3);
 * `glyphs` the visible glyphs, which tell the font library which glyph drew each character.
 */
export function extractText(page: Page, offset: Point, invisibleOrigins: Set<string>, glyphs: Map<string, GlyphHit[]>, ctx: TextContext): Fragment[] {
  const [dx, dy] = offset;
  const fragments: Fragment[] = [];
  let spans: Span[] = [];
  let lineBox: Rect | null = null;
  let lineDir: Point = [1, 0];
  let span: Span | null = null;
  let invisibleChars = 0;
  let totalChars = 0;
  /** Lowercase letters drawn with another glyph than the font's own (small capitals). */
  const alt = new Map<Char, AltGlyph>();
  /** TeX's \not: a zero-width slash drawn just before the symbol it negates. */
  let pendingNot: { ch: Char; info: FontInfo; size: number; hex: string } | null = null;

  const add = (ch: Char, info: FontInfo, size: number, hex: string) => {
    const s = span as Span | null;
    if (s && s.font === info && Math.abs(s.size - size) < 0.01 && s.color === hex) {
      s.chars.push(ch);
      s.bbox = unionRect(s.bbox, [ch.x0, ch.y0, ch.x1, ch.y1]);
      return;
    }
    span = { chars: [ch], font: info, size, color: hex, bbox: [ch.x0, ch.y0, ch.x1, ch.y1] };
    spans.push(span);
  };
  const flushNot = () => {
    if (pendingNot) add(pendingNot.ch, pendingNot.info, pendingNot.size, pendingNot.hex);
    pendingNot = null;
  };

  // Unknown glyphs come back as their character code, which TeX fonts let us decode.
  const stext = page.toStructuredText("preserve-whitespace,use-cid-for-unknown-unicode");
  try {
    stext.walk({
      beginLine(bbox, _wmode, direction) {
        spans = [];
        span = null;
        pendingNot = null;
        invisibleChars = 0;
        totalChars = 0;
        lineBox = [bbox[0] - dx, bbox[1] - dy, bbox[2] - dx, bbox[3] - dy];
        lineDir = [direction[0], direction[1]];
      },
      onChar(c, origin, font, size, quad, color) {
        // Symbol fonts encode control characters (tab, space) at U+F000-F020.
        const cp = c.codePointAt(0)!;
        if (cp >= 0xf000 && cp <= 0xf020) c = " ";
        const info = fontInfo(font, ctx);
        if (info.tex) c = remapTexChar(info.tex, c);
        else if (c.codePointAt(0)! < 0x20) c = "�";
        const [x0, y0, x1, y1] = quadBox(quad as unknown as number[]);
        const ch: Char = { c, x0: x0 - dx, y0: y0 - dy, x1: x1 - dx, y1: y1 - dy, ox: origin[0] - dx, oy: origin[1] - dy };
        if (c === " " && !glyphs.has(glyphKey(font.getName(), origin[0], origin[1]))) ch.gap = true;
        totalChars++;
        if (invisibleOrigins.size > 0 && invisibleOrigins.has(`${Math.round(origin[0])},${Math.round(origin[1])}`)) {
          invisibleChars++;
        } else if (c !== "�") {
          const hit = glyphAt(glyphs, font.getName(), [origin[0], origin[1]], cp);
          // A lowercase letter drawn with another glyph than the font's own for it. Type 3 fonts
          // (mupdf names them "Type3 (n 0 R)") have no character map to compare with.
          let other = false;
          if (hit && !hit.ligature && !info.tex && !info.name.startsWith("Type3 (") && /\p{Ll}/u.test(c)) {
            const lower = font.encodeCharacter(cp);
            if (lower > 0 && hit.gid !== lower) {
              other = true;
              const upper = font.encodeCharacter(c.toUpperCase().codePointAt(0)!);
              alt.set(ch, { synth: hit.gid === upper, drawn: font.advanceGlyph(hit.gid, 0), lower: font.advanceGlyph(lower, 0) });
            }
          }
          // Alternate glyphs stay out of the embedded font's cmap, which maps the plain letters.
          if (hit && !hit.ligature && !other && info.embed && ctx.library) ctx.library.use(font, font.getName(), c, hit.gid);
        }
        if (SMALL_CAPS_NAME.test(info.name) && /\p{Ll}/u.test(c)) ch.smallCaps = true;
        const hex = rgbHex(color as unknown as number[]);
        // Fold \not into the symbol it covers ("=" becomes "≠"); left alone, the combining slash
        // would attach to the character before it.
        if (c === "\u0338") {
          flushNot();
          pendingNot = { ch, info, size, hex };
          return;
        }
        // The slash has no width, and a relation's spacing can come between it and the symbol.
        const not = pendingNot as { ch: Char; size: number } | null;
        if (not && !c.trim()) {
          add(ch, info, size, hex);
          return;
        }
        if (not && Math.abs(ch.ox - not.ch.ox) < not.size) {
          ch.c = (c + "\u0338").normalize("NFC");
          [ch.x0, ch.y0, ch.x1, ch.y1] = unionRect([ch.x0, ch.y0, ch.x1, ch.y1], [not.ch.x0, not.ch.y0, not.ch.x1, not.ch.y1]);
          pendingNot = null;
        } else flushNot();
        add(ch, info, size, hex);
      },
      endLine() {
        flushNot();
        if (!lineBox || spans.length === 0) return;
        // Drop lines that are only whitespace.
        if (spans.every((s) => s.chars.every((ch) => ch.c.trim() === ""))) return;
        const weighted: [number, number][] = [];
        for (const s of spans) for (const ch of s.chars) if (ch.c.trim()) weighted.push([Math.round(s.size * 10) / 10, 1]);
        const size = dominant(weighted);
        markSmallCaps(spans, alt, size);
        const baselines: [number, number][] = [];
        for (const s of spans) {
          if (Math.abs(s.size - size) > 0.15) continue;
          for (const ch of s.chars) if (ch.c.trim()) baselines.push([Math.round(ch.oy * 4) / 4, 1]);
        }
        const baseline = baselines.length > 0 ? dominant(baselines) : spans[0]!.chars[0]!.oy;
        fragments.push({
          id: fragments.length,
          bbox: lineBox,
          baseline,
          dir: lineDir,
          spans,
          size,
          invisible: totalChars > 0 && invisibleChars / totalChars > 0.5,
        });
        lineBox = null;
      },
    });
  } finally {
    stext.destroy();
  }
  return fragments;
}
