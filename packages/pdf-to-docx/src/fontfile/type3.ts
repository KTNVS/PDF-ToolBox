import { concat, CubicPen, IDENTITY, type Contour, type Transform } from "./outline.ts";

/**
 * Type 3 fonts whose glyphs are filled paths: Chrome and Edge (Skia) write OpenType CFF and
 * variable fonts this way, matplotlib its text. Each glyph procedure is read as a path and
 * becomes a TrueType outline. A glyph drawn any other way (an image, text, a form) has none.
 */
export interface Type3Font {
  upm: number;
  /** The outline for a character code; null when its procedure isn't a plain path. */
  glyph(code: number): Contour[] | null;
}

/** `matrix` is the font's FontMatrix; `procs` the glyph procedure for each character code. */
export function parseType3(matrix: number[], procs: Map<number, Uint8Array>): Type3Font {
  const [a = 0.001, b = 0, c = 0, d = 0.001, e = 0, f = 0] = matrix;
  const scale = Math.sqrt(Math.abs(a * d - b * c)) || 0.001;
  const upm = Math.max(16, Math.min(16384, Math.round(1 / scale)));
  // Glyph space to font units: the FontMatrix gives ems (and turns y-down glyphs upright).
  const toUnits: Transform = [a * upm, b * upm, c * upm, d * upm, e * upm, f * upm];
  const cache = new Map<number, Contour[] | null>();
  return {
    upm,
    glyph(code) {
      if (!cache.has(code)) {
        const data = procs.get(code);
        let outline: Contour[] | null = null;
        try {
          outline = data ? glyphOutline(data, toUnits) : null;
        } catch {
          outline = null;
        }
        cache.set(code, outline);
      }
      return cache.get(code)!;
    },
  };
}

type Seg = { op: "m" | "l"; x: number; y: number } | { op: "c"; x1: number; y1: number; x2: number; y2: number; x: number; y: number } | { op: "h" };

const isSpace = (b: number) => b === 0 || b === 9 || b === 10 || b === 12 || b === 13 || b === 32;
const isDelim = (b: number) => b === 40 || b === 41 || b === 60 || b === 62 || b === 91 || b === 93 || b === 123 || b === 125 || b === 47 || b === 37;
/** Operators that draw something other than a path: such a glyph can't be rebuilt. */
const UNSUPPORTED = new Set(["BI", "ID", "EI", "Do", "BT", "sh"]);

