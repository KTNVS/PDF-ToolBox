import type { Font, Page, PDFObject, PDFPage } from "mupdf";
import { parseCff } from "../fontfile/cff.ts";
import type { Contour } from "../fontfile/outline.ts";
import { parseSfnt, scaleContours } from "../fontfile/sfnt.ts";
import { buildTrueType, type TtfGlyph } from "../fontfile/ttf.ts";
import { parseType1 } from "../fontfile/type1.ts";
import { parseType3 } from "../fontfile/type3.ts";
import type { EmbeddedFontFile } from "../doc.ts";
import type { EmbeddedFace, EmbedSource } from "../model.ts";

/**
 * Collects the PDF's embedded font programs and the glyphs each character was drawn with, and
 * rebuilds them as TrueType fonts the DOCX can embed: Word then draws the text with the PDF's own
 * typefaces instead of substitutes.
 */

/** A glyph drawn on the page, found by font name and origin. */
export interface GlyphHit {
  gid: number;
  /** The Unicode mupdf reported (U+FFFD when unknown). */
  uni: number;
  /** The glyph stands for several characters (a ligature). */
  ligature: boolean;
}

export const glyphKey = (font: string, x: number, y: number): string => `${font}|${Math.round(x * 10)}|${Math.round(y * 10)}`;

type Kind = "sfnt" | "cff" | "type1" | "type3";

/** A Type 3 font's glyph procedures, by character code, and what its FontDescriptor says. */
interface Type3Source {
  matrix: number[];
  procs: Map<number, Uint8Array>;
  family: string | null;
  bold: boolean;
  italicAngle: number;
  fixedPitch: boolean;
}

interface Use {
  /** Advance at size 1 (the PDF's width for the glyph). */
  advance: number;
  count: number;
}

interface Parsed {
  upm: number;
  glyph(gid: number): Contour[] | null;
  family: string | null;
  subfamily: string | null;
  weight: string | null;
  fsType: number | null;
  ascent: number | null;
  descent: number | null;
  italicAngle: number;
  fixedPitch: boolean;
  underlinePosition: number | null;
  underlineThickness: number | null;
}

class Program implements EmbedSource {
  readonly baseName: string;
  readonly kind: Kind;
  readonly data: Uint8Array;
  /** FontDescriptor metrics, as fractions of the em (0 when absent). */
  readonly ascent: number;
  readonly descent: number;
  /** Character to glyph id to use. */
  readonly uses = new Map<string, Map<number, Use>>();
  /** The font's own space width at size 1, when it has a space glyph. */
  space: number | null = null;
  bold = false;
  italic = false;
  started = false;
  type3: Type3Source | null = null;
  private readonly library: FontLibrary;

  constructor(library: FontLibrary, baseName: string, kind: Kind, data: Uint8Array, ascent: number, descent: number) {
    this.library = library;
    this.baseName = baseName;
    this.kind = kind;
    this.data = data;
    this.ascent = ascent;
    this.descent = descent;
  }

  face(): EmbeddedFace | null {
    return this.library.faceFor(this.baseName);
  }

  total(): number {
    let n = 0;
    for (const m of this.uses.values()) for (const u of m.values()) n += u.count;
    return n;
  }
}

function sniff(data: Uint8Array, key: string): Kind | null {
  const b = data;
  if (b.length < 4) return null;
  const tag = String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!);
  if (tag === "\0\x01\0\0" || tag === "true" || tag === "OTTO") return "sfnt";
  if (tag.startsWith("%!") || b[0] === 0x80) return "type1";
  if (b[0] === 1 && b[1] === 0 && b[2]! >= 4) return "cff";
  return key === "FontFile2" ? "sfnt" : key === "FontFile" ? "type1" : key === "FontFile3" ? "cff" : null;
}

