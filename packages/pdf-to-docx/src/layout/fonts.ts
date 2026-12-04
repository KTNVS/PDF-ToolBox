import type { Font } from "mupdf";
import type { MuPdf } from "../extract/mupdfLoader.ts";
import type { FontInfo } from "../model.ts";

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
  { test: /arialblack|arial black/i, family: "Arial Black", metrics: null, substitute: false },
  { test: /arialunicode/i, family: "Arial Unicode MS", metrics: null, substitute: false },
  { test: /^arial|arialmt/i, family: "Arial", metrics: "Helvetica", substitute: false, descent: 0.212 },
  { test: /helvetica|liberationsans|nimbussans|arimo|nimbus ?sans/i, family: "Arial", metrics: "Helvetica", substitute: true, descent: 0.212 },
  { test: /timesnewroman|times new roman/i, family: "Times New Roman", metrics: "Times", substitute: false, descent: 0.216 },
  { test: /^times|liberationserif|nimbusrom|tinos|texgyretermes|nimbus ?roman/i, family: "Times New Roman", metrics: "Times", substitute: true, descent: 0.216 },
  { test: /couriernew|courier new/i, family: "Courier New", metrics: "Courier", substitute: false, descent: 0.3 },
  { test: /courier|liberationmono|nimbusmono|cousine|texgyrecursor/i, family: "Courier New", metrics: "Courier", substitute: true, descent: 0.3 },
  { test: /calibri|carlito/i, family: "Calibri", metrics: null, substitute: false, descent: 0.25 },
  { test: /cambria|caladea/i, family: "Cambria", metrics: null, substitute: false, descent: 0.222 },
  { test: /candara/i, family: "Candara", metrics: null, substitute: false },
  { test: /consolas/i, family: "Consolas", metrics: null, substitute: false, descent: 0.26 },
  { test: /constantia/i, family: "Constantia", metrics: null, substitute: false },
  { test: /corbel/i, family: "Corbel", metrics: null, substitute: false },
  { test: /georgia/i, family: "Georgia", metrics: null, substitute: false, descent: 0.219 },
  { test: /verdana/i, family: "Verdana", metrics: null, substitute: false, descent: 0.21 },
  { test: /tahoma/i, family: "Tahoma", metrics: null, substitute: false, descent: 0.207 },
  { test: /trebuchet/i, family: "Trebuchet MS", metrics: null, substitute: false, descent: 0.222 },
  { test: /segoeuisymbol/i, family: "Segoe UI Symbol", metrics: null, substitute: false },
  { test: /segoeuiemoji/i, family: "Segoe UI Emoji", metrics: null, substitute: false },
  { test: /segoe ?ui/i, family: "Segoe UI", metrics: null, substitute: false, descent: 0.25 },
  { test: /garamond|ebgaramond/i, family: "Garamond", metrics: null, substitute: false },
  { test: /bookantiqua|palatino|palladio|texgyrepagella|urwpalladio/i, family: "Palatino Linotype", metrics: null, substitute: false },
  { test: /centurygothic|avantgarde|texgyreadventor/i, family: "Century Gothic", metrics: null, substitute: false },
  { test: /bookman|texgyrebonum/i, family: "Bookman Old Style", metrics: null, substitute: false },
  { test: /centuryschoolbook|newcenturyschlbk|texgyreschola/i, family: "Century Schoolbook", metrics: null, substitute: false },
  { test: /comicsans/i, family: "Comic Sans MS", metrics: null, substitute: false },
  { test: /impact/i, family: "Impact", metrics: null, substitute: false },
  { test: /lucidaconsole/i, family: "Lucida Console", metrics: null, substitute: false },
  { test: /lucidasans/i, family: "Lucida Sans Unicode", metrics: null, substitute: false },
  { test: /franklingothic/i, family: "Franklin Gothic Medium", metrics: null, substitute: false },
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
  { test: /^(cmtt|lmmono|sfti|sftt)/i, family: "Courier New", metrics: "Courier", substitute: true, descent: 0.3 },
  { test: /^(cmss|lmsans|sfss)/i, family: "Arial", metrics: "Helvetica", substitute: true, descent: 0.212 },
  { test: /^(cm|lmroman|sfrm|sfbx|sfit|sfsl|ec[a-z]{2}\d)/i, family: "Times New Roman", metrics: "Times", substitute: true, descent: 0.216 },
];

const DEFAULT_DESCENT = 0.22;

function familyRule(info: FontInfo): Rule {
  const name = info.name.replace(/\s+/g, "");
  for (const rule of RULES) if (rule.test.test(name) || rule.test.test(info.name)) return rule;
  if (info.mono) return { test: /./, family: "Courier New", metrics: "Courier", substitute: true, descent: 0.3 };
  if (info.serif) return { test: /./, family: "Times New Roman", metrics: "Times", substitute: true, descent: 0.216 };
  return { test: /./, family: "Arial", metrics: "Helvetica", substitute: true, descent: 0.212 };
}

const mapCache = new Map<FontInfo, MappedFont>();

export function mapFont(info: FontInfo): MappedFont {
  let m = mapCache.get(info);
  if (!m) {
    const rule = familyRule(info);
    m = {
      family: rule.family,
      bold: info.bold,
      italic: info.italic,
      metrics: rule.substitute ? rule.metrics : null,
      descent: rule.descent ?? DEFAULT_DESCENT,
      symbol: rule.symbol ?? false,
    };
    mapCache.set(info, m);
  }
  return m;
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
