import type { ImageAsset, Inline, ListDef, ListLevelDef, MathNode, Paragraph, RunStyle } from "../doc.ts";

/** Helpers shared by the PPTX and ODP writers. */

/** A flattened piece of paragraph content: what both slide formats can express. */
export type Piece =
  | { kind: "text"; text: string; style: RunStyle; link: string | null }
  | { kind: "tab"; style: RunStyle }
  | { kind: "br" };

export interface TextDefaults {
  font: string;
  size: number;
  color: string;
}

export function plainStyle(d: TextDefaults, over: Partial<RunStyle> = {}): RunStyle {
  return {
    font: d.font,
    size: d.size,
    bold: false,
    italic: false,
    underline: "none",
    strike: false,
    color: d.color,
    shading: null,
    vertAlign: "baseline",
    charSpacing: 0,
    position: 0,
    smallCaps: false,
    scale: 100,
    rtl: false,
    ...over,
  };
}

const SUP: Record<string, string> = {
  "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
  "+": "⁺", "-": "⁻", "−": "⁻", "=": "⁼", "(": "⁽", ")": "⁾", n: "ⁿ", i: "ⁱ", "′": "′", "*": "*",
};
const SUB: Record<string, string> = {
  "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉",
  "+": "₊", "-": "₋", "−": "₋", "=": "₌", "(": "₍", ")": "₎", a: "ₐ", e: "ₑ", o: "ₒ", x: "ₓ", i: "ᵢ", j: "ⱼ",
  k: "ₖ", l: "ₗ", m: "ₘ", n: "ₙ", p: "ₚ", r: "ᵣ", s: "ₛ", t: "ₜ", u: "ᵤ", v: "ᵥ",
};

/** Script digits and signs where Unicode has them, else ^(...) / _(...). */
function script(text: string, map: Record<string, string>, mark: string): string {
  const chars = [...text];
  if (chars.length > 0 && chars.every((c) => map[c])) return chars.map((c) => map[c]).join("");
  return chars.length === 1 ? `${mark}${text}` : `${mark}(${text})`;
}

/** Wraps a compound operand in parentheses so the linear form reads unambiguously. */
function operand(text: string): string {
  return [...text].length <= 1 || /^[\p{L}\p{N}.]+$/u.test(text) || /^\(.*\)$/.test(text) ? text : `(${text})`;
}

/** An equation as linear Unicode text ("x² + y²", "(a+b)/2", "√(x)"): slides can't hold Office Math. */
export function mathText(nodes: MathNode[]): string {
  let out = "";
  for (const n of nodes) {
    switch (n.k) {
      case "r":
        out += n.text;
        break;
      case "f":
        out += `${operand(mathText(n.num))}/${operand(mathText(n.den))}`;
        break;
      case "rad": {
        const deg = n.deg ? mathText(n.deg) : "";
        const root = deg === "3" ? "∛" : deg === "4" ? "∜" : deg ? `${script(deg, SUP, "^")}√` : "√";
        out += `${root}${operand(mathText(n.e))}`;
        break;
      }
      case "sup":
        out += mathText(n.e) + script(mathText(n.sup), SUP, "^");
        break;
      case "sub":
        out += mathText(n.e) + script(mathText(n.sub), SUB, "_");
        break;
      case "subsup":
        out += mathText(n.e) + script(mathText(n.sub), SUB, "_") + script(mathText(n.sup), SUP, "^");
        break;
      case "acc":
        // Accents are combining marks: they follow the letter they sit on.
        out += mathText(n.e) + n.chr;
        break;
      case "nary":
        out += n.chr + (n.sub ? script(mathText(n.sub), SUB, "_") : "") + (n.sup ? script(mathText(n.sup), SUP, "^") : "") + " " + mathText(n.e);
        break;
      case "d":
        out += n.beg + mathText(n.e) + n.end;
        break;
      // Grids read row by row: cells apart, rows separated by semicolons (aligned rows by line breaks).
      case "m":
        out += n.rows.map((r) => r.map((c) => mathText(c)).join(" ")).join("; ");
        break;
      case "eqArr":
        out += n.rows.map((r) => r.map((piece) => mathText(piece)).join(" ")).join("\n");
        break;
      case "phant":
        break;
      case "bar": {
        const mark = String.fromCharCode(n.top ? 0x305 : 0x332);
        out += [...mathText(n.e)].map((c) => c + mark).join("");
        break;
      }
    }
  }
  return out;
}