function parseProgram(p: Program): Parsed {
  if (p.kind === "type3") {
    const src = p.type3!;
    const t = parseType3(src.matrix, src.procs);
    return {
      upm: t.upm,
      // mupdf's glyph ids for Type 3 fonts are character codes.
      glyph: (gid) => t.glyph(gid),
      family: src.family,
      subfamily: null,
      weight: src.bold ? "Bold" : null,
      fsType: null,
      ascent: null,
      descent: null,
      italicAngle: src.italicAngle,
      fixedPitch: src.fixedPitch,
      underlinePosition: null,
      underlineThickness: null,
    };
  }
  if (p.kind === "type1") {
    const t = parseType1(p.data);
    return {
      upm: 1000,
      glyph: (gid) => t.glyph(gid),
      family: t.familyName,
      subfamily: null,
      weight: t.weight,
      fsType: null,
      ascent: null,
      descent: null,
      italicAngle: t.italicAngle,
      fixedPitch: t.fixedPitch,
      underlinePosition: t.underlinePosition,
      underlineThickness: t.underlineThickness,
    };
  }
  if (p.kind === "cff") {
    const c = parseCff(p.data);
    return {
      upm: 1000,
      // CID-keyed fonts: mupdf's glyph ids are CIDs.
      glyph: (gid) => c.glyph(c.cidKeyed ? (c.gidForCid(gid) ?? -1) : gid),
      family: c.familyName,
      subfamily: null,
      weight: c.weight,
      fsType: null,
      ascent: null,
      descent: null,
      italicAngle: c.italicAngle,
      fixedPitch: c.fixedPitch,
      underlinePosition: c.underlinePosition,
      underlineThickness: c.underlineThickness,
    };
  }
  const s = parseSfnt(p.data);
  const cff = s.cff ? parseCff(s.cff) : null;
  const scale = cff ? 1000 / s.unitsPerEm : 1;
  return {
    upm: cff ? 1000 : s.unitsPerEm,
    glyph: cff ? (gid) => cff.glyph(cff.cidKeyed ? (cff.gidForCid(gid) ?? -1) : gid) : (gid) => s.glyph(gid),
    family: s.family ?? cff?.familyName ?? null,
    subfamily: s.subfamily,
    weight: cff?.weight ?? null,
    fsType: s.fsType,
    ascent: s.ascent !== null ? s.ascent * scale : null,
    descent: s.descent !== null ? s.descent * scale : null,
    italicAngle: s.italicAngle,
    fixedPitch: s.fixedPitch,
    underlinePosition: s.underlinePosition !== null ? s.underlinePosition * scale : null,
    underlineThickness: s.underlineThickness !== null ? s.underlineThickness * scale : null,
  };
}

/** TeX's Computer Modern names: family, series and design size. */
const TEX_FAMILIES: [RegExp, string, boolean, boolean][] = [
  [/^cmbxti(\d+)$/, "CM Roman", true, true],
  [/^cmbxsl(\d+)$/, "CM Roman Slanted", true, false],
  [/^cmbx(\d+)$/, "CM Roman", true, false],
  [/^cmb(\d+)$/, "CM Roman Narrow", true, false],
  [/^cmti(\d+)$/, "CM Roman", false, true],
  [/^cmsl(\d+)$/, "CM Roman Slanted", false, false],
  [/^cmr(\d+)$/, "CM Roman", false, false],
  [/^cmcsc(\d+)$/, "CM Roman Caps", false, false],
  [/^cmssbx(\d+)$/, "CM Sans", true, false],
  [/^cmssi(\d+)$/, "CM Sans", false, true],
  [/^cmss(\d+)$/, "CM Sans", false, false],
  [/^cmitt(\d+)$/, "CM Typewriter", false, true],
  [/^cmsltt(\d+)$/, "CM Typewriter Slanted", false, false],
  [/^cmtt(\d+)$/, "CM Typewriter", false, false],
  [/^(?:sf|ec)bi(\d+)$/, "CM Roman", true, true],
  [/^(?:sf|ec)bx(\d+)$/, "CM Roman", true, false],
  [/^(?:sf|ec)ti(\d+)$/, "CM Roman", false, true],
  [/^(?:sf|ec)sl(\d+)$/, "CM Roman Slanted", false, false],
  [/^(?:sf|ec)rm(\d+)$/, "CM Roman", false, false],
  [/^(?:sf|ec)cc(\d+)$/, "CM Roman Caps", false, false],
  [/^(?:sf|ec)sx(\d+)$/, "CM Sans", true, false],
  [/^(?:sf|ec)si(\d+)$/, "CM Sans", false, true],
  [/^(?:sf|ec)ss(\d+)$/, "CM Sans", false, false],
  [/^(?:sf|ec)it(\d+)$/, "CM Typewriter", false, true],
  [/^(?:sf|ec)tt(\d+)$/, "CM Typewriter", false, false],
];

