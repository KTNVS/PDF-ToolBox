import type { MathNode } from "../doc.ts";
import { isMathKind } from "../extract/texfonts.ts";
import type { PathItem } from "../model.ts";
import { mergeChars, type Line, type StyledChar } from "./lines.ts";

/**
 * Rebuilds mathematics from positioned glyphs: fractions, radicals, accents, big operators with
 * limits, and sub/superscripts. Structures spanning several baselines become single "math" pseudo
 * characters inside the text line they sit on (or a line of their own for display maths).
 */

/** A thin horizontal rule that may be a fraction bar or a radical's overbar. */
export interface MathRule {
  x0: number;
  x1: number;
  y: number;
  sources: PathItem[];
}

interface Item {
  x0: number;
  x1: number;
  /** Visual top and bottom (estimated for glyphs, measured for composites). */
  top: number;
  bottom: number;
  baseline: number;
  size: number;
  char: StyledChar | null;
  node: MathNode | null;
  /** Lines this item's characters came from. */
  lines: Set<Line>;
  consumed: boolean;
}

const NARY = "∑∏∐⋃⋂⨄⋀⋁⨁⨂⨀∫∬∭∮⨆⨅";
const INTEGRALS = "∫∬∭∮";
const RELATIONS = "=<>≤≥≠≈∼≃≡≅∝∈∉∋⊂⊃⊆⊇→←↔⇒⇐⇔↦≪≫≺≻⪯⪰⊢⊣∣,;:";
const SPACING_ACCENTS: Record<string, string> = {
  "ˆ": "̂", "^": "̂", "˜": "̃", "~": "̃", "¯": "̄", "˙": "̇", "¨": "̈",
  "´": "́", "`": "̀", "˘": "̆", "ˇ": "̌", "˚": "̊", "⃗": "⃗",
};
const isCombining = (c: string) => /^[̀-ͯ⃐-⃿]$/.test(c);

/**
 * Whether Computer Modern text fonts (CMR...) only appear in maths, as in papers set in Times:
 * then their digits, operators and Greek capitals are maths too.
 */
let cmIsMath = false;
export function setCmIsMath(v: boolean): void {
  cmIsMath = v;
}

/** Characters of maths fonts, plus the pseudo characters this module inserts. */
export function isMathChar(c: StyledChar): boolean {
  return !!c.math || isMathKind(c.font.tex) || (cmIsMath && c.font.tex === "tx");
}

/**
 * TeX extension-font glyphs (big operators, delimiters) and radical signs hang below their origin,
 * so their origin is not a baseline. They get no baseline of their own and sit on the row's.
 */
const hangs = (c: StyledChar) => c.font.tex === "ex" || isRadical(c);
/** Wide accents (extension-font hats and tildes) sit above their origin instead. */
const wideAccent = (c: StyledChar) => c.font.tex === "ex" && isCombining(c.c);
const charTop = (c: StyledChar) => (wideAccent(c) ? c.oy - 0.75 * c.size : hangs(c) ? c.oy - 0.1 * c.size : c.oy - 0.72 * c.size);
const charBottom = (c: StyledChar) => (wideAccent(c) ? c.oy : hangs(c) ? c.oy + 1.25 * c.size : c.oy + 0.22 * c.size);
const charBaseline = (c: StyledChar) => (hangs(c) ? NaN : c.oy);

function accentChar(c: StyledChar): string | null {
  if (isCombining(c.c)) return c.c;
  if (c.font.tex && SPACING_ACCENTS[c.c]) return SPACING_ACCENTS[c.c]!;
  return null;
}

/**
 * A glyph that is a radical sign: √, or a blank-mapped glyph of a TeX symbol font drawn tall (not
 * a space mupdf put in a gap after such a glyph, which takes its box).
 */
function isRadical(c: StyledChar): boolean {
  if (c.c === "√") return true;
  return (c.font.tex === "sy" || c.font.tex === "ex") && c.c === " " && !c.gap && c.y1 - c.y0 > c.size * 0.9;
}

/**
 * Whether a bar starts where a radical sign ends (or inside its right half), at the sign's height.
 * A fraction bar over a radical starts at the sign's left edge instead.
 */
function meetsSign(i: Item, rule: MathRule): boolean {
  const c = i.char!;
  return (Math.abs(i.x1 - rule.x0) <= 1.6 || (rule.x0 > cx(i) && rule.x0 - i.x0 < 1.1 * i.size)) && rule.y >= c.y0 - 2 && rule.y <= c.y1 + 1;
}

function itemOf(c: StyledChar, line: Line): Item {
  return { x0: hangs(c) ? c.ox : c.x0, x1: c.x1, top: charTop(c), bottom: charBottom(c), baseline: charBaseline(c), size: c.size, char: c, node: null, lines: new Set([line]), consumed: false };
}

