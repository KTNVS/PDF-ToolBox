import type { GraphicItem, PathItem } from "../model.ts";
import type { Line, StyledChar } from "./lines.ts";

/** A footnote found at the foot of a page, matched to its mark in the body. */
export interface FoundNote {
  /** The mark as printed ("1", "*", "†"). */
  mark: string;
  /** The note's lines, mark included. */
  lines: Line[];
  /** The mark's characters at the start of the note's first line. */
  markChars: StyledChar[];
  /** The reference mark's characters in the body text. */
  refChars: StyledChar[];
}

export interface FootnoteResult {
  notes: FoundNote[];
  /** All lines of the footnote area (removed from the page flow). */
  lines: Set<Line>;
  /** The separator rule, when there is one. */
  separator: PathItem | null;
}

const MARK_RE = /^(\d{1,3}|[*†‡§¶‖#]{1,3}|[a-z])$/;

const raised = (c: StyledChar, line: Line) => line.baseline - c.oy > 0.2 * line.size || c.size < line.size * 0.8;

/** The mark at the start of a footnote line: raised or small digits/symbols. */
function leadingMark(line: Line): StyledChar[] | null {
  const ink = line.chars.filter((c) => c.c.trim());
  const out: StyledChar[] = [];
  for (const c of ink) {
    if (out.length > 0 && !(raised(c, line) && c.size <= out[0]!.size + 0.2)) break;
    if (out.length === 0 && !raised(c, line)) {
      // "1 Text" with an unraised number followed by a gap also marks a note.
      if (/\d/.test(c.c)) {
        const after = ink[ink.indexOf(c) + 1];
        if (after && after.x0 - c.x1 > 0.25 * line.size && !/\d/.test(after.c)) return [c];
      }
      return null;
    }
    out.push(c);
  }
  const text = out.map((c) => c.c).join("");
  return out.length && MARK_RE.test(text) ? out : null;
}

/**
 * Finds footnotes: smaller text at the foot of the page, each note starting with a mark that also
 * appears raised in the body above. Returns nothing unless every note on the page is matched.
 */
export function detectFootnotes(lines: Line[], graphics: GraphicItem[], pageHeight: number, bodySize: number): FootnoteResult | null {
  if (lines.length < 3) return null;
  const sorted = [...lines].sort((a, b) => a.baseline - b.baseline);
  // The block of small lines at the bottom of the page.
  const area: Line[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const l = sorted[i]!;
    if (l.size > bodySize * 0.92 || l.bbox[1] < pageHeight * 0.45) break;
    area.unshift(l);
  }
  if (area.length === 0) return null;
  const top = Math.min(...area.map((l) => l.bbox[1]));
  const left = Math.min(...area.map((l) => l.bbox[0]));
  // A short rule just above the notes separates them from the body.
  const separator =
    (graphics.find(
      (g): g is PathItem =>
        g.kind === "path" &&
        g.bbox[3] - g.bbox[1] < 1.5 &&
        g.bbox[3] <= top + 1 &&
        g.bbox[3] > top - 3 * area[0]!.size &&
        Math.abs(g.bbox[0] - left) < 6 &&
        g.bbox[2] - g.bbox[0] > 20 &&
        g.bbox[2] - g.bbox[0] < 260,
    ) as PathItem | undefined) ?? null;
  // Split into notes at each leading mark.
  const notes: FoundNote[] = [];
  for (const l of area) {
    const mark = leadingMark(l);
    if (mark) {
      notes.push({ mark: mark.map((c) => c.c).join(""), lines: [l], markChars: mark, refChars: [] });
      continue;
    }
    // A line continues the last note in its own column (notes in two columns share baselines).
    const overlaps = (n: FoundNote) => Math.min(n.lines[0]!.bbox[2], l.bbox[2]) > Math.max(n.lines[0]!.bbox[0], l.bbox[0]);
    const own = [...notes].reverse().find(overlaps) ?? notes[notes.length - 1];
    if (!own) return null;
    own.lines.push(l);
  }
  if (notes.length === 0) return null;
  // Each mark must appear raised in the body above, outside maths.
  const body = sorted.filter((l) => !area.includes(l) && l.bbox[3] <= top + 1);
  /** Where a note's reference is: the mark, raised, after a word (not an exponent like x² or 10³). */
  const findRef = (n: FoundNote, fromLine: number, fromChar: number): [number, number] | null => {
    for (let li = fromLine; li < body.length; li++) {
      const l = body[li]!;
      const ink = l.chars;
      const isRaised = (c: StyledChar | undefined) => !!c && l.baseline - c.oy > 0.2 * l.size && c.size < l.size * 0.85 && !c.math;
      for (let i = li === fromLine ? fromChar : 0; i < ink.length; i++) {
        const seq = ink.slice(i, i + n.mark.length);
        if (seq.length !== n.mark.length || seq.map((c) => c.c).join("") !== n.mark) continue;
        if (!seq.every(isRaised)) continue;
        // The whole raised run: "1" is not a reference inside a raised "12".
        const after = ink[i + n.mark.length];
        if (isRaised(after) && /[\p{L}\p{N}]/u.test(after!.c)) continue;
        const before = ink[i - 1];
        if (before && isRaised(before) && /[\p{L}\p{N}]/u.test(before.c)) continue;
        // Inside a TeX formula, or the exponent of a number or of a one-letter variable.
        if (before && before.font.tex && before.font.tex !== "tx" && before.font.tex !== "tt" && before.font.tex !== "t1") continue;
        if (before && /\p{N}/u.test(before.c)) continue;
        if (before && /\p{L}/u.test(before.c) && !/\p{L}/u.test(ink[i - 2]?.c ?? "")) continue;
        return [li, i];
      }
    }
    return null;
  };
  // References come in the notes' order; columns can upset that, so fall back to the whole body.
  let cursor: [number, number] = [0, 0];
  for (const n of notes) {
    const at = findRef(n, cursor[0], cursor[1]) ?? findRef(n, 0, 0);
    if (!at) return null;
    const [li, i] = at;
    n.refChars = body[li]!.chars.slice(i, i + n.mark.length);
    cursor = [li, i + n.mark.length];
  }
  return { notes, lines: new Set(area), separator };
}
