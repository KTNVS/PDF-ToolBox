import type { Font, Page } from "mupdf";
import type { Char, FontInfo, Fragment, Point, Rect, Span } from "../model.ts";
import { rgbHex } from "./color.ts";
import { remapTexChar, texKind } from "./texfonts.ts";

const BOLD_NAME = /bold|black|heavy|semibold|demi|extrab|ultrab|[,-]b$|cmbx|cmb\d|-bd/i;
const ITALIC_NAME = /italic|oblique|[,-]it$|-ital|cmti|cmmi|cmsl|[,-]i$|-obl/i;
const MONO_NAME = /mono|courier|consol|cmtt|typewriter|menlo|inconsolata/i;
const SERIF_NAME = /times|roman|serif|georgia|garamond|cambria|book|palat|cmr|cmmi|cmti|cmbx|nimbusrom|minion|caslon|baskerville/i;

const fontCache = new Map<string, FontInfo>();

function fontInfo(font: Font): FontInfo {
  const raw = font.getName();
  let info = fontCache.get(raw);
  if (!info) {
    const name = raw.replace(/^[A-Z]{6}\+/, "");
    info = {
      name,
      bold: font.isBold() || BOLD_NAME.test(name),
      italic: font.isItalic() || ITALIC_NAME.test(name),
      mono: font.isMono() || MONO_NAME.test(name),
      serif: font.isSerif() || (SERIF_NAME.test(name) && !/sans/i.test(name)),
      tex: texKind(name),
    };
    fontCache.set(raw, info);
  }
  return info;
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
 * `invisibleOrigins` holds rounded glyph origins ("x,y") of text drawn invisibly (render mode 3).
 */
export function extractText(page: Page, offset: Point, invisibleOrigins: Set<string>): Fragment[] {
  const [dx, dy] = offset;
  const fragments: Fragment[] = [];
  let spans: Span[] = [];
  let lineBox: Rect | null = null;
  let lineDir: Point = [1, 0];
  let span: Span | null = null;
  let invisibleChars = 0;
  let totalChars = 0;

  // Unknown glyphs come back as their character code, which TeX fonts let us decode.
  const stext = page.toStructuredText("preserve-whitespace,use-cid-for-unknown-unicode");
  try {
    stext.walk({
      beginLine(bbox, _wmode, direction) {
        spans = [];
        span = null;
        invisibleChars = 0;
        totalChars = 0;
        lineBox = [bbox[0] - dx, bbox[1] - dy, bbox[2] - dx, bbox[3] - dy];
        lineDir = [direction[0], direction[1]];
      },
      onChar(c, origin, font, size, quad, color) {
        // Symbol fonts encode control characters (tab, space) at U+F000-F020.
        const cp = c.codePointAt(0)!;
        if (cp >= 0xf000 && cp <= 0xf020) c = " ";
        {
          const tex = fontInfo(font).tex;
          if (tex) c = remapTexChar(tex, c);
          else if (c.codePointAt(0)! < 0x20) c = "�";
        }
        const [x0, y0, x1, y1] = quadBox(quad as unknown as number[]);
        const ch: Char = { c, x0: x0 - dx, y0: y0 - dy, x1: x1 - dx, y1: y1 - dy, ox: origin[0] - dx, oy: origin[1] - dy };
        totalChars++;
        if (invisibleOrigins.size > 0 && invisibleOrigins.has(`${Math.round(origin[0])},${Math.round(origin[1])}`)) {
          invisibleChars++;
        }
        const info = fontInfo(font);
        const hex = rgbHex(color as unknown as number[]);
        const s = span as Span | null;
        if (s && s.font === info && Math.abs(s.size - size) < 0.01 && s.color === hex) {
          s.chars.push(ch);
          s.bbox = unionRect(s.bbox, [ch.x0, ch.y0, ch.x1, ch.y1]);
          return;
        }
        span = { chars: [ch], font: info, size, color: hex, bbox: [ch.x0, ch.y0, ch.x1, ch.y1] };
        spans.push(span);
      },
      endLine() {
        if (!lineBox || spans.length === 0) return;
        // Drop lines that are only whitespace.
        if (spans.every((s) => s.chars.every((ch) => ch.c.trim() === ""))) return;
        const weighted: [number, number][] = [];
        for (const s of spans) for (const ch of s.chars) if (ch.c.trim()) weighted.push([Math.round(s.size * 10) / 10, 1]);
        const size = dominant(weighted);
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
