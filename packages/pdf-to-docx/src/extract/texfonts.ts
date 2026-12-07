/**
 * TeX's Computer Modern / AMS fonts use their own 7-bit encodings, and many PDFs give no Unicode for
 * their glyphs. Extraction asks mupdf for the raw character code when the Unicode is unknown; these
 * tables turn those codes back into Unicode.
 */

export type TexKind =
  /** Math italic (OML): CMMI, CMMIB, LM math italic, tx/px math italic. */
  | "mi"
  /** Math symbols (OMS): CMSY, CMBSY. */
  | "sy"
  /** Math extension (OMX): CMEX big operators, delimiters, radicals, wide accents. */
  | "ex"
  /** AMS blackboard bold and symbols. */
  | "bb"
  | "ams"
  | "frak"
  | "script"
  /** TeX text fonts in OT1 encoding: CMR, CMBX, CMTI, CMSL, CMSS. */
  | "tx"
  /** TeX typewriter fonts (CMTT): OT1's typewriter variant, with ASCII where OT1 has other glyphs. */
  | "tt"
  /** TeX text fonts in T1 encoding with proper glyph names (cm-super, Latin Modern): nothing to remap. */
  | "t1"
  /** OpenType math fonts with proper Unicode (Latin Modern Math, STIX Two Math, Cambria Math). */
  | "umath";

const KINDS: [RegExp, TexKind][] = [
  [/^(cmmi|cmmib|lmmathitalic|lmmi|txmi|pxmi|rtxmi|ntxmi|newtxmi|zmi|eurm|eurb|mathitalic)/i, "mi"],
  [/^(cmsy|cmbsy|lmmathsymbols|lmsy|txsy|pxsy|ntxsy|newtxsy|zxsy|eusm|eusb)/i, "sy"],
  [/^(cmex|lmmathextension|lmex|txex|pxex|ntxex|newtxex|zxex|esint)/i, "ex"],
  [/^msbm/i, "bb"],
  [/^(msam|txsya|txsyb|pxsya|pxsyb|stmary|wasy)/i, "ams"],
  [/^(eufm|eufb|yfrak)/i, "frak"],
  [/^(rsfs|rsfso|boondox|zapfc)/i, "script"],
  [/(latinmodernmath|stixtwomath|stixmath|xitsmath|texgyre.*math|cambriamath|asanamath|firamath|garamondmath|libertinusmath|newcmmath)/i, "umath"],
  [/^(cmtt|cmsltt|cmitt|cmtcsc)/i, "tt"],
  [/^(cmr|cmbx|cmti|cmsl|cmss|cmcsc|cmb\d|cmdunh|cmfib|cmff|cmvtt)/i, "tx"],
  [/^(cmu|lmroman|lmsans|lmmono|lmr\d|lmbx|lmti|sfrm|sfbx|sfti|sfsl|sfss|sftt|sfcc|ec[a-z]{2}\d)/i, "t1"],
];

export function texKind(fontName: string): TexKind | null {
  const name = fontName.replace(/^[A-Z]{6}\+/, "").replace(/\s+/g, "");
  for (const [re, kind] of KINDS) if (re.test(name)) return kind;
  return null;
}

// OMX (cmex10), indexed by code 0x00-0x7F.
const OMX =
  "()[]⌊⌋⌈⌉{}⟨⟩|‖/\\" +
  "()()[]⌊⌋⌈⌉{}⟨⟩/\\" +
  "()[]⌊⌋⌈⌉{}⟨⟩/\\/\\" +
  "⎛⎞⎡⎤⎣⎦⎢⎥⎧⎫⎩⎭⎨⎬⎪⏐" +
  "⎝⎠⎜⎟⟨⟩⊔⊔∮∮⊙⊙⊕⊕⊗⊗" +
  "∑∏∫⋃⋂⨄⋀⋁∑∏∫⋃⋂⨄⋀⋁" +
  "∐∐̂̂̂̃̃̃[]⌊⌋⌈⌉{}" +
  "√√√√⎷│┌‖↑↓⏟⏟⏞⏞⇑⇓";

// OMS (cmsy10).
const OMS =
  "−·×∗÷⋄±∓⊕⊖⊗⊘⊙◯∘∙" +
  "≍≡⊆⊇≤≥⪯⪰∼≈⊂⊃≪≫≺≻" +
  "←→↑↓↔↗↘≃⇐⇒⇑⇓⇔↖↙∝" +
  "′∞∈∋△▽̸↦∀∃¬∅ℜℑ⊤⊥" +
  "ℵABCDEFGHIJKLMNO" +
  "PQRSTUVWXYZ∪∩⊎∧∨" +
  "⊢⊣⌊⌋⌈⌉{}⟨⟩|‖↕⇕\\≀" +
  "√⨿∇∫⊔⊓⊑⊒§†‡¶♣♢♡♠";

