import type { Rect } from "../model.ts";
import { lineText, type Line, type StyledChar } from "./lines.ts";

export interface RepeatedBand {
  /** Lines of this band on each page (empty when the page doesn't have it). */
  perPage: Line[][];
  /** Page whose lines represent the band in the header/footer part. */
  representative: number;
  /**
   * Books: the representatives of the pages at even and at odd positions (0-based) when the two
   * differ (alternating running heads, page numbers at the outer edge).
   */
  alternate: [number, number] | null;
  /** The page number shown minus the page's source index, when the band shows the page number. */
  pageOffset: number | null;
  /** Characters of the page number and the page count, on every page. */
  fields: Map<StyledChar, "PAGE" | "NUMPAGES">;
}

export interface BandPage {
  lines: Line[];
  height: number;
  shapes: Rect[];
  /** Source page index. */
  index: number;
}

const normalize = (s: string) => s.replace(/\d+/g, "#").replace(/\s+/g, " ").trim().toLowerCase();

interface Token {
  from: number;
  to: number;
  text: string;
  /** Not glued to a letter or digit ("1lI" is no number). */
  whole: boolean;
}

function digitTokens(line: Line): Token[] {
  const cs = line.chars;
  const out: Token[] = [];
  const digit = (i: number) => /^\d$/.test(cs[i]?.c ?? "");
  for (let i = 0; i < cs.length; ) {
    if (!digit(i)) {
      i++;
      continue;
    }
    let j = i;
    while (digit(j)) j++;
    const glued = (k: number) => /[\p{L}\p{N}]/u.test(cs[k]?.c ?? "");
    out.push({ from: i, to: j, text: cs.slice(i, j).map((c) => c.c).join(""), whole: !glued(i - 1) && !glued(j) });
    i = j;
  }
  return out;
}

function modeOf<T>(values: T[]): T | undefined {
  const m = new Map<T, number>();
  let best: T | undefined;
  let n = 0;
  for (const v of values) {
    const k = (m.get(v) ?? 0) + 1;
    m.set(v, k);
    if (k > n) [best, n] = [v, k];
  }
  return best;
}

interface Occurrence {
  page: number;
  line: Line;
  tokens: Token[];
}

/**
 * Finds text repeated at the same place near the top or bottom of most pages (or of every other
 * page, as in books). A number in it becomes the page number when it follows the pages; it may then
 * sit a little further in than other running text, as LaTeX sets it.
 */