function glyphOutline(data: Uint8Array, toUnits: Transform): Contour[] | null {
  const pen = new CubicPen(toUnits);
  const nums: number[] = [];
  let ctm: Transform = IDENTITY;
  const saved: Transform[] = [];
  let path: Seg[] = [];
  // Current point and subpath start, in glyph space.
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let closed = false;
  const at = (x: number, y: number): [number, number] => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
  const move = (x: number, y: number) => {
    [cx, cy] = at(x, y);
    [sx, sy] = [cx, cy];
    closed = false;
    path.push({ op: "m", x: cx, y: cy });
  };
  // After h, drawing continues from the subpath's start.
  const reopen = () => {
    if (!closed) return;
    closed = false;
    path.push({ op: "m", x: sx, y: sy });
  };
  const line = (x: number, y: number) => {
    reopen();
    [cx, cy] = at(x, y);
    path.push({ op: "l", x: cx, y: cy });
  };
  const curve = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) => {
    reopen();
    const [ax, ay] = at(x1, y1);
    const [bx, by] = at(x2, y2);
    [cx, cy] = at(x3, y3);
    path.push({ op: "c", x1: ax, y1: ay, x2: bx, y2: by, x: cx, y: cy });
  };
  const fill = () => {
    for (const s of path) {
      if (s.op === "m") pen.moveTo(s.x, s.y);
      else if (s.op === "l") pen.lineTo(s.x, s.y);
      else if (s.op === "c") pen.curveTo(s.x1, s.y1, s.x2, s.y2, s.x, s.y);
      else pen.close();
    }
    pen.close();
    path = [];
  };

  let i = 0;
  const n = data.length;
  while (i < n) {
    const ch = data[i]!;
    if (isSpace(ch)) {
      i++;
      continue;
    }
    if (ch === 37) {
      // % comment
      while (i < n && data[i] !== 10 && data[i] !== 13) i++;
      continue;
    }
    if (ch === 43 || ch === 45 || ch === 46 || (ch >= 48 && ch <= 57)) {
      let j = i + 1;
      while (j < n && !isSpace(data[j]!) && !isDelim(data[j]!)) j++;
      nums.push(Number(String.fromCharCode(...data.subarray(i, j))));
      i = j;
      continue;
    }
    if (ch === 47) {
      // A name: an operand of an operator that doesn't draw.
      i++;
      while (i < n && !isSpace(data[i]!) && !isDelim(data[i]!)) i++;
      nums.push(NaN);
      continue;
    }
    if (ch === 40) {
      // A string (marked content or text): skip it, nested parentheses and escapes included.
      let depth = 0;
      for (; i < n; i++) {
        const b = data[i]!;
        if (b === 92) i++;
        else if (b === 40) depth++;
        else if (b === 41 && --depth === 0) break;
      }
      i++;
      nums.push(NaN);
      continue;
    }
    if (ch === 60 && data[i + 1] === 60) return null; // a dictionary: inline image or marked content
    if (ch === 60) {
      while (i < n && data[i] !== 62) i++;
      i++;
      nums.push(NaN);
      continue;
    }
    if (ch === 91 || ch === 93 || ch === 123 || ch === 125 || ch === 41 || ch === 62) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && !isSpace(data[j]!) && !isDelim(data[j]!)) j++;
    const op = String.fromCharCode(...data.subarray(i, j));
    i = j;
    const v = nums.splice(0);
    const k = v.length;
    if (UNSUPPORTED.has(op)) return null;
    switch (op) {
      case "q":
        saved.push(ctm);
        break;
      case "Q":
        ctm = saved.pop() ?? ctm;
        break;
      case "cm":
        if (k >= 6) ctm = concat(v.slice(k - 6) as Transform, ctm);
        break;
      case "m":
        if (k >= 2) move(v[k - 2]!, v[k - 1]!);
        break;
      case "l":
        if (k >= 2) line(v[k - 2]!, v[k - 1]!);
        break;
      case "c":
        if (k >= 6) curve(v[k - 6]!, v[k - 5]!, v[k - 4]!, v[k - 3]!, v[k - 2]!, v[k - 1]!);
        break;
      case "v": {
        // First control point at the current point (in glyph space before the CTM).
        if (k < 4) break;
        const inv = invert(ctm);
        const [px, py] = inv ? [inv[0] * cx + inv[2] * cy + inv[4], inv[1] * cx + inv[3] * cy + inv[5]] : [cx, cy];
        curve(px, py, v[k - 4]!, v[k - 3]!, v[k - 2]!, v[k - 1]!);
        break;
      }
      case "y":
        if (k >= 4) curve(v[k - 4]!, v[k - 3]!, v[k - 2]!, v[k - 1]!, v[k - 2]!, v[k - 1]!);
        break;
      case "re": {
        if (k < 4) break;
        const [x, y, w, h] = v.slice(k - 4) as [number, number, number, number];
        move(x, y);
        line(x + w, y);
        line(x + w, y + h);
        line(x, y + h);
        path.push({ op: "h" });
        closed = true;
        [cx, cy] = [sx, sy];
        break;
      }
      case "h":
        path.push({ op: "h" });
        closed = true;
        [cx, cy] = [sx, sy];
        break;
      case "f":
      case "F":
      case "f*":
      case "B":
      case "B*":
      case "b":
      case "b*":
        fill();
        break;
      case "n":
      case "S":
      case "s":
        // Stroked or clip-only paths have no area to fill.
        path = [];
        break;
      default:
        // d0, d1, colours, line styles, clipping (W, W*), marked content: nothing to draw.
        break;
    }
  }
  return clockwise(pen.finish());
}

function invert(m: Transform): Transform | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return null;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}

/**
 * TrueType outer contours run clockwise. A Type 3 glyph's direction depends on the font it came
 * from and on the FontMatrix's flip, so the glyph is turned so that its largest contour does.
 */
function clockwise(contours: Contour[]): Contour[] {
  const area = (c: Contour) => {
    let s = 0;
    for (let i = 0; i < c.length; i++) {
      const p = c[i]!;
      const q = c[(i + 1) % c.length]!;
      s += p.x * q.y - q.x * p.y;
    }
    return s / 2;
  };
  let big = 0;
  for (const c of contours) {
    const a = area(c);
    if (Math.abs(a) > Math.abs(big)) big = a;
  }
  return big > 0 ? contours.map((c) => [c[0]!, ...c.slice(1).reverse()]) : contours;
}