interface Slot {
  family: string;
  bold: boolean;
  italic: boolean;
}

function texSlot(baseName: string): Slot | null {
  const name = baseName.toLowerCase();
  for (const [re, family, bold, italic] of TEX_FAMILIES) {
    const m = re.exec(name);
    if (!m) continue;
    const digits = m[1]!;
    // Design size: "10" for cmr10, "1000" for sfrm1000. Other sizes are separate designs.
    const size = digits.length >= 4 ? Number(digits) / 100 : Number(digits);
    return { family: size === 10 ? family : `${family} ${size}`, bold, italic };
  }
  return null;
}

/** "OpenSans" -> "Open Sans", "ROGFonts" -> "ROG Fonts", "SemiBoldCondensed" -> "Semi Bold Condensed". */
const pretty = (s: string) =>
  s
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([A-Za-z])(\d)/g, "$1 $2")
    .replace(/[_]+/g, " ")
    .trim();

const ITALIC_SUFFIX = /(italic|oblique|ital|kursiv|inclined|obl|it)$/i;
const REGULAR_WORD = /^(regular|roman|book|normal|plain|regu|reg|rg|)$/i;
const BOLD_WORD = /^(bold|bd)$/i;
const OTHER_WEIGHT = /thin|hairline|light|medium|semi|demi|extra|ultra|heavy|black|cond|narrow|compressed|extended|wide|caption|display|subhead/i;

/** Places a font in the four-style family model Word uses (family + Regular/Bold/Italic/Bold Italic). */
function classify(baseName: string, parsed: Parsed, flags: { bold: boolean; italic: boolean }): Slot {
  const tex = texSlot(baseName);
  if (tex) return tex;
  const sub = parsed.subfamily ?? "";
  if (parsed.family && /^(regular|bold|italic|bold italic|oblique|bold oblique|normal)$/i.test(sub)) {
    return { family: parsed.family, bold: /bold/i.test(sub), italic: /italic|oblique/i.test(sub) };
  }
  const cut = baseName.search(/[-,]/);
  const base = (cut >= 0 ? baseName.slice(0, cut) : baseName).replace(/(PSMT|MT|PS)$/, "");
  let suffix = (cut >= 0 ? baseName.slice(cut + 1) : "").replace(/(PSMT|MT|PS)$/, "");
  let italic = flags.italic || parsed.italicAngle !== 0;
  if (ITALIC_SUFFIX.test(suffix)) {
    italic = true;
    suffix = suffix.replace(ITALIC_SUFFIX, "");
  }
  // Some producers write the PostScript name ("ROGFonts-Regular") as the family name.
  const given = parsed.family?.trim() ?? "";
  const psLike = !given || /[-,]/.test(given) || given.replace(/\s/g, "") === base;
  let family = (psLike ? pretty(base) : given) || baseName;
  let bold: boolean;
  let extra = "";
  const fromField = (parsed.weight ?? "").trim();
  if (suffix && BOLD_WORD.test(suffix)) bold = true;
  else if (suffix && OTHER_WEIGHT.test(suffix)) {
    bold = false;
    extra = pretty(suffix);
  } else if (suffix && REGULAR_WORD.test(suffix)) bold = false;
  else if (BOLD_WORD.test(fromField)) bold = true;
  else if (fromField && !REGULAR_WORD.test(fromField) && !/^medium$/i.test(fromField) && OTHER_WEIGHT.test(fromField)) {
    bold = false;
    extra = pretty(fromField);
  } else bold = fromField ? false : flags.bold;
  if (extra && !family.toLowerCase().endsWith(extra.toLowerCase())) family = `${family} ${extra}`;
  return { family, bold, italic };
}