function composite(node: MathNode, parts: Item[], baseline: number, size: number, extra: { x0: number; x1: number; top: number; bottom: number }[] = []): Item {
  const all = [...parts, ...extra];
  const lines = new Set<Line>();
  for (const p of parts) {
    p.consumed = true;
    for (const l of p.lines) lines.add(l);
  }
  return {
    x0: Math.min(...all.map((p) => p.x0)),
    x1: Math.max(...all.map((p) => p.x1)),
    top: Math.min(...all.map((p) => p.top)),
    bottom: Math.max(...all.map((p) => p.bottom)),
    baseline,
    size,
    char: null,
    node,
    lines,
    consumed: false,
  };
}

const cx = (i: { x0: number; x1: number }) => (i.x0 + i.x1) / 2;

/** Rows of items (by baseline) directly above or below a bar, used only while they belong to it alone. */
function exclusiveRows(
  items: Item[],
  all: StyledChar[],
  x0: number,
  x1: number,
  from: number,
  to: number,
  nearestFirst: "up" | "down",
  taken: (c: StyledChar, row: Item[]) => boolean = () => false,
): Item[] {
  const inRange = items.filter((i) => !i.consumed && cx(i) >= x0 - 0.6 && cx(i) <= x1 + 0.6 && i.baseline > Math.min(from, to) && i.baseline < Math.max(from, to));
  if (inRange.length === 0) return [];
  const rows: Item[][] = [];
  for (const i of [...inRange].sort((a, b) => a.baseline - b.baseline)) {
    const row = rows.find((r) => Math.abs(r[0]!.baseline - i.baseline) < 0.15 * Math.max(r[0]!.size, i.size));
    if (row) row.push(i);
    else rows.push([i]);
  }
  rows.sort((a, b) => (nearestFirst === "up" ? b[0]!.baseline - a[0]!.baseline : a[0]!.baseline - b[0]!.baseline));
  const out: Item[] = [];
  // The rows of a numerator or denominator touch: a row clear of them is the line before or after.
  let reach: number | null = null;
  for (const row of rows) {
    const b = row[0]!.baseline;
    const s = Math.max(...row.map((i) => i.size));
    const top = Math.min(...row.map((i) => i.top));
    const bottom = Math.max(...row.map((i) => i.bottom));
    if (reach !== null && (nearestFirst === "up" ? bottom < reach - 0.3 * s : top > reach + 0.3 * s)) break;
    // Any other ink on this baseline next to the bar means the row is running text, not ours
    // (a big operator's origin isn't a baseline: it hangs from it; ink already in a structure, or
    // that belongs to one, such as a neighbouring fraction, is maths).
    const intruder = all.some(
      (c) =>
        c.c.trim() && !hangs(c) && !row.some((i) => i.char === c) && Math.abs(c.oy - b) < 0.15 * s && cx(c) < x1 + 3 * s && cx(c) > x0 - 3 * s && (cx(c) < x0 - 0.6 || cx(c) > x1 + 0.6) && !taken(c, row),
    );
    if (intruder) break;
    out.push(...row);
    reach = nearestFirst === "up" ? Math.min(reach ?? top, top) : Math.max(reach ?? bottom, bottom);
  }
  // Big operators and delimiters hang from their origin, with no baseline of their own: they
  // belong to the rows whose baseline runs through them, on this side of the bar ((∑ₖ gₖ)²/T).
  const side = (i: Item) => (nearestFirst === "up" ? i.char!.oy < Math.max(from, to) : i.char!.oy > Math.min(from, to) - 0.5 * i.size);
  for (const i of items) {
    if (i.consumed || !i.char || !Number.isNaN(i.baseline) || cx(i) < x0 - 0.6 || cx(i) > x1 + 0.6 || !side(i)) continue;
    if (out.some((r) => r.baseline > i.char!.oy - 0.2 * i.size && r.baseline < i.char!.oy + 1.25 * i.size)) out.push(i);
  }
  return out;
}

export interface MathPass {
  lines: Line[];
  usedRules: Set<PathItem>;
}

/**
 * Finds mathematical structures on a page and folds them into the lines.
 * Lines whose characters all moved into structures disappear; others get pseudo characters.
 */