type MathInline = Extract<Inline, { type: "math" }>;

/** The blank an equation shown as a picture leaves in its text: a no-break space as wide as the equation. */
export function mathBlank(i: MathInline & { box: [number, number, number, number] }, base: RunStyle): Extract<Inline, { type: "text" }> {
  // A space is about a quarter of the size.
  return { type: "text", text: "\u00a0", style: { ...base, size: i.size, charSpacing: i.box[2] - i.box[0] - 0.25 * i.size, vertAlign: "baseline", position: 0 } };
}

/**
 * Flattens a paragraph's inlines into text runs, tabs and line breaks. A link is an external URI,
 * or "#" and the name of a slide in the deck.
 */
export function pieces(inlines: Inline[], d: TextDefaults, link: string | null = null): Piece[] {
  const out: Piece[] = [];
  let last: RunStyle | null = null;
  for (const i of inlines) {
    if (i.type === "text") last = i.style;
    switch (i.type) {
      case "text":
        // A raised or lowered blank shows nothing, but would move its whole line in a fixed-height line.
        if (i.text) out.push({ kind: "text", text: i.text, style: i.text.trim() ? i.style : { ...i.style, vertAlign: "baseline", position: 0 }, link });
        break;
      case "tab":
        out.push({ kind: "tab", style: i.style });
        break;
      case "break":
        out.push({ kind: "br" });
        break;
      case "softHyphen":
        // Where the PDF hyphenated a word at a line's end. Slides can't count on soft hyphens
        // (PowerPoint ignores them), and the frame is fitted to the PDF's lines: break there.
        out.push({ kind: "text", text: "-", style: i.style, link }, { kind: "br" });
        break;
      case "bookmark":
      case "drawing":
        break;
      case "field":
        out.push({ kind: "text", text: i.placeholder, style: i.style, link });
        break;
      case "link": {
        const target = i.uri ? (/^(https?|mailto|ftp):/i.test(i.uri) ? i.uri : null) : i.anchor ? `#${i.anchor}` : null;
        out.push(...pieces(i.children, d, target ?? link));
        break;
      }
      case "footnoteRef":
      case "footnoteMark": {
        const mark = i.mark ?? (i.type === "footnoteRef" ? String(i.id) : "");
        if (mark) out.push({ kind: "text", text: mark, style: { ...i.style, vertAlign: "superscript", position: 0 }, link });
        break;
      }
      case "math": {
        if (i.picture && i.box) {
          const blank = mathBlank({ ...i, box: i.box }, last ?? plainStyle(d, { size: i.size, color: i.color }));
          out.push({ kind: "text", text: blank.text, style: blank.style, link });
          break;
        }
        const text = mathText(i.nodes);
        if (text) out.push({ kind: "text", text, style: plainStyle(d, { font: "Cambria Math", size: i.size, color: i.color }), link });
        break;
      }
    }
  }
  return out;
}

/** Text of a paragraph, for deciding whether it is empty. */
export function hasText(ps: Piece[]): boolean {
  return ps.some((p) => p.kind === "text" && p.text.trim() !== "");
}

/** Counts list items through the deck so numbers continue from frame to frame. */
export class Numbering {
  private readonly lists: Map<number, ListDef>;
  private readonly counters = new Map<number, number[]>();

  constructor(lists: ListDef[]) {
    this.lists = new Map(lists.map((l) => [l.numId, l]));
  }