/** Embedding permissions: installable (0) or editable (bit 3) fonts may go into an editable document. */
function embeddable(fsType: number | null): boolean {
  if (fsType === null) return true;
  if (fsType & 0x0200) return false;
  const perm = fsType & 0x000f;
  return perm === 0 || (perm & 0x0008) !== 0;
}

interface Face extends EmbeddedFace {
  data: Uint8Array;
  fixedPitch: boolean;
}

export class FontLibrary {
  /** Font name (as mupdf reports it) to program; null when the name is ambiguous. */
  private readonly byName = new Map<string, Program | null>();
  private readonly byStream = new Map<string, Program>();
  private readonly seenObjects = new Set<number>();
  private readonly faces = new Map<string, Face | null>();
  /** Family/style slots already given out, to the base font name that holds them. */
  private readonly slots = new Map<string, string>();
  private readonly advances = new Map<string, number>();
  private docTag: string | null = null;

  /**
   * Four letters that end every rebuilt family name. Word keeps an embedded font loaded after its
   * document closes and sets a later document's font of the same name in it, so two converted
   * papers in Nimbus Roman would share the first one's subset. The tag comes from
   * the fonts and characters used: the same document always gets the same names.
   */
  private tag(): string {
    if (this.docTag === null) {
      let h = 0x811c9dc5;
      const mix = (n: number) => (h = Math.imul(h ^ n, 0x01000193) >>> 0);
      const text = (s: string) => {
        for (let i = 0; i < s.length; i++) mix(s.charCodeAt(i));
        mix(0);
      };
      const programs = [...this.byStream.values()].filter((p) => p.uses.size > 0);
      programs.sort((a, b) => (a.baseName < b.baseName ? -1 : a.baseName > b.baseName ? 1 : a.data.length - b.data.length));
      for (const p of programs) {
        text(p.baseName);
        for (let i = 0; i < p.data.length; i++) mix(p.data[i]!);
        for (const ch of [...p.uses.keys()].sort()) {
          text(ch);
          for (const gid of p.uses.get(ch)!.keys()) mix(gid);
        }
      }
      let tag = "";
      for (let i = 0; i < 4; i++, h = Math.floor(h / 26)) tag += String.fromCharCode(65 + (h % 26));
      this.docTag = tag;
    }
    return this.docTag;
  }

  /** A family name without the document's tag, for output that names fonts without embedding them. */
  plainFamily(family: string): string {
    const tag = this.docTag;
    return tag !== null && family.endsWith(` ${tag}`) ? family.slice(0, -tag.length - 1) : family;
  }

  /** Registers the embedded fonts a page (and its forms) uses. */
  scanPage(page: Page): void {
    const obj = (page as PDFPage).getObject?.();
    if (!obj) return;
    let res: PDFObject;
    try {
      res = obj.getInheritable("Resources");
    } catch {
      return;
    }
    this.visitResources(res, 0);
  }

  private visitResources(res: PDFObject, depth: number): void {
    if (depth > 8 || !res || res.isNull()) return;
    const r = res.resolve();
    if (!r.isDictionary()) return;
    const fonts = r.get("Font");
    if (fonts.isDictionary()) fonts.forEach((f) => this.addFont(f));
    for (const key of ["XObject", "Pattern"]) {
      const group = r.get(key);
      if (!group.isDictionary()) continue;
      group.forEach((x) => {
        if (x.isIndirect()) {
          const n = x.asIndirect();
          if (this.seenObjects.has(n)) return;
          this.seenObjects.add(n);
        }
        const d = x.resolve();
        const sub = d.get("Subtype");
        if (key === "XObject" && !(sub.isName() && sub.asName() === "Form")) return;
        this.visitResources(d.get("Resources"), depth + 1);
      });
    }
  }