export function buildMath(lines: Line[], rules: MathRule[]): MathPass {
  const usedRules = new Set<PathItem>();
  const allChars = lines.flatMap((l) => l.chars);
  const texDoc = allChars.some((c) => isMathKind(c.font.tex));
  if (!texDoc && !allChars.some((c) => c.c === "√")) return { lines, usedRules };

  const items: Item[] = [];
  for (const l of lines) for (const c of l.chars) if (c.c.trim() || isRadical(c)) items.push(itemOf(c, l));
  const composites: Item[] = [];
  const live = () => [...items.filter((i) => !i.consumed), ...composites.filter((i) => !i.consumed)];

  // 1. Accents over a base: text accents merge into the letter, maths accents become structures.
  for (const a of items) {
    const chr = a.char ? accentChar(a.char) : null;
    if (!chr || a.consumed) continue;
    const width = a.x1 - a.x0;
    // Wide accents from the extension font have no baseline; their origin sits on the base's.
    const ay = a.char!.oy;
    const bases = items.filter(
      (i) => i !== a && !i.consumed && i.char && !accentChar(i.char) && i.baseline >= ay - 0.2 * a.size && i.baseline < ay + 1.3 * a.size &&
        Math.min(i.x1, a.x1) - Math.max(i.x0, a.x0) > 0.35 * Math.min(width, i.x1 - i.x0),
    );
    if (bases.length === 0) continue;
    const b0 = Math.min(...bases.map((b) => b.baseline));
    const base = bases.filter((b) => Math.abs(b.baseline - b0) < 0.15 * b.size).sort((p, q) => p.x0 - q.x0);
    const first = base[0]!;
    if (base.length === 1 && !isMathKind(first.char!.font.tex) && a.char!.font.tex !== "ex") {
      // é in OT1 text is "e" plus an accent glyph.
      first.char!.c = (first.char!.c + chr).normalize("NFC");
      a.consumed = true;
      a.char!.c = " ";
      continue;
    }
    a.consumed = true;
    composites.push(composite({ k: "acc", chr, e: parseRow(base) }, base, first.baseline, first.size, [a]));
    a.char!.c = " ";
  }

  // 2. Radicals and fractions, shortest bars first so inner structures are built before outer ones.
  // A fraction whose rows were refused for ink beside them is tried again once the others are
  // built: two fractions side by side share baselines (R(T)/T = O(1/√T)), and ink already in a
  // structure is maths, not running text.
  const itemOf_ = new Map<StyledChar, Item>();
  for (const i of items) if (i.char) itemOf_.set(i.char, i);
  const taken = (c: StyledChar) => !!itemOf_.get(c)?.consumed;
  // Ink that belongs to another structure isn't running text beside a bar, even before that
  // structure is built, when that structure sits beside the bar on the same line: what lies over
  // or under another bar at its height (fractions side by side, a radicand in one), and the limits
  // of a big operator the bar's line runs through. Structures on other lines still count: a row
  // they share with ours is another line of the display.
  const ops = items.filter((i) => i.char && NARY.includes(i.char.c) && (i.char.font.tex === "ex" || i.char.font.tex === "sy"));
  const apart = (a: { x0: number; x1: number }, b: { x0: number; x1: number }) => a.x0 >= b.x1 - 0.6 || a.x1 <= b.x0 + 0.6;
  // A script of the bar's own line isn't running text either, though it may share a baseline with
  // a numerator's subscript (θ* beside β₁ᵗ over a bar): a larger glyph at about the bar's height
  // ends just before the run of glyphs it is part of (the 1 of α_{t−1}), maybe through scripts of
  // scripts (the n of ∫ over ℝⁿ). Unless that run is the row's own continuation. Scripts of the
  // next line of text still count (t^{−½} under γ = β²/√β).
  const beside = (c: StyledChar, dir: -1 | 1) =>
    allChars.find(
      (p) =>
        p !== c && p.c.trim() && Math.abs(p.size - c.size) < 0.3 && Math.abs(p.oy - c.oy) < 0.1 * c.size &&
        (dir < 0 ? p.x1 > c.x0 - 0.3 * c.size && p.x1 < c.x0 + 0.5 : p.x0 < c.x1 + 0.3 * c.size && p.x0 > c.x1 - 0.5),
    );
  const runOf = (c: StyledChar): StyledChar[] => {
    const run = [c];
    for (const dir of [-1, 1] as const) {
      let cur = c;
      for (let n = 0; n < 30; n++) {
        const next = beside(cur, dir);
        if (!next || run.includes(next)) break;
        run.push(next);
        cur = next;
      }
    }
    return run;
  };
  /** The larger glyph a run of glyphs is a script of: it ends just before it, at another height. */
  const baseOf = (run: StyledChar[]) => {
    const first = run.reduce((a, b) => (b.x0 < a.x0 ? b : a));
    return allChars.find(
      (p) =>
        p.c.trim() && first.size < 0.85 * p.size && p.x1 > first.x0 - 0.3 * p.size && p.x1 < first.x0 + 0.5 &&
        (hangs(p) ? first.oy > p.oy - 0.5 * p.size && first.oy < p.oy + 2.5 * p.size : Math.abs(p.oy - first.oy) > 0.1 * p.size && Math.abs(p.oy - first.oy) < 0.6 * p.size),
    );
  };
  const onLine = (p: StyledChar, y: number) => (hangs(p) ? y > p.oy - 0.2 * p.size && y < p.oy + 1.5 * p.size : Math.abs(p.oy - y) < 0.75 * p.size);
  const script = (c: StyledChar, row: Item[], rule: MathRule) => {
    let run = runOf(c);
    if (run.some((r) => row.some((i) => i.char === r))) return false;
    for (let k = 0; k < 4; k++) {
      const base = baseOf(run);
      if (!base) return false;
      if (onLine(base, rule.y)) return true;
      run = runOf(base);
    }
    return false;
  };
  const elsewhere = (c: StyledChar, rule: MathRule, s: number) =>
    rules.some((r) => r !== rule && Math.abs(r.y - rule.y) < 0.5 * s && apart(r, rule) && cx(c) >= r.x0 - 0.6 && cx(c) <= r.x1 + 0.6 && Math.abs(c.oy - r.y) < 2.6 * c.size) ||
    ops.some(
      (op) =>
        c.size < op.size && apart(op, rule) && rule.y > op.char!.oy && rule.y < op.char!.oy + 1.5 * op.size &&
        cx(c) >= op.x0 - 0.3 * op.size && cx(c) <= op.x1 + 0.3 * op.size && c.oy > op.char!.oy - 1.6 * op.size && c.oy < op.char!.oy + 3 * op.size,
    );
  const retry: MathRule[] = [];
  const bars = [...rules].sort((a, b) => a.x1 - a.x0 - (b.x1 - b.x0));
  for (let pass = 0; pass < 2; pass++) {
    for (const rule of pass === 0 ? bars : retry) {
      const pool = live();
      const len = rule.x1 - rule.x0;
      // The radical sign whose right edge meets the bar (blank glyphs next to it stay as spaces).
      // Its overbar is the highest bar meeting it: a fraction at the start of the radicand
      // (√(g²/t)) meets it too, lower down.
      const signs = pool
        .filter((i) => i.char && isRadical(i.char) && meetsSign(i, rule) && !rules.some((r) => r !== rule && r.y < rule.y - 0.5 && meetsSign(i, r)))
        .sort((a, b) => Math.abs(a.x1 - rule.x0) - Math.abs(b.x1 - rule.x0));
      const rad = signs[0];
      if (rad) {
        const s = rad.size;
        // The radicand sits right under the bar: its tops are just below it (text further down isn't).
        const within = (i: Item) => i !== rad && cx(i) >= rule.x0 - 0.5 && cx(i) <= rule.x1 + 0.5;
        const inside = pool.filter((i) => within(i) && i.top >= rule.y - 0.3 * s && i.top <= rule.y + 0.75 * s);
        // So do the subscripts and lower limits hanging below its main row (β₂, ∑ⱼ₌₁): their tops
        // are above its baseline.
        const radicandBase = mainBaseline(inside);
        if (!Number.isNaN(radicandBase)) inside.push(...pool.filter((i) => within(i) && !inside.includes(i) && i.top > rule.y + 0.75 * s && i.top < radicandBase + 0.1 * s));
        if (inside.length > 0) {
          // An index sits in the crook of the sign, its baseline well below the overbar (TeX
          // raises it to 60% of the sign). Small type above the bar beside the sign belongs to the
          // line above: β₁ over √(1−β₂), the 10 of a ¹⁄₁₀ in the line of text before.
          const deg = pool.filter((i) => i !== rad && !inside.includes(i) && i.size < rad.size * 0.85 && cx(i) >= rad.x0 - 1 && cx(i) <= rad.x1 && i.baseline < rule.y + 0.6 * s && i.baseline > rule.y);
          const node: MathNode = { k: "rad", deg: deg.length ? parseRow(deg) : null, e: parseRow(inside) };
          composites.push(composite(node, [rad, ...inside, ...deg], radicandBase, rad.size, [{ x0: rule.x0, x1: rule.x1, top: rule.y - 0.5, bottom: rule.y }]));
          for (const src of rule.sources) usedRules.add(src);
          continue;
        }
      }
      // A fraction bar has its numerator just above and denominator just below, both within its width.
      const s = Math.max(5, ...pool.filter((i) => cx(i) >= rule.x0 && cx(i) <= rule.x1 && Math.abs(i.baseline - rule.y) < 30).map((i) => i.size));
      const inStructure = (c: StyledChar, row: Item[]) => taken(c) || elsewhere(c, rule, s) || script(c, row, rule);
      const num = exclusiveRows(pool, allChars, rule.x0, rule.x1, rule.y - 2.6 * s, rule.y - 0.06 * s, "up", inStructure);
      const den = exclusiveRows(pool, allChars, rule.x0, rule.x1, rule.y + 0.3 * s, rule.y + 2.6 * s, "down", inStructure);
      if (num.length === 0 || den.length === 0) {
        if (pass === 0) retry.push(rule);
        continue;
      }
      // Numerator and denominator are tight expressions; table rows have wide gaps between cells.
      const loose = (xs: Item[]) => {
        const sorted = [...xs].sort((a, b) => a.x0 - b.x0);
        return sorted.some((it, k) => k > 0 && it.x0 - Math.max(...sorted.slice(0, k).map((p) => p.x1)) > 1.5 * s);
      };
      if (loose(num) || loose(den)) continue;
      const width = (xs: Item[]) => Math.max(...xs.map((i) => i.x1)) - Math.min(...xs.map((i) => i.x0));
      const widest = Math.max(width(num), width(den));
      if (widest < len - 4 || widest > len + 3) continue;
      const mathy = [...num, ...den].some((i) => i.node || (i.char && (isMathKind(i.char.font.tex) || /\d/.test(i.char.c))));
      if (!mathy) continue;
      const size = Math.max(...[...num, ...den].map((i) => i.size));
      // Main-line baseline sits a quarter em below the bar (the maths axis), at the size of the
      // glyphs beside it on that line: a fraction in an exponent is script-sized (ϵ^{−½}), one in
      // running text text-sized. Without neighbours, the size of the type around it.
      const parts = new Set([...num, ...den].map((i) => i.char));
      const sizes = allChars
        .filter((c) => c.c.trim() && !hangs(c) && !parts.has(c) && c.size >= size - 0.3 && (c.x1 <= rule.x0 + 0.6 || c.x0 >= rule.x1 - 0.6) && c.x1 > rule.x0 - 2 * c.size && c.x0 < rule.x1 + 2 * c.size)
        .filter((c) => Math.abs(c.oy - (rule.y + 0.25 * c.size)) < 0.2 * c.size)
        .map((c) => c.size);
      const fs = sizes.length ? Math.max(...sizes) : Math.max(size, s);
      composites.push(composite({ k: "f", num: parseRow(num), den: parseRow(den) }, [...num, ...den], rule.y + 0.25 * fs, fs, [{ x0: rule.x0, x1: rule.x1, top: rule.y, bottom: rule.y }]));
      for (const src of rule.sources) usedRules.add(src);
    }
  }

  // 3. Big operators with limits above and below.
  for (const op of live()) {
    if (!op.char || !NARY.includes(op.char.c) || INTEGRALS.includes(op.char.c)) continue;
    if (op.char.font.tex !== "ex" && op.char.font.tex !== "sy") continue;
    const pool = live().filter((i) => i !== op);
    const w = op.x1 - op.x0;
    const y = op.char.oy;
    const s = op.size;
    // Limits are whole rows centred on the operator (text-style scripts sit to its right instead).
    const centredRow = (from: number, to: number) => {
      const band = pool.filter((i) => i.baseline > from && i.baseline < to && i.size < s && i.x1 > op.x0 - 3 * s && i.x0 < op.x1 + 3 * s);
      // Rows nearest the operator first; scripts of the main line are off-centre and skipped.
      const rows: Item[][] = [];
      for (const i of band) {
        const r = rows.find((q) => Math.abs(q[0]!.baseline - i.baseline) < 0.15 * i.size);
        if (r) r.push(i);
        else rows.push([i]);
      }
      rows.sort((a, b) => Math.abs(a[0]!.baseline - y) - Math.abs(b[0]!.baseline - y));
      for (const row of rows) {
        // Operators side by side have their limits on one baseline (∑ᵢ₌₁ ∑ₜ₌₁): each takes the
        // piece centred on it.
        const pieces: Item[][] = [];
        for (const i of [...row].sort((a, b) => a.x0 - b.x0)) {
          const last = pieces[pieces.length - 1];
          if (last && i.x0 - Math.max(...last.map((p) => p.x1)) < 0.25 * s) last.push(i);
          else pieces.push([i]);
        }
        for (const piece of pieces) {
          const rx0 = Math.min(...piece.map((i) => i.x0));
          const rx1 = Math.max(...piece.map((i) => i.x1));
          if (Math.abs((rx0 + rx1) / 2 - cx(op)) < 0.25 * Math.max(rx1 - rx0, w) + 1 && rx0 > op.x0 - 2.5 * s) return piece;
        }
      }
      return [];
    };
    const above = centredRow(y - 1.6 * s, y - 0.05 * s);
    const below = centredRow(y + 1.0 * s, y + 3 * s);
    if (above.length === 0 && below.length === 0) continue;
    const node: MathNode = {
      k: "nary",
      chr: op.char.c,
      sub: below.length ? parseRow(below) : null,
      sup: above.length ? parseRow(above) : null,
      e: [],
      limits: "undOvr",
    };
    composites.push(composite(node, [op, ...above, ...below], NaN, op.size));
  }

  // 4. Fold structures into the lines they sit on.
  const top = composites.filter((c) => !c.consumed);
  if (top.length === 0) return { lines: joinMathLines(lines.map((l) => ({ ...l, chars: [...l.chars] }))), usedRules };
  const consumedChars = new Set<StyledChar>();
  const collect = (i: Item) => {
    if (i.char) consumedChars.add(i.char);
  };
  for (const i of items) if (i.consumed) collect(i);
  const out = lines.map((l) => ({ ...l, chars: l.chars.filter((c) => !consumedChars.has(c)) }));
  for (const comp of top) {
    const hostBaseline = comp.baseline;
    const anyChar = [...comp.lines][0]?.chars.find((c) => c.c.trim()) ?? allChars[0]!;
    const pseudo: StyledChar = {
      ...anyChar,
      c: "￼",
      x0: comp.x0,
      x1: comp.x1,
      y0: comp.top,
      y1: comp.bottom,
      ox: comp.x0,
      oy: hostBaseline,
      size: comp.size,
      underline: false,
      strike: false,
      shading: null,
      link: null,
      math: comp.node!,
    };
    const near = (l: Line) => comp.x0 < l.bbox[2] + 3 * comp.size && comp.x1 > l.bbox[0] - 3 * comp.size && l.chars.some((c) => c.c.trim());
    // A structure without a baseline (a big operator) sits on the maths axis: its line's baseline
    // is a quarter em below its middle.
    const axis = (comp.top + comp.bottom) / 2 + 0.25 * comp.size;
    const host = Number.isNaN(hostBaseline)
      ? out.filter((l) => near(l) && l.baseline > comp.top && l.baseline < comp.bottom).sort((a, b) => Math.abs(a.baseline - axis) - Math.abs(b.baseline - axis))[0]
      : out.find((l) => near(l) && Math.abs(l.baseline - hostBaseline) < 0.35 * comp.size);
    if (host) pseudo.oy = host.baseline;
    else if (Number.isNaN(hostBaseline)) pseudo.oy = axis;
    if (host) {
      host.chars = mergeChars(host.chars, [pseudo]);
      host.bbox = [Math.min(host.bbox[0], comp.x0), Math.min(host.bbox[1], comp.top), Math.max(host.bbox[2], comp.x1), Math.max(host.bbox[3], comp.bottom)];
    } else {
      out.push({ id: -1, bbox: [comp.x0, comp.top, comp.x1, comp.bottom], baseline: hostBaseline, size: comp.size, chars: [pseudo], dir: [1, 0] });
    }
  }
  // Lines that lost characters get their baseline back from what remains.
  for (const l of out) {
    const ink = l.chars.filter((c) => c.c.trim() && !c.math && !hangs(c));
    if (ink.length === 0 || ink.length === l.chars.filter((c) => c.c.trim()).length) {
      if (ink.length === 0) continue;
    }
    const counts = new Map<number, number>();
    const big = Math.max(...ink.map((c) => c.size));
    for (const c of ink) if (c.size > big - 0.3) counts.set(Math.round(c.oy * 4) / 4, (counts.get(Math.round(c.oy * 4) / 4) ?? 0) + 1);
    let best = l.baseline;
    let n = -1;
    for (const [b, k] of counts) if (k > n) [best, n] = [b, k];
    if (!l.chars.some((c) => c.math)) l.baseline = best;
  }
  const kept = joinMathLines(out.filter((l) => l.chars.some((c) => c.c.trim())));
  // Tidy line boxes after characters moved out.
  for (const l of kept) {
    const ink = l.chars.filter((c) => c.c.trim());
    l.bbox = [Math.min(...ink.map((c) => c.x0)), Math.min(...ink.map((c) => (c.math ? c.y0 : Math.max(c.y0, c.oy - 1.05 * c.size)))), Math.max(...ink.map((c) => c.x1)), Math.max(...ink.map((c) => (c.math ? c.y1 : c.y1)))];
  }
  return { lines: kept, usedRules };
}

