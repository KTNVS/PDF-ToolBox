/** A point of a TrueType outline: on the curve, or a quadratic control point. */
export interface QPoint {
  x: number;
  y: number;
  on: boolean;
}

export type Contour = QPoint[];

/** An affine transform [a, b, c, d, e, f]: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Transform = [number, number, number, number, number, number];

export const IDENTITY: Transform = [1, 0, 0, 1, 0, 0];

/**
 * Receives a PostScript-style outline (moves, lines, cubic curves) and produces TrueType contours:
 * cubic curves are approximated by quadratic ones, and contours are reversed into TrueType's
 * clockwise orientation.
 */
export class CubicPen {
  readonly contours: Contour[] = [];
  private cur: Contour | null = null;
  private x = 0;
  private y = 0;
  private readonly m: Transform;
  /** Largest allowed distance between a cubic curve and its quadratic replacement, in output units. */
  private readonly tolerance: number;

  constructor(m: Transform = IDENTITY, tolerance = 0.5) {
    this.m = m;
    this.tolerance = tolerance;
  }

  private map(x: number, y: number): [number, number] {
    const m = this.m;
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  }

  moveTo(x: number, y: number): void {
    this.close();
    const [px, py] = this.map(x, y);
    this.cur = [{ x: px, y: py, on: true }];
    this.x = x;
    this.y = y;
  }

  lineTo(x: number, y: number): void {
    if (!this.cur) this.moveTo(this.x, this.y);
    const [px, py] = this.map(x, y);
    this.cur!.push({ x: px, y: py, on: true });
    this.x = x;
    this.y = y;
  }

  curveTo(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number): void {
    if (!this.cur) this.moveTo(this.x, this.y);
    const [p0x, p0y] = this.map(this.x, this.y);
    const [p1x, p1y] = this.map(x1, y1);
    const [p2x, p2y] = this.map(x2, y2);
    const [p3x, p3y] = this.map(x3, y3);
    this.x = x3;
    this.y = y3;
    // The error of one quadratic stand-in is about √3/36 of the cubic's third difference, and
    // shrinks with the cube of the number of pieces.
    const d = Math.hypot(p3x - 3 * p2x + 3 * p1x - p0x, p3y - 3 * p2y + 3 * p1y - p0y);
    const n = Math.max(1, Math.min(16, Math.ceil(Math.cbrt((d * Math.sqrt(3)) / 36 / this.tolerance))));
    const at = (t: number): [number, number] => {
      const u = 1 - t;
      const a = u * u * u;
      const b = 3 * u * u * t;
      const c = 3 * u * t * t;
      const e = t * t * t;
      return [a * p0x + b * p1x + c * p2x + e * p3x, a * p0y + b * p1y + c * p2y + e * p3y];
    };
    const slope = (t: number): [number, number] => {
      const u = 1 - t;
      return [
        3 * u * u * (p1x - p0x) + 6 * u * t * (p2x - p1x) + 3 * t * t * (p3x - p2x),
        3 * u * u * (p1y - p0y) + 6 * u * t * (p2y - p1y) + 3 * t * t * (p3y - p2y),
      ];
    };
    for (let i = 0; i < n; i++) {
      const t0 = i / n;
      const t1 = (i + 1) / n;
      const h = (t1 - t0) / 3;
      const q0 = at(t0);
      const q3 = i === n - 1 ? ([p3x, p3y] as [number, number]) : at(t1);
      const d0 = slope(t0);
      const d1 = slope(t1);
      const q1x = q0[0] + h * d0[0];
      const q1y = q0[1] + h * d0[1];
      const q2x = q3[0] - h * d1[0];
      const q2y = q3[1] - h * d1[1];
      this.cur!.push({ x: (3 * (q1x + q2x) - q0[0] - q3[0]) / 4, y: (3 * (q1y + q2y) - q0[1] - q3[1]) / 4, on: false });
      this.cur!.push({ x: q3[0], y: q3[1], on: true });
    }
  }

  close(): void {
    const c = this.cur;
    this.cur = null;
    if (!c || c.length < 2) return;
    const first = c[0]!;
    const last = c[c.length - 1]!;
    if (last.on && Math.abs(last.x - first.x) < 1e-6 && Math.abs(last.y - first.y) < 1e-6) c.pop();
    if (c.length < 2) return;
    // PostScript outlines run counter-clockwise; TrueType's run clockwise.
    this.contours.push([c[0]!, ...c.slice(1).reverse()]);
  }

  finish(): Contour[] {
    this.close();
    return this.contours;
  }
}

/** Multiplies two transforms: applies `a`, then `b`. */
export function concat(a: Transform, b: Transform): Transform {
  return [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4],
    a[4] * b[1] + a[5] * b[3] + b[5],
  ];
}

export function transformContours(contours: Contour[], m: Transform): Contour[] {
  return contours.map((c) => c.map((p) => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5], on: p.on })));
}