  /** The level, the item's number (for bullets, 1) and its label ("3.", "(b)", "1.2.1"). */
  next(p: Paragraph): ListItem | null {
    if (!p.numbering) return null;
    const def = this.lists.get(p.numbering.numId);
    const level = def?.levels[p.numbering.level];
    if (!def || !level) return null;
    let counts = this.counters.get(def.numId);
    if (!counts) this.counters.set(def.numId, (counts = Array(9).fill(0)));
    const k = p.numbering.level;
    counts[k]!++;
    for (let j = k + 1; j < 9; j++) counts[j] = 0;
    const valueAt = (j: number) => (def.levels[j]?.start ?? 1) + Math.max(1, counts![j]!) - 1;
    const value = valueAt(k);
    // "%1.%2.%3": each number in its own level's format; `flat` keeps only this level's live.
    const number = (j: number) => listLabel({ ...(def.levels[j] ?? level), text: "%1" }, valueAt(j));
    const flat = compound(level) ? level.text.replace(/%(\d)/g, (_, d: string) => (Number(d) - 1 === k ? "%1" : number(Number(d) - 1))) : level.text;
    const label = compound(level) ? level.text.replace(/%(\d)/g, (_, d: string) => number(Number(d) - 1)) : listLabel(level, value);
    return { level, value, label, flat };
  }
}

export interface ListItem {
  level: ListLevelDef;
  value: number;
  /** The label as shown: "3.", "(b)", "1.2.1". */
  label: string;
  /** The level text with the levels above as literal text ("1.2.%1"), for one-level readers. */
  flat: string;
}

/**
 * A numbered level whose label is more than its own number and "." or ")": the numbers of the
 * levels above ("%1.%2") or a typed prefix ("3.%1"). Readers that number one level at a time
 * (slides, Markdown) set its label as text.
 */
export function compound(level: ListLevelDef): boolean {
  return level.format !== "bullet" && !/^\(?%\d[.)]?$/.test(level.text);
}

/** Number label pieces of a level text such as "%1." or "(%2)". */
export function labelParts(text: string): { prefix: string; suffix: string } {
  const m = /^(.*?)%\d(.*)$/.exec(text);
  return m ? { prefix: m[1]!, suffix: m[2]! } : { prefix: "", suffix: "." };
}

/** Images stored once each, under a numbered file name. */
export class MediaStore {
  readonly files = new Map<string, { name: string; data: Uint8Array; mime: string }>();

  add(image: ImageAsset): string {
    let f = this.files.get(image.key);
    if (!f) {
      f = { name: `image${this.files.size + 1}.${image.mime === "image/png" ? "png" : "jpeg"}`, data: image.data, mime: image.mime };
      this.files.set(image.key, f);
    }
    return f.name;
  }
}

/** Pixel size and resolution of a PNG or JPEG (96 dpi when the file doesn't say). */
export function imageInfo(data: Uint8Array): { width: number; height: number; dpiX: number; dpiY: number } {
  const u32 = (o: number) => ((data[o]! << 24) | (data[o + 1]! << 16) | (data[o + 2]! << 8) | data[o + 3]!) >>> 0;
  const u16 = (o: number) => (data[o]! << 8) | data[o + 1]!;
  let width = 0;
  let height = 0;
  let dpiX = 96;
  let dpiY = 96;
  if (data[0] === 0x89 && data[1] === 0x50) {
    width = u32(16);
    height = u32(20);
    let p = 8;
    while (p + 8 <= data.length) {
      const len = u32(p);
      const type = String.fromCharCode(data[p + 4]!, data[p + 5]!, data[p + 6]!, data[p + 7]!);
      if (type === "pHYs" && data[p + 16] === 1) {
        dpiX = Math.round(u32(p + 8) * 0.0254) || 96;
        dpiY = Math.round(u32(p + 12) * 0.0254) || 96;
      }
      if (type === "IDAT" || type === "IEND") break;
      p += 12 + len;
    }
  } else if (data[0] === 0xff && data[1] === 0xd8) {
    let p = 2;
    while (p + 4 < data.length) {
      if (data[p] !== 0xff) {
        p++;
        continue;
      }
      const marker = data[p + 1]!;
      const len = u16(p + 2);
      if (marker === 0xe0 && String.fromCharCode(data[p + 4]!, data[p + 5]!, data[p + 6]!, data[p + 7]!) === "JFIF") {
        const unit = data[p + 11];
        const x = u16(p + 12);
        const y = u16(p + 14);
        if (unit === 1 && x > 0 && y > 0) [dpiX, dpiY] = [x, y];
        else if (unit === 2 && x > 0 && y > 0) [dpiX, dpiY] = [Math.round(x * 2.54), Math.round(y * 2.54)];
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        height = u16(p + 5);
        width = u16(p + 7);
        break;
      }
      p += 2 + len;
    }
  }
  return { width, height, dpiX, dpiY };
}