/**
 * Puts an equation's pieces back on one line: fragments holding only scripts join the line they
 * overlap, and maths pieces on the same baseline with small gaps join each other.
 */
function joinMathLines(lines: Line[]): Line[] {
  const merge = (host: Line, l: Line) => {
    // Prose on either side of a join is separated by a word space (stretched in justified text, up
    // to the largest gap joined here); maths is not.
    host.chars = mergeChars(host.chars, l.chars, (p, n) => !isMathChar(p) && !isMathChar(n), 0.9);
    host.bbox = [Math.min(host.bbox[0], l.bbox[0]), Math.min(host.bbox[1], l.bbox[1]), Math.max(host.bbox[2], l.bbox[2]), Math.max(host.bbox[3], l.bbox[3])];
  };
  // Maths, or bare TeX symbols (a bracket left behind when its neighbours moved into a fraction).
  const hasMath = (l: Line) => l.chars.some((c) => isMathChar(c)) || l.chars.every((c) => !c.c.trim() || (c.font.tex !== null && !/\p{L}/u.test(c.c)));
  let changed = true;
  while (changed) {
    changed = false;
    for (const l of lines) {
      const ink = l.chars.filter((c) => c.c.trim());
      if (ink.length === 0 || !hasMath(l)) continue;
      // Big operators, delimiters and radicals hang from their origin: they belong to the line
      // whose baseline runs through them.
      // So does one with its scripts beside it (an inline ∑ with its upper limit).
      const hangSize = Math.max(0, ...ink.filter(hangs).map((c) => c.size));
      const hangOnly = hangSize > 0 && ink.every((c) => hangs(c) || c.size < 0.85 * hangSize);
      const host = lines.find((h) => {
        if (h === l || !h.chars.some((c) => c.c.trim())) return false;
        const gap = Math.max(l.bbox[0] - h.bbox[2], h.bbox[0] - l.bbox[2]);
        if (hangOnly && h.chars.some((c) => !hangs(c) && c.c.trim())) {
          const top = Math.min(...ink.filter(hangs).map((c) => c.oy)) - 0.2 * l.size;
          const bottom = Math.max(...ink.filter(hangs).map((c) => Math.max(c.oy + 1.6 * l.size, c.y1)));
          if (h.baseline > top && h.baseline < bottom && gap < 1.2 * Math.max(l.size, h.size)) return true;
        }
        const scriptOnly = ink.every((c) => c.size < h.size * 0.85) && Math.abs(l.baseline - h.baseline) < 0.6 * h.size && l.bbox[0] < h.bbox[2] + 0.3 * h.size && l.bbox[2] > h.bbox[0] - 0.3 * h.size;
        // The limit beside a big operator in a display hangs as low as the operator's foot (∫₀).
        const limit = h.chars.some(
          (g) => hangs(g) && NARY.includes(g.c) && ink.every((c) => c.size < 0.85 * g.size) && l.bbox[0] >= g.x0 - 0.5 && l.bbox[0] <= g.x1 + 0.6 * g.size && l.baseline > g.oy && l.baseline < g.oy + 2.6 * g.size,
        );
        if (limit) return true;
        const sameLine =
          Math.abs(l.baseline - h.baseline) < 0.25 * Math.min(l.size, h.size) &&
          Math.max(l.bbox[0] - h.bbox[2], h.bbox[0] - l.bbox[2]) < 0.9 * Math.max(l.size, h.size) &&
          (hasMath(h) || hasMath(l));
        return scriptOnly || (sameLine && h.size >= l.size - 0.2);
      });
      if (!host) continue;
      merge(host, l);
      l.chars = [];
      changed = true;
    }
    lines = lines.filter((l) => l.chars.length > 0);
  }
  return lines;
}