export function detectRepeated(pages: BandPage[], zone: "top" | "bottom"): RepeatedBand | null {
  const n = pages.length;
  if (n < 2) return null;
  // A table's header row repeats on every page too; it sits in a shaded cell or between rules.
  const inTable = (l: Line, shapes: Rect[]) => {
    const s = l.size;
    const boxed = shapes.some((r) => r[3] - r[1] > 2 && r[0] <= l.bbox[0] + 2 && r[2] >= l.bbox[2] - 2 && r[1] <= l.bbox[1] + 2 && r[3] >= l.bbox[3] - 2 && r[3] - r[1] < 4 * s);
    const ruled = (above: boolean) =>
      shapes.some((r) => r[3] - r[1] <= 2 && r[0] <= l.bbox[0] + 2 && r[2] >= l.bbox[2] - 2 && (above ? r[3] <= l.bbox[1] + 1 && r[3] > l.bbox[1] - 1.5 * s : r[1] >= l.bbox[3] - 1 && r[1] < l.bbox[3] + 1.5 * s));
    return boxed || (ruled(true) && ruled(false));
  };
  const near = (l: Line, h: number, f: number) => (zone === "top" ? l.bbox[3] < h * f : l.bbox[1] > h * (1 - f));
  const numberLine = (l: Line) => {
    const t = lineText(l).trim();
    return t.length <= 24 && /\d/.test(t) && (t.match(/\p{L}/gu)?.length ?? 0) <= 12;
  };
  const extended = new Set<Line>();
  const inZone = pages.map((p) =>
    p.lines.filter((l) => {
      if (inTable(l, p.shapes)) return false;
      if (near(l, p.height, 0.12)) return true;
      if (!near(l, p.height, 0.2) || !numberLine(l)) return false;
      extended.add(l);
      return true;
    }),
  );
  const edgeY = (o: { page: number; line: Line }) => (zone === "top" ? o.line.baseline : pages[o.page]!.height - o.line.baseline);
  const byKey = new Map<string, { page: number; line: Line }[]>();
  inZone.forEach((lines, page) => {
    for (const line of lines) {
      const key = normalize(lineText(line));
      if (!key) continue;
      let list = byKey.get(key);
      if (!list) byKey.set(key, (list = []));
      list.push({ page, line });
    }
  });
  // Enough pages: half of them, or half of the pages on one side of a book.
  const enough = (occ: Occurrence[]) => {
    const pagesWith = new Set(occ.map((o) => o.page));
    if (pagesWith.size >= Math.max(2, Math.ceil(n * 0.5))) return true;
    if (n < 4) return false;
    const side = occ[0]!.page % 2;
    if (occ.some((o) => o.page % 2 !== side)) return false;
    return pagesWith.size >= Math.max(2, Math.ceil(Math.floor((n + 1 - side) / 2) * 0.6));
  };

  interface Group {
    occ: Occurrence[];
    codes: ("PAGE" | "NUMPAGES" | null)[];
    offset: number | null;
  }
  const groups: Group[] = [];
  for (const [, all] of byKey) {
    // Same vertical position (relative to its edge): the 6 pt window with the most pages.
    const sorted = [...all].sort((a, b) => edgeY(a) - edgeY(b));
    let best: typeof all = [];
    for (let i = 0, j = 0; i < sorted.length; i++) {
      while (edgeY(sorted[i]!) - edgeY(sorted[j]!) > 6) j++;
      const w = sorted.slice(j, i + 1);
      if (new Set(w.map((o) => o.page)).size > new Set(best.map((o) => o.page)).size) best = w;
    }
    let occ: Occurrence[] = best.map((o) => ({ ...o, tokens: digitTokens(o.line) }));
    const count = occ[0]?.tokens.length ?? 0;
    if (occ.some((o) => o.tokens.length !== count)) continue;
    // A number that changes from page to page must be the page number: shown number minus page
    // index stays the same. Pages where it doesn't are left out.
    const codes: Group["codes"] = [];
    let offset: number | null = null;
    let ok = true;
    for (let k = 0; k < count && ok; k++) {
      const texts = occ.map((o) => o.tokens[k]!.text);
      if (texts.every((t) => t === texts[0])) {
        codes.push(null);
        continue;
      }
      if (offset !== null || occ.some((o) => !o.tokens[k]!.whole)) {
        ok = false;
        break;
      }
      const off = (o: Occurrence) => Number(o.tokens[k]!.text) - pages[o.page]!.index;
      offset = modeOf(occ.map(off))!;
      occ = occ.filter((o) => off(o) === offset);
      // What's left must differ from page to page, and earlier tokens must still be constant.
      if (new Set(occ.map((o) => o.tokens[k]!.text)).size < 2) ok = false;
      codes.push("PAGE");
    }
    if (!ok || occ.length === 0 || !enough(occ)) continue;
    for (let k = 0; k < count; k++) {
      if (codes[k] !== null) continue;
      const texts = occ.map((o) => o.tokens[k]!.text);
      if (!texts.every((t) => t === texts[0])) {
        ok = false;
        break;
      }
      // The page count, beside the page number ("Page 2 of 5").
      if (offset !== null && occ[0]!.tokens[k]!.whole && Number(texts[0]) === n) codes[k] = "NUMPAGES";
    }
    if (!ok) continue;
    // Lines set further in than the usual band are only page numbers.
    if (offset === null && occ.some((o) => extended.has(o.line))) continue;
    groups.push({ occ, codes, offset });
  }
  if (groups.length === 0) return null;

  // Running heads are the outermost text: a page whose line has other text beyond it (a label
  // above a repeated sample) doesn't have the band there. Groups left on too few pages drop out.
  let live = groups;
  for (let round = 0; round < 3; round++) {
    const accepted = new Set(live.flatMap((g) => g.occ.map((o) => o.line)));
    const outer = (page: number, l: Line) =>
      pages[page]!.lines.some((m) => !accepted.has(m) && (zone === "top" ? m.bbox[3] <= l.bbox[1] + 1 : m.bbox[1] >= l.bbox[3] - 1));
    let changed = false;
    const next: Group[] = [];
    for (const g of live) {
      const occ = g.occ.filter((o) => !outer(o.page, o.line));
      if (occ.length !== g.occ.length) changed = true;
      if (occ.length > 0 && enough(occ)) next.push({ ...g, occ });
      else changed = true;
    }
    live = next;
    if (!changed) break;
  }
  if (live.length === 0) return null;

  // One page number per document: groups numbering the pages differently keep their digits as text.
  const pageOffset = modeOf(live.filter((g) => g.offset !== null).map((g) => g.offset!)) ?? null;
  const fields = new Map<StyledChar, "PAGE" | "NUMPAGES">();
  for (const g of live) {
    if (g.offset !== pageOffset) continue;
    for (const o of g.occ) {
      g.codes.forEach((code, k) => {
        if (!code) return;
        const t = o.tokens[k]!;
        for (const c of o.line.chars.slice(t.from, t.to)) fields.set(c, code);
      });
    }
  }
  const accepted = new Set(live.flatMap((g) => g.occ.map((o) => o.line)));
  const keyOf = new Map<Line, string>();
  for (const g of live) for (const o of g.occ) keyOf.set(o.line, normalize(lineText(o.line)));
  const perPage = inZone.map((lines) => lines.filter((l) => accepted.has(l)).sort((a, b) => a.baseline - b.baseline || a.bbox[0] - b.bbox[0]));

  // Two pages show the band alike: the same lines in the same places (flush left, flush right or centred).
  const alike = (a: Line[], b: Line[]) =>
    a.length === b.length &&
    a.every((l, i) => {
      const m = b[i]!;
      return keyOf.get(l) === keyOf.get(m) && (Math.abs(l.bbox[0] - m.bbox[0]) < 3 || Math.abs(l.bbox[2] - m.bbox[2]) < 3 || Math.abs(l.bbox[0] + l.bbox[2] - m.bbox[0] - m.bbox[2]) < 6);
    });
  /** The page most others look like, and how many of `among` do. */
  const typical = (among: number[]): [number, number] => {
    let best = among[0]!;
    let score = -1;
    for (const i of among.slice(0, 60)) {
      const s = among.filter((j) => alike(perPage[i]!, perPage[j]!)).length + perPage[i]!.length / 100;
      if (s > score) [best, score] = [i, s];
    }
    return [best, Math.floor(score)];
  };
  const withBand = perPage.map((l, i) => (l.length ? i : -1)).filter((i) => i >= 0);
  const [representative] = typical(withBand);
  let alternate: [number, number] | null = null;
  const sides = [withBand.filter((i) => i % 2 === 0), withBand.filter((i) => i % 2 === 1)];
  if (n >= 4 && sides.every((s) => s.length >= 2)) {
    const [r0, s0] = typical(sides[0]!);
    const [r1, s1] = typical(sides[1]!);
    if (!alike(perPage[r0]!, perPage[r1]!) && s0 >= sides[0]!.length * 0.6 && s1 >= sides[1]!.length * 0.6) alternate = [r0, r1];
  }
  return { perPage, representative, alternate, pageOffset, fields };
}