  private addFont(ref: PDFObject): void {
    try {
      if (ref.isIndirect()) {
        const n = ref.asIndirect();
        if (this.seenObjects.has(n)) return;
        this.seenObjects.add(n);
      }
      const d = ref.resolve();
      const name = (o: PDFObject) => (o.isName() ? o.asName() : null);
      const subtype = name(d.get("Subtype"));
      if (subtype === "Type3") {
        if (ref.isIndirect()) this.addType3(ref.asIndirect(), d);
        return;
      }
      const names = [name(d.get("BaseFont"))];
      let desc = d.get("FontDescriptor");
      if (subtype === "Type0") {
        const df = d.get("DescendantFonts").get(0).resolve();
        names.push(name(df.get("BaseFont")));
        desc = df.get("FontDescriptor");
      }
      if (!desc.isDictionary()) return;
      names.push(name(desc.get("FontName")));
      let stream: PDFObject | null = null;
      let key = "";
      for (const k of ["FontFile2", "FontFile3", "FontFile"]) {
        const s = desc.get(k);
        if (s.isStream()) {
          stream = s;
          key = k;
          break;
        }
      }
      if (!stream) return;
      const streamId = stream.isIndirect() ? `obj${stream.asIndirect()}` : `${names.join("|")}`;
      let program = this.byStream.get(streamId);
      if (!program) {
        const data = stream.readStream().asUint8Array().slice();
        const kind = sniff(data, key);
        if (!kind) return;
        const num = (k: string) => {
          const v = desc.get(k);
          return v.isNumber() ? v.asNumber() / 1000 : 0;
        };
        const raw = names.find((n): n is string => !!n) ?? streamId;
        program = new Program(this, raw.replace(/^[A-Z]{6}\+/, ""), kind, data, Math.max(0, num("Ascent")), Math.abs(num("Descent")));
        this.byStream.set(streamId, program);
      }
      for (const n of names) {
        if (!n) continue;
        const existing = this.byName.get(n);
        if (existing === undefined) this.byName.set(n, program);
        else if (existing !== program) this.byName.set(n, null);
      }
    } catch {
      // A malformed font dictionary: its text keeps a substitute font.
    }
  }

  /**
   * A Type 3 font with path glyphs, named by its FontDescriptor (Chrome splits a face over several
   * Type 3 fonts: they share the name and merge). mupdf names it after its object.
   */
  private addType3(num: number, d: PDFObject): void {
    const desc = d.get("FontDescriptor");
    const str = (o: PDFObject) => (o.isName() ? o.asName() : o.isString() ? o.asString() : null);
    const fontName = desc.isDictionary() ? str(desc.get("FontName")) : null;
    const raw = fontName ?? str(d.get("BaseFont")) ?? str(d.get("Name"));
    const procsDict = d.get("CharProcs");
    const enc = d.get("Encoding");
    if (!raw || !procsDict.isDictionary() || !enc.isDictionary()) return;
    // Character codes to glyph names: the Differences array.
    const names = new Map<number, string>();
    const diffs = enc.get("Differences");
    if (diffs.isArray()) {
      let code = 0;
      for (let i = 0; i < diffs.length; i++) {
        const v = diffs.get(i);
        if (v.isNumber()) code = v.asNumber();
        else if (v.isName()) names.set(code++, v.asName());
      }
    }
    const procs = new Map<number, Uint8Array>();
    const parts: Uint8Array[] = [];
    for (const [code, glyph] of names) {
      const s = procsDict.get(glyph);
      if (!s.isStream()) continue;
      const bytes = s.readStream().asUint8Array().slice();
      procs.set(code, bytes);
      parts.push(bytes);
    }
    if (procs.size === 0) return;
    const m = d.get("FontMatrix");
    const matrix = m.isArray() && m.length === 6 ? Array.from({ length: 6 }, (_, i) => m.get(i).asNumber()) : [0.001, 0, 0, 0.001, 0, 0];
    const num_ = (k: string) => (desc.isDictionary() && desc.get(k).isNumber() ? desc.get(k).asNumber() : 0);
    const bold = num_("FontWeight") >= 600;
    const italicAngle = num_("ItalicAngle");
    // Faces of one family share a FontName (variable fonts): the style keeps them apart.
    let baseName = raw.replace(/^[A-Z]{6}\+/, "");
    if (bold && !/bold|black|heavy|semi|demi/i.test(baseName)) baseName += baseName.includes("-") ? "Bold" : "-Bold";
    if (italicAngle !== 0 && !/italic|oblique/i.test(baseName)) baseName += baseName.includes("-") ? "Italic" : "-Italic";
    const data = new Uint8Array(parts.reduce((a, b) => a + b.length, 0));
    let at = 0;
    for (const b of parts) {
      data.set(b, at);
      at += b.length;
    }
    const program = new Program(this, baseName, "type3", data, 0, 0);
    program.type3 = {
      matrix,
      procs,
      family: desc.isDictionary() ? str(desc.get("FontFamily")) : null,
      bold,
      italicAngle,
      fixedPitch: (num_("Flags") & 1) !== 0,
    };
    this.byStream.set(`type3:${num}`, program);
    this.byName.set(`Type3 (${num} 0 R)`, program);
  }