// OML (cmmi10): only the codes that aren't plain letters or digits.
const OML_LOW = "ΓΔΘΛΞΠΣΥΦΨΩαβγδϵζηθικλμνξπρστυϕχψω";
// Codes 0x2C, 0x2E and 0x2F (hook arrow, triangles) are left out: mupdf reports the font's real
// comma, period and slash with those same values.
const OML_PUNCT: Record<number, string> = {
  0x21: "ω", 0x22: "ε", 0x23: "ϑ", 0x24: "ϖ", 0x25: "ϱ", 0x26: "ς", 0x27: "φ",
  0x28: "↼", 0x29: "↽", 0x2a: "⇀", 0x2b: "⇁", 0x2d: "↪",
  0x3f: "⋆", 0x40: "∂", 0x5b: "♭", 0x5c: "♮", 0x5d: "♯", 0x5e: "⌣", 0x5f: "⌢", 0x60: "ℓ",
  0x7b: "ı", 0x7c: "ȷ", 0x7d: "℘", 0x7e: "⃗", 0x7f: "͡",
};

// OT1 (cmr10): control codes and the few ASCII slots that hold other glyphs.
const OT1_LOW = "ΓΔΘΛΞΠΣΥΦΨΩ" + "ﬀﬁﬂﬃﬄ" + "ıȷ`´ˇ˘¯˚¸ßæœøÆŒØ";
const OT1_ASCII: Record<number, string> = { 0x22: "”", 0x3c: "¡", 0x3e: "¿", 0x5c: "“", 0x7b: "–", 0x7c: "—", 0x7d: "˝", 0x7e: "˜", 0x7f: "¨" };
// OT1 typewriter (cmtt): arrows, a straight quote and Spanish marks instead of the ligatures.
const OT1_TT_LOW = "ΓΔΘΛΞΠΣΥΦΨΩ" + "↑↓'¡¿" + "ıȷ`´ˇ˘¯˚¸ßæœøÆŒØ";

/** MSBM capitals are blackboard bold. */
const BB: Record<string, string> = { C: "ℂ", H: "ℍ", N: "ℕ", P: "ℙ", Q: "ℚ", R: "ℝ", Z: "ℤ" };

/**
 * Math italic letters some PDFs' ToUnicode maps get wrong (an old glyph list): epsilon1 as "ǫ"
 * (o with ogonek) and mu as the micro sign.
 */
const OML_FIX: Record<string, string> = { "\u01eb": "\u03f5", "\u00b5": "\u03bc" };

/**
 * Delimiter pieces mupdf reports by their Adobe glyph names' private-use code points
 * (bracketlefttp → U+F8EE): the Unicode bracket pieces they are.
 */
const PIECES: Record<number, string> = {
  0xf8eb: "⎛", 0xf8ec: "⎜", 0xf8ed: "⎝", 0xf8f6: "⎞", 0xf8f7: "⎟", 0xf8f8: "⎠",
  0xf8ee: "⎡", 0xf8ef: "⎢", 0xf8f0: "⎣", 0xf8f9: "⎤", 0xf8fa: "⎥", 0xf8fb: "⎦",
  0xf8f1: "⎧", 0xf8f2: "⎨", 0xf8f3: "⎩", 0xf8f4: "⎪", 0xf8fc: "⎫", 0xf8fd: "⎬", 0xf8fe: "⎭",
  0xf8e6: "⏐", 0xf8f5: "⎮",
};

/**
 * Maps a character mupdf reported for a TeX font. `c` is either proper Unicode (mupdf knew the glyph)
 * or the raw code (it didn't). Codes that can't be real for the font are translated.
 */
export function remapTexChar(kind: TexKind, c: string): string {
  const cp = c.codePointAt(0)!;
  if (kind === "mi" && OML_FIX[c]) return OML_FIX[c];
  if (kind === "ex" && PIECES[cp]) return PIECES[cp];
  if (c === " " || cp > 0x7f) return c;
  switch (kind) {
    case "ex":
      return OMX[cp] ?? c;
    case "sy":
      // Calligraphic capitals are real letters, and | { } \ are what mupdf reports for the
      // font's named bar, braces and backslash. Everything else ASCII is a code.
      if ((cp >= 0x41 && cp <= 0x5a) || "|{}\\".includes(c)) return c;
      return OMS[cp] ?? c;
    case "mi":
      if (cp < 0x20) return OML_LOW[cp] ?? c;
      return OML_PUNCT[cp] ?? c;
    case "tx":
      if (cp < 0x20) return OT1_LOW[cp] ?? c;
      return OT1_ASCII[cp] ?? c;
    case "tt":
      if (cp < 0x20) return OT1_TT_LOW[cp] ?? c;
      return cp === 0x7f ? "¨" : c;
    case "bb":
      return BB[c] ?? (cp >= 0x41 && cp <= 0x5a ? String.fromCodePoint(0x1d538 + cp - 0x41) : c);
    default:
      return c;
  }
}

/** Fonts whose letters are mathematics (as opposed to TeX text set in Computer Modern). */
export const isMathKind = (k: TexKind | null | undefined): boolean =>
  k === "mi" || k === "sy" || k === "ex" || k === "bb" || k === "ams" || k === "frak" || k === "script" || k === "umath";