function mainBaseline(items: Item[]): number {
  const known = items.filter((i) => !Number.isNaN(i.baseline));
  if (known.length === 0) return NaN;
  const largest = Math.max(...known.map((i) => i.size));
  const big = known.filter((i) => i.size >= largest - 0.3).sort((a, b) => a.x0 - b.x0);
  return big[0]!.baseline;
}

const DOUBLE_STRUCK: Record<string, string> = { ℂ: "C", ℍ: "H", ℕ: "N", ℙ: "P", ℚ: "Q", ℝ: "R", ℤ: "Z" };

function charNode(c: StyledChar): MathNode {
  const t = c.font.tex;
  // Blackboard letters: plain letter in Word's double-struck maths style (renders everywhere).
  const cp = c.c.codePointAt(0)!;
  if (DOUBLE_STRUCK[c.c] || (cp >= 0x1d538 && cp <= 0x1d551)) {
    const letter = DOUBLE_STRUCK[c.c] ?? String.fromCodePoint(0x41 + cp - 0x1d538);
    return { k: "r", text: letter, sty: "p", scr: "double-struck", nor: false };
  }
  const letter = /\p{L}/u.test(c.c);
  let sty: "i" | "p" | "b" | "bi" | null = null;
  let scr: "script" | "fraktur" | "double-struck" | null = null;
  if (letter) {
    if (t === "mi" || t === "umath") sty = c.font.bold ? "bi" : null;
    else if (t === "sy" && /[A-Z]/.test(c.c)) scr = "script";
    else if (t === "frak") scr = "fraktur";
    else if (t === "script") scr = "script";
    else sty = c.font.bold ? (c.font.italic ? "bi" : "b") : c.font.italic ? "i" : "p";
  } else if (c.font.bold) sty = "b";
  return { k: "r", text: c.c, sty, scr, nor: false };
}