  /** The embeddable program behind a font name, if there is exactly one. */
  program(name: string): EmbedSource | null {
    return this.byName.get(name) ?? null;
  }

  /** Records that `ch` was drawn with glyph `gid` of `font`. */
  use(font: Font, name: string, ch: string, gid: number): void {
    const p = this.byName.get(name);
    if (!p || gid < 0) return;
    if (!p.started) {
      p.started = true;
      p.bold = font.isBold();
      p.italic = font.isItalic();
      const sp = font.encodeCharacter(32);
      if (sp > 0) {
        const w = font.advanceGlyph(sp, 0);
        if (w > 0 && w < 1.5) p.space = w;
      }
    }
    const key = `${name}|${gid}`;
    let advance = this.advances.get(key);
    if (advance === undefined) {
      advance = font.advanceGlyph(gid, 0);
      this.advances.set(key, advance);
    }
    let byGid = p.uses.get(ch);
    if (!byGid) p.uses.set(ch, (byGid = new Map()));
    const u = byGid.get(gid);
    if (u) u.count++;
    else byGid.set(gid, { advance, count: 1 });
  }

  /** The face for a base font name, built on first request (after every page has been read). */
  faceFor(baseName: string): EmbeddedFace | null {
    if (this.faces.has(baseName)) return this.faces.get(baseName)!;
    let face: Face | null = null;
    try {
      face = this.build(baseName);
    } catch {
      face = null;
    }
    this.faces.set(baseName, face);
    return face;
  }

  /** The TrueType files for every face that was used. */
  files(): EmbeddedFontFile[] {
    const out: EmbeddedFontFile[] = [];
    for (const f of this.faces.values()) {
      if (f) out.push({ family: f.family, bold: f.bold, italic: f.italic, fixedPitch: f.fixedPitch, data: f.data, fallback: f.fallback });
    }
    return out;
  }

