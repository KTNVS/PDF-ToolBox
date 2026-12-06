import type { Font } from "mupdf";
import type { MuPdf } from "../extract/mupdfLoader.ts";
import { isMathKind } from "../extract/texfonts.ts";
import type { EmbeddedFace, FontInfo } from "../model.ts";

export interface MappedFont {
  /** Family name written to the DOCX. */
  family: string;
  bold: boolean;
  italic: boolean;
  /**
   * Base-14 family whose metrics match `family`, used to correct widths when the
   * PDF used a different font. Null when the PDF font is the same family (no correction needed)
   * or no metrics are available.
   */
  metrics: "Helvetica" | "Times" | "Courier" | null;
  /** Descent below the baseline as a fraction of the font size (for line placement). */
  descent: number;
  /** Symbol fonts whose private-use code points must be kept as they are. */
  symbol: boolean;
  /** The PDF's own font, embedded in the DOCX, when the text uses it. */
  embedded: EmbeddedFace | null;
  /** The family is a different design from the PDF's font (Times New Roman for Nimbus Roman). */
  substitute: boolean;
  /**
   * Word's space width at size 1 for an Office font: where the PDF used the same font, its other
   * advances are the PDF's, but its spaces may be stretched by justification or word spacing.
   */
  space: number | null;
}

interface Rule {
  test: RegExp;
  family: string;
  /** Metric-compatible base-14 font, when the target family has one. */
  metrics: MappedFont["metrics"];
  /** True when the PDF font is a different design than `family` (so widths should be corrected). */
  substitute: boolean;
  descent?: number;
  symbol?: boolean;
  /** Space width at size 1 (measured from the Office font). */
  space?: number;
}

