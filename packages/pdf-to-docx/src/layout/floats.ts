import type { Rect } from "../model.ts";
import type { Line } from "./lines.ts";
import { lineDescent } from "./vertical.ts";

/**
 * A float: a picture or boxed aside with text set beside it on one side (a CSS float, LaTeX's
 * wrapfigure). It is anchored with square wrapping, so the paragraphs around it stay whole and
 * keep flowing around it when edited.
 */
export interface Float {
  frame: Rect;
  /** The side of the text it sits on (a left float has the text on its right). */
  side: "left" | "right";
  /** The text column it was found in. */
  column: { x0: number; x1: number };
  /** Where the text beside it starts (left float) or ends (right float): Word's wrap edge. */
  edge: number;
  /**
   * How far in from the text column the text beside it is set: a left float pushes the lines'
   * start in this far, a right float pulls their (justified) end in this far.
   */
  inset: number;
  /** Top and bottom of the lines set beside it. */
  top: number;
  bottom: number;
  /** Gaps between the frame and the text (the writers' wrap distances). */
  dist: { top: number; bottom: number; left: number; right: number };
  /** What the caller found it from. */
  key?: unknown;
}

/** A frame that may be a float, and the page's other drawings and tables (see `findFloat`). */
export interface FloatCandidate {
  frame: Rect;
  others: Rect[];
}

/**
 * Lines beside a float as paragraph layout sees them: as if the float weren't there. A left
 * float's lines are moved left by `shift` (a copy, so they start at the column edge); `reach` is
 * how far past its text such a line would end without the float.
 */
const beside = new WeakMap<Line, { float: Float; side: "left" | "right"; edge: number; shift: number; reach: number }>();
export const besideFloat = (l: Line) => beside.get(l);

const textChars = (l: Line) => l.chars.filter((c) => c.c.trim());
const left = (l: Line) => textChars(l)[0]?.x0 ?? l.bbox[0];
const right = (l: Line) => textChars(l).at(-1)?.x1 ?? l.bbox[2];

/**
 * The float a frame makes, if two or more lines sit beside it, all on one side and close to it.
 * The frame may stand clear of the column's edge, and the text beside it may run on under it or
 * end before its foot. `lines` are the text column's; `others` are the page's other drawings and
 * tables: anything else beside the frame rules it out.
 */