  private build(baseName: string): Face | null {
    const programs = [...this.byStream.values()].filter((p) => p.baseName === baseName && p.uses.size > 0);
    if (programs.length === 0) return null;
    programs.sort((a, b) => b.total() - a.total());
    const parsed = new Map<Program, Parsed>();
    for (const p of programs) {
      try {
        parsed.set(p, parseProgram(p));
      } catch {
        // Unreadable subset: its characters fall back to another font.
      }
    }
    const primary = programs.find((p) => parsed.has(p));
    if (!primary) return null;
    const main = parsed.get(primary)!;
    if (![...parsed.values()].every((x) => embeddable(x.fsType))) return null;
    const upm = main.upm;

    // Each character takes its most used glyph.
    const choice = new Map<string, { p: Program; gid: number; use: Use }>();
    for (const p of programs) {
      if (!parsed.has(p)) continue;
      for (const [ch, byGid] of p.uses) {
        for (const [gid, use] of byGid) {
          const cur = choice.get(ch);
          if (!cur || use.count > cur.use.count) choice.set(ch, { p, gid, use });
        }
      }
    }
    const glyphs: TtfGlyph[] = [{ contours: [], advance: Math.round(upm / 2) }];
    const index = new Map<Program, Map<number, number>>();
    const cmap = new Map<number, number>();
    const widths = new Map<string, number>();
    let blank = 0;
    let inked = 0;
    let yMin = 0;
    let yMax = 0;
    for (const [ch, { p, gid, use }] of [...choice].sort((a, b) => a[0].codePointAt(0)! - b[0].codePointAt(0)!)) {
      const cp = ch.codePointAt(0)!;
      if (ch.length !== String.fromCodePoint(cp).length || cp === 0xfffd) continue;
      let byGid = index.get(p);
      if (!byGid) index.set(p, (byGid = new Map()));
      let g = byGid.get(gid);
      if (g === undefined) {
        const src = parsed.get(p)!;
        const contours = scaleContours(src.glyph(gid) ?? [], upm / src.upm);
        g = glyphs.length;
        glyphs.push({ contours, advance: use.advance * upm });
        byGid.set(gid, g);
        if (ch.trim()) {
          if (contours.length === 0) blank++;
          else inked++;
        }
        for (const c of contours) {
          for (const pt of c) {
            yMin = Math.min(yMin, pt.y);
            yMax = Math.max(yMax, pt.y);
          }
        }
      }
      cmap.set(cp, g);
      widths.set(ch, use.advance);
    }
    // Text drawn with blank glyphs (OCR "glyphless" fonts) must not become invisible in Word.
    if (inked === 0 || blank > inked) return null;
    // Word needs a space; most PDFs position words without drawing one.
    if (!cmap.has(0x20)) {
      const w = primary.space ?? (texSlot(baseName) ? 0.333 : 0.25);
      cmap.set(0x20, glyphs.length);
      glyphs.push({ contours: [], advance: w * upm });
      widths.set(" ", w);
    }
    if (!cmap.has(0xa0)) {
      cmap.set(0xa0, cmap.get(0x20)!);
      widths.set(" ", widths.get(" ")!);
    }
    const hyphen = cmap.get(0x2d);
    if (hyphen !== undefined) {
      // Soft and non-breaking hyphens look like the hyphen.
      for (const cp of [0xad, 0x2011]) {
        if (cmap.has(cp)) continue;
        cmap.set(cp, hyphen);
        widths.set(String.fromCodePoint(cp), widths.get("-")!);
      }
    }

    const named = classify(baseName, main, primary);
    // Word identifies a font by family name (at most 31 characters, here with the document's tag)
    // and style; a second font claiming the same slot is numbered.
    const tag = this.tag();
    const fit = (n: number) => {
      const suffix = `${n > 1 ? ` ${n}` : ""} ${tag}`;
      return named.family.slice(0, 31 - suffix.length).trim() + suffix;
    };
    let slot = { ...named, family: fit(1) };
    for (let n = 2; ; n++) {
      const key = `${slot.family.toLowerCase()}|${slot.bold}|${slot.italic}`;
      const owner = this.slots.get(key);
      if (owner === undefined) {
        this.slots.set(key, baseName);
        break;
      }
      if (owner === baseName) break;
      slot = { ...slot, family: fit(n) };
    }

    const ascent = Math.max(primary.ascent, (main.ascent ?? 0) / upm, yMax / upm, 0.5);
    const descent = Math.max(primary.descent, (main.descent ?? 0) / upm, -yMin / upm, 0.1);
    const data = buildTrueType({
      family: slot.family,
      bold: slot.bold,
      italic: slot.italic,
      unitsPerEm: upm,
      glyphs,
      cmap,
      ascent: Math.ceil(ascent * upm),
      descent: Math.ceil(descent * upm),
      weightClass: slot.bold ? 700 : 400,
      italicAngle: slot.italic ? main.italicAngle || -12 : 0,
      fixedPitch: main.fixedPitch,
      underlinePosition: main.underlinePosition ?? -0.1 * upm,
      underlineThickness: main.underlineThickness ?? 0.05 * upm,
      fsType: main.fsType === 0 ? 0 : 0x0008,
    });
    return {
      family: slot.family,
      bold: slot.bold,
      italic: slot.italic,
      // The value written into the font, rounded the same way.
      descent: Math.ceil(descent * upm) / upm,
      advance: (ch) => widths.get(ch) ?? null,
      fallback: null,
      data,
      fixedPitch: main.fixedPitch,
    };
  }
}