/** Number with at most `digits` decimals, no exponent, no trailing zeros. */
export function num(v: number, digits = 3): string {
  if (!Number.isFinite(v)) return "0";
  const s = v.toFixed(digits);
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
}

/** The size of a paragraph's text (for empty paragraphs and line heights). */
export function paraSize(p: Paragraph, ps: Piece[], d: TextDefaults): number {
  for (const x of ps) if (x.kind === "text") return x.style.size;
  return p.markStyle?.size ?? d.size;
}

/** A frame holding one line of text doesn't wrap: Office fonts can run a little wider than the PDF's. */
export function singleLine(paragraphs: Paragraph[], height: number, d: TextDefaults): boolean {
  if (paragraphs.length !== 1) return false;
  const p = paragraphs[0]!;
  const ps = pieces(p.inlines, d);
  if (ps.some((x) => x.kind === "br")) return false;
  const size = paraSize(p, ps, d);
  const lh = p.line.rule === "auto" ? p.line.value * size * 1.2 : p.line.value;
  return height < lh * 1.5;
}


const ROMAN: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];

/** A list item's label as text: "•", "3.", "(b)", "iv)". Symbol-font bullets become "•". */
export function listLabel(level: ListLevelDef, value: number): string {
  if (level.format === "bullet") {
    const t = level.text || "•";
    return /^[\uf000-\uf0ff]$/.test(t) ? "•" : t;
  }
  let v = String(value);
  if (level.format === "lowerRoman" || level.format === "upperRoman") {
    let n = value;
    v = "";
    for (const [k, s] of ROMAN) while (n >= k) [v, n] = [v + s, n - k];
    if (level.format === "upperRoman") v = v.toUpperCase();
  } else if (level.format === "lowerLetter" || level.format === "upperLetter") {
    v = "";
    for (let k = Math.max(1, value); k > 0; k = Math.floor((k - 1) / 26)) v = String.fromCharCode(97 + ((k - 1) % 26)) + v;
    if (level.format === "upperLetter") v = v.toUpperCase();
  }
  const { prefix, suffix } = labelParts(level.text);
  return prefix + v + suffix;
}

/** Plain text of inlines: tabs, line breaks, footnote references as [n]; `math` writes equations. */
export function inlineText(inlines: Inline[], math: (nodes: MathNode[], display: boolean) => string): string {
  let out = "";
  for (const i of inlines) {
    if (i.type === "text") out += i.text;
    else if (i.type === "tab") out += "\t";
    else if (i.type === "break") out += "\n";
    else if (i.type === "field") out += i.placeholder;
    else if (i.type === "link") out += inlineText(i.children, math);
    else if (i.type === "footnoteRef") out += `[${i.mark ?? i.id}]`;
    else if (i.type === "math") out += math(i.nodes, i.display);
  }
  return out;
}