function itemNodes(i: Item): MathNode[] {
  if (i.node) return [i.node];
  if (i.char?.math) return [i.char.math];
  return i.char ? [charNode(i.char)] : [];
}

/** Parses one horizontal expression: atoms on a main baseline with scripts attached. */
function parseRow(items: Item[]): MathNode[] {
  const list = items.filter((i) => i.node || i.char?.math || (i.char && i.char.c.trim())).sort((a, b) => a.x0 - b.x0);
  if (list.length === 0) return [];
  const main = mainBaseline(list);
  const mainSize = Math.max(...list.filter((i) => Math.abs(i.baseline - main) < 0.15 * i.size).map((i) => i.size), list[0]!.size);
  // Scripts are raised or lowered; small type shifted even a little is a script too (footnote sizes).
  const on = (i: Item) => {
    if (Number.isNaN(main) || Number.isNaN(i.baseline)) return true;
    const shift = Math.abs(i.baseline - main);
    if (shift > 0.3 * mainSize) return false;
    if (i.size < mainSize * 0.85 && shift > 0.08 * mainSize) return false;
    return shift <= 0.14 * mainSize;
  };
  const atoms: MathNode[] = [];
  let k = 0;
  while (k < list.length) {
    const it = list[k]!;
    let base: MathNode[];
    if (on(it)) {
      base = itemNodes(it);
      k++;
    } else base = [{ k: "r", text: "", sty: null, scr: null, nor: false }];
    const scripts: Item[] = [];
    while (k < list.length && !on(list[k]!)) scripts.push(list[k++]!);
    if (scripts.length === 0) {
      atoms.push(...base);
      continue;
    }
    const sup = scripts.filter((s) => s.baseline < main);
    const sub = scripts.filter((s) => s.baseline >= main);
    const last = base.pop();
    const e = last ? [last] : [];
    const sym = last && last.k === "r" ? last.text : "";
    if (last && NARY.includes(sym) && sym.length === 1) {
      // Scripts found here sit beside the operator, as TeX sets limits in running text (limits
      // centred above and below were taken as such before).
      atoms.push(...base, { k: "nary", chr: sym, sub: sub.length ? parseRow(sub) : null, sup: sup.length ? parseRow(sup) : null, e: [], limits: "subSup" });
    } else if (sup.length && sub.length) atoms.push(...base, { k: "subsup", e, sub: parseRow(sub), sup: parseRow(sup) });
    else if (sup.length) atoms.push(...base, { k: "sup", e, sup: parseRow(sup) });
    else atoms.push(...base, { k: "sub", e, sub: parseRow(sub) });
  }
  return finish(atoms);
}