export function findFloat(frame: Rect, lines: Line[], column: { x0: number; x1: number }, others: Rect[]): Float | null {
  const width = column.x1 - column.x0;
  const fw = frame[2] - frame[0];
  if (fw < 12 || fw > 0.6 * width || frame[3] - frame[1] < 12) return null;
  if (frame[0] < column.x0 - 4 || frame[2] > column.x1 + 4) return null;
  const inBand = (r: Rect) => r[1] < frame[3] - 1 && r[3] > frame[1] + 1;
  const sorted = lines
    .filter((l) => Math.abs(l.dir[1]) < 0.01 && l.dir[0] > 0 && textChars(l).length > 0 && l.bbox[2] > column.x0 && l.bbox[0] < column.x1)
    .sort((a, b) => a.baseline - b.baseline);
  const band = sorted.filter((l) => inBand(l.bbox));
  if (band.length < 2) return null;
  // The side is where the text is: all of it right of the frame, or all of it left.
  const side = band.every((l) => l.bbox[0] >= frame[2] + 1) ? "left" : band.every((l) => l.bbox[2] <= frame[0] - 1) ? "right" : null;
  if (!side) return null;
  const clear = (l: Line) => (side === "left" ? l.bbox[0] >= frame[2] + 1 : l.bbox[2] <= frame[0] - 1);
  if (others.some((r) => inBand(r) && r[2] > column.x0 && r[0] < column.x1)) return null;
  const i0 = sorted.indexOf(band[0]!);
  let i1 = sorted.indexOf(band[band.length - 1]!);
  // Lines just under the frame but still clear of it sit in its margin: beside it too.
  while (i1 + 1 < sorted.length && clear(sorted[i1 + 1]!) && sorted[i1 + 1]!.bbox[1] < frame[3] + 1.2 * sorted[i1 + 1]!.size) i1++;
  const set = sorted.slice(i0, i1 + 1);
  if (!set.every(clear)) return null;
  const size = Math.max(...set.map((l) => l.size));
  // The text beside: one block close to the frame.
  const edge =
    side === "left"
      ? Math.min(...set.map(left))
      : (() => {
          const lower = Math.max(...set.map(right));
          // Justified lines end at the edge; ragged ones somewhere short of it.
          const full = set.filter((l) => lower - right(l) < 1).length;
          return full >= 2 ? lower + 0.5 : lower + Math.min(3, (frame[0] - lower) / 2);
        })();
  const gap = side === "left" ? edge - frame[2] : frame[0] - edge;
  if (gap < 0 || gap > Math.max(30, 3 * size)) return null;
  // Text running on under the frame, if any, sets the column's edges; otherwise the column does
  // (its right edge has 2pt of slack past the text).
  const next = sorted[i1 + 1];
  const under = sorted
    .slice(i1 + 1, i1 + 4)
    .filter((l) => l.bbox[1] < frame[3] + 4 * l.size && (side === "left" ? left(l) < frame[2] - 1 : right(l) > frame[0] + 1));
  const inset =
    side === "left"
      ? edge - (under.length ? Math.min(...under.map(left)) : column.x0)
      : (under.length ? Math.max(...under.map(right)) : column.x1 - 2) - Math.max(...set.map(right));
  if (inset <= 0) return null;
  // Word wraps a line beside the frame when its line box overlaps the frame extended by the wrap
  // distances: the bottom one ends midway between the last line beside it and the next line (at
  // most a line below the frame). A next line beside something else needs no room.
  const pitches = set.slice(1).map((l, i) => l.baseline - set[i]!.baseline).sort((a, b) => a - b);
  const pitch = pitches[Math.floor(pitches.length / 2)] ?? set[0]!.size * 1.2;
  let bottom = 0;
  if (next && !clear(next)) {
    const lastTop = set[set.length - 1]!.baseline - pitch + lineDescent(set[set.length - 1]!);
    const nextTop = next.baseline - pitch + lineDescent(next);
    bottom = Math.min(pitch, Math.max(0, (lastTop + nextTop) / 2 - frame[3]));
  }
  return {
    frame,
    side,
    column,
    edge,
    inset,
    top: Math.min(...set.map((l) => l.bbox[1])),
    bottom: Math.max(...set.map((l) => l.bbox[3])),
    dist: { top: 0, bottom, left: side === "right" ? gap : 0, right: side === "left" ? gap : 0 },
  };
}

/**
 * Rows of a text column with the lines beside floats replaced by copies laid out as if the float
 * weren't there (see `besideFloat`). Only for the column the floats were found in.
 */
export function clearOfFloats(rows: Line[], floats: Float[], column: { x0: number; x1: number }): Line[] {
  const mine = floats.filter((f) => Math.abs(f.column.x0 - column.x0) < 0.5 && Math.abs(f.column.x1 - column.x1) < 0.5);
  if (mine.length === 0) return rows;
  return rows.map((l) => {
    const mid = (l.bbox[1] + l.bbox[3]) / 2;
    const f = mine.find((f) => mid > f.top && mid < f.bottom && (f.side === "left" ? l.bbox[0] >= f.frame[2] - 0.5 : l.bbox[2] <= f.frame[0] + 0.5));
    if (!f) return l;
    const shift = f.side === "left" ? f.inset : 0;
    const reach = f.inset;
    const copy: Line =
      shift === 0
        ? { ...l }
        : { ...l, bbox: [l.bbox[0] - shift, l.bbox[1], l.bbox[2] - shift, l.bbox[3]], chars: l.chars.map((c) => ({ ...c, x0: c.x0 - shift, x1: c.x1 - shift, ox: c.ox - shift })) };
    beside.set(copy, { float: f, side: f.side, edge: f.edge, shift, reach });
    return copy;
  });
}