const RULES: Rule[] = [
  { test: /^symbol(mt)?$|^symbol[,-]/i, family: "Symbol", metrics: null, substitute: false, symbol: true },
  { test: /wingdings-?3|wingdings3/i, family: "Wingdings 3", metrics: null, substitute: false, symbol: true },
  { test: /wingdings-?2|wingdings2/i, family: "Wingdings 2", metrics: null, substitute: false, symbol: true },
  { test: /wingdings/i, family: "Wingdings", metrics: null, substitute: false, symbol: true },
  { test: /webdings/i, family: "Webdings", metrics: null, substitute: false, symbol: true },
  { test: /zapfdingbats|dingbats/i, family: "Wingdings", metrics: null, substitute: true, symbol: false },
  { test: /cambriamath|cambria math/i, family: "Cambria Math", metrics: null, substitute: false },
  { test: /^(cmsy|cmex|msam|msbm|stix|eusm|rsfs|lmmathsymbols|lmmathextension|cmbsy|mathdesign)/i, family: "Cambria Math", metrics: null, substitute: true },
  { test: /arialnarrow|arial narrow/i, family: "Arial Narrow", metrics: null, substitute: false },
  { test: /arialblack|arial black/i, family: "Arial Black", metrics: null, substitute: false, space: 0.3335 },
  { test: /arialunicode/i, family: "Arial Unicode MS", metrics: null, substitute: false },
  { test: /^arial|arialmt/i, family: "Arial", metrics: "Helvetica", substitute: false, descent: 0.212, space: 0.2778 },
  { test: /helvetica|liberationsans|nimbussans|arimo|nimbus ?sans/i, family: "Arial", metrics: "Helvetica", substitute: true, descent: 0.212, space: 0.2778 },
  { test: /timesnewroman|times new roman/i, family: "Times New Roman", metrics: "Times", substitute: false, descent: 0.216, space: 0.25 },
  { test: /^times|liberationserif|nimbusrom|tinos|texgyretermes|nimbus ?roman/i, family: "Times New Roman", metrics: "Times", substitute: true, descent: 0.216, space: 0.25 },
  { test: /couriernew|courier new/i, family: "Courier New", metrics: "Courier", substitute: false, descent: 0.3, space: 0.6001 },
  { test: /courier|liberationmono|nimbusmono|cousine|texgyrecursor/i, family: "Courier New", metrics: "Courier", substitute: true, descent: 0.3, space: 0.6001 },
  { test: /calibri|carlito/i, family: "Calibri", metrics: null, substitute: false, descent: 0.25, space: 0.2261 },
  { test: /cambria|caladea/i, family: "Cambria", metrics: null, substitute: false, descent: 0.222, space: 0.2202 },
  { test: /candara/i, family: "Candara", metrics: null, substitute: false, space: 0.2168 },
  { test: /consolas/i, family: "Consolas", metrics: null, substitute: false, descent: 0.26, space: 0.5498 },
  { test: /constantia/i, family: "Constantia", metrics: null, substitute: false, space: 0.251 },
  { test: /corbel/i, family: "Corbel", metrics: null, substitute: false, space: 0.2002 },
  { test: /georgia/i, family: "Georgia", metrics: null, substitute: false, descent: 0.219, space: 0.2412 },
  { test: /verdana/i, family: "Verdana", metrics: null, substitute: false, descent: 0.21, space: 0.3516 },
  { test: /tahoma/i, family: "Tahoma", metrics: null, substitute: false, descent: 0.207, space: 0.3125 },
  { test: /trebuchet/i, family: "Trebuchet MS", metrics: null, substitute: false, descent: 0.222, space: 0.3013 },
  { test: /segoeuisymbol/i, family: "Segoe UI Symbol", metrics: null, substitute: false },
  { test: /segoeuiemoji/i, family: "Segoe UI Emoji", metrics: null, substitute: false },
  { test: /segoe ?ui/i, family: "Segoe UI", metrics: null, substitute: false, descent: 0.25, space: 0.2739 },
  { test: /garamond|ebgaramond/i, family: "Garamond", metrics: null, substitute: false },
  { test: /bookantiqua|palatino|palladio|texgyrepagella|urwpalladio/i, family: "Palatino Linotype", metrics: null, substitute: false, space: 0.25 },
  { test: /centurygothic|avantgarde|texgyreadventor/i, family: "Century Gothic", metrics: null, substitute: false },
  { test: /bookman|texgyrebonum/i, family: "Bookman Old Style", metrics: null, substitute: false },
  { test: /centuryschoolbook|newcenturyschlbk|texgyreschola/i, family: "Century Schoolbook", metrics: null, substitute: false },
  { test: /comicsans/i, family: "Comic Sans MS", metrics: null, substitute: false, space: 0.2988 },
  { test: /impact/i, family: "Impact", metrics: null, substitute: false, space: 0.1763 },
  { test: /lucidaconsole/i, family: "Lucida Console", metrics: null, substitute: false, space: 0.6025 },
  { test: /lucidasans/i, family: "Lucida Sans Unicode", metrics: null, substitute: false, space: 0.3164 },
  { test: /franklingothic/i, family: "Franklin Gothic Medium", metrics: null, substitute: false, space: 0.25 },
  { test: /gillsans/i, family: "Gill Sans MT", metrics: null, substitute: false },
  { test: /gothic|msgothic|ms-gothic/i, family: "MS Gothic", metrics: null, substitute: false },
  { test: /mincho/i, family: "MS Mincho", metrics: null, substitute: false },
  { test: /simsun|songti|nsimsun/i, family: "SimSun", metrics: null, substitute: false },
  { test: /simhei|heiti/i, family: "SimHei", metrics: null, substitute: false },
  { test: /yahei|msyh/i, family: "Microsoft YaHei", metrics: null, substitute: false },
  { test: /malgun/i, family: "Malgun Gothic", metrics: null, substitute: false },
  { test: /batang|gulim|dotum/i, family: "Batang", metrics: null, substitute: false },
  { test: /meiryo/i, family: "Meiryo", metrics: null, substitute: false },
  // TeX fonts: map to the closest Office family and correct widths.
  { test: /^(cmtt|lmmono|sfti|sftt)/i, family: "Courier New", metrics: "Courier", substitute: true, descent: 0.3, space: 0.6001 },
  { test: /^(cmss|lmsans|sfss)/i, family: "Arial", metrics: "Helvetica", substitute: true, descent: 0.212, space: 0.2778 },
  { test: /^(cm|lmroman|sfrm|sfbx|sfit|sfsl|ec[a-z]{2}\d)/i, family: "Times New Roman", metrics: "Times", substitute: true, descent: 0.216, space: 0.25 },
];

const DEFAULT_DESCENT = 0.22;

function familyRule(info: FontInfo): Rule {
  const name = info.name.replace(/\s+/g, "");
  for (const rule of RULES) if (rule.test.test(name) || rule.test.test(info.name)) return rule;
  if (info.mono) return { test: /./, family: "Courier New", metrics: "Courier", substitute: true, descent: 0.3 };
  if (info.serif) return { test: /./, family: "Times New Roman", metrics: "Times", substitute: true, descent: 0.216 };
  return { test: /./, family: "Arial", metrics: "Helvetica", substitute: true, descent: 0.212 };
}

const mapCache = new WeakMap<FontInfo, MappedFont>();

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Whether the PDF font should be embedded rather than mapped: it isn't the Office font it maps to
 * (Word has those), a symbol font (Word's symbol encoding differs) or a maths font (equations use
 * Cambria Math).
 */