/** Groups operator operands, pairs stretchy delimiters and merges adjacent runs. */
function finish(atoms: MathNode[]): MathNode[] {
  // n-ary operators take what follows them, up to a relation; an operator in there takes the rest
  // of that in turn (∑ᵢ ∑ₜ x).
  const out: MathNode[] = [];
  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i]!;
    out.push(a);
    if (a.k === "nary" && a.e.length === 0) {
      const e: MathNode[] = [];
      while (i + 1 < atoms.length) {
        const n = atoms[i + 1]!;
        if (n.k === "r" && n.text.length === 1 && RELATIONS.includes(n.text)) break;
        e.push(n);
        i++;
      }
      a.e = finish(e);
    }
  }
  return mergeRuns(out);
}

function mergeRuns(nodes: MathNode[]): MathNode[] {
  // Runs without letters (digits, operators) look the same in any style, so they join their neighbours.
  const neutral = (n: Extract<MathNode, { k: "r" }>) => !/\p{L}/u.test(n.text) && !n.nor;
  const out: MathNode[] = [];
  for (const n of nodes) {
    const prev = out[out.length - 1];
    if (n.k === "r" && n.text === "") continue;
    if (prev && prev.k === "r" && n.k === "r" && prev.nor === n.nor && prev.scr === n.scr && (prev.sty === n.sty || neutral(n) || neutral(prev))) {
      if (neutral(prev) && !neutral(n)) prev.sty = n.sty;
      prev.text += n.text;
    } else out.push(n.k === "r" ? { ...n } : n);
  }
  return out;
}

/** Builds the equation for a stretch of a line (inline maths) or a whole display line. */
export function mathFromChars(chars: StyledChar[], baseline: number): MathNode[] {
  // Structures sit on the line, except script-sized ones, which keep their own baseline (a
  // fraction in an exponent: ϵ^{−½}).
  const big = Math.max(0, ...chars.filter((c) => c.c.trim() || c.math).map((c) => c.size));
  const base = (c: StyledChar) => (!c.math ? charBaseline(c) : c.size < 0.85 * big ? c.oy : baseline);
  const items: Item[] = chars
    .filter((c) => c.c.trim() || c.math)
    .map((c) => ({ x0: c.x0, x1: c.x1, top: c.math ? c.y0 : charTop(c), bottom: c.math ? c.y1 : charBottom(c), baseline: base(c), size: c.size, char: c, node: null, lines: new Set(), consumed: false }));
  return parseRow(items);
}