function embeds(info: FontInfo, rule: Rule): boolean {
  if (!info.embed || rule.symbol || rule.family === "Cambria Math" || isMathKind(info.tex)) return false;
  // "Trebuchet-BoldItalic" is Trebuchet MS, "GillSans" is Gill Sans MT.
  return !squash(info.name).includes(squash(rule.family.replace(/\s+(MS|MT|PS)$/, "")));
}

export function mapFont(info: FontInfo): MappedFont {
  let m = mapCache.get(info);
  if (!m) {
    const rule = familyRule(info);
    const face = embeds(info, rule) ? info.embed!.face() : null;
    if (face && !face.fallback) {
      const generic = rule.metrics === "Courier" || info.mono ? "modern" : rule.metrics === "Times" || info.serif ? "roman" : "swiss";
      face.fallback = { family: rule.family, generic };
    }
    m = face
      ? { family: face.family, bold: face.bold, italic: face.italic, metrics: null, descent: face.descent, symbol: false, embedded: face, substitute: false, space: null }
      : {
          family: rule.family,
          bold: info.bold,
          italic: info.italic,
          metrics: rule.substitute ? rule.metrics : null,
          descent: rule.descent ?? DEFAULT_DESCENT,
          symbol: rule.symbol ?? false,
          embedded: null,
          substitute: rule.substitute,
          space: rule.space ?? null,
        };
    mapCache.set(info, m);
  }
  return m;
}

/**
 * The size Word renders a run at: DOCX sizes are whole half points, so a PDF's 9.695pt text is
 * 9.5pt in Word. Widths for Word layout are advances times this size, never the PDF's.
 */
export const wordSize = (pt: number): number => Math.max(1, Math.round(pt * 2) / 2);

/**
 * Scales an advance measured in the PDF to Word's size, for text in the font Word will use.
 * Producers write sizes just off the half point for text they laid out on it (Word's own PDF
 * export gives 11.04 for 11pt), so sizes within 1% count as equal.
 */
export function sizeRatio(pt: number): number {
  const r = wordSize(pt) / pt;
  return Math.abs(r - 1) < 0.01 ? 1 : r;
}

/** Word draws a small-caps lowercase letter as its capital at about this fraction of the size. */
export const SMALL_CAPS_SCALE = 0.8;

/** Like `wordAdvance`, for a character that may be set in small caps. */
export function charAdvance(m: MappedFont, metrics: Metrics, c: { c: string; smallCaps?: boolean }): number | null {
  const upper = c.c.toUpperCase();
  if (!c.smallCaps || upper === c.c) return wordAdvance(m, metrics, c.c);
  const w = wordAdvance(m, metrics, upper);
  return w === null ? null : w * SMALL_CAPS_SCALE;
}

/** Width of a character at size 1 as Word will lay it out, when known. */
export function wordAdvance(m: MappedFont, metrics: Metrics, ch: string): number | null {
  if (m.embedded) return m.embedded.advance(ch);
  if (m.metrics) return metrics.advance(m.metrics, m.bold, m.italic, ch);
  if (ch === " " && m.space !== null) return m.space;
  return null;
}

/** Measures text in the base-14 fonts that stand in for Arial, Times New Roman and Courier New. */
export class Metrics {
  private readonly fonts = new Map<string, Font>();
  private readonly widths = new Map<string, number>();
  private readonly mupdf: MuPdf;

  constructor(mupdf: MuPdf) {
    this.mupdf = mupdf;
  }

  private font(family: "Helvetica" | "Times" | "Courier", bold: boolean, italic: boolean): Font {
    const suffix =
      family === "Times"
        ? bold && italic ? "-BoldItalic" : bold ? "-Bold" : italic ? "-Italic" : "-Roman"
        : bold && italic ? "-BoldOblique" : bold ? "-Bold" : italic ? "-Oblique" : "";
    const name = family + suffix;
    let f = this.fonts.get(name);
    if (!f) {
      f = new this.mupdf.Font(name);
      this.fonts.set(name, f);
    }
    return f;
  }

  /** Advance width of one character at size 1, or null when the font lacks it. */
  advance(family: "Helvetica" | "Times" | "Courier", bold: boolean, italic: boolean, ch: string): number | null {
    const key = `${family}|${bold ? 1 : 0}${italic ? 1 : 0}|${ch}`;
    const cached = this.widths.get(key);
    if (cached !== undefined) return cached < 0 ? null : cached;
    const font = this.font(family, bold, italic);
    const gid = font.encodeCharacter(ch.codePointAt(0)!);
    const w = gid > 0 ? font.advanceGlyph(gid, 0) : -1;
    this.widths.set(key, w);
    return w < 0 ? null : w;
  }
}
