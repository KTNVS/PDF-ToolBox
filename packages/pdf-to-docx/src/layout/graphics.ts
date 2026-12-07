import type { GraphicItem, PathItem, PathSeg, Point, Rect } from "../model.ts";
import { area, height, width } from "./geom.ts";

/** An axis-aligned line: a stroked segment or a thin filled rectangle. */
export interface Rule {
  orient: "h" | "v";
  /** Centre line position (y for horizontal, x for vertical). */
  pos: number;
  /** Extent along the line. */
  from: number;
  to: number;
  thickness: number;
  color: string;
  dashed: boolean;
  source: PathItem;
  /** Every path this rule was merged from. */
  sources: PathItem[];
  /** An edge of a filled cell, not a drawn line: it shapes a table but has no border. */
  invisible?: boolean;
}

/** A filled axis-aligned rectangle large enough to be a background. */
export interface Box {
  rect: Rect;
  color: string;
  alpha: number;
  /** Outline colour and width when the rectangle is also stroked. */
  stroke: { color: string; width: number } | null;
  source: PathItem;
}

export interface ClassifiedGraphics {
  rules: Rule[];
  boxes: Box[];
  /** Everything else: curves, polygons, images, rasters. */
  others: GraphicItem[];
  /** Graphics that carry nothing worth keeping (white page backgrounds). */
  ignored: Set<PathItem>;
}

const THIN = 2.5;

function polylines(segs: PathSeg[]): { pts: Point[]; closed: boolean }[] {
  const out: { pts: Point[]; closed: boolean }[] = [];
  let cur: { pts: Point[]; closed: boolean } | null = null;
  for (const s of segs) {
    if (s.op === "M") {
      cur = { pts: [s.p], closed: false };
      out.push(cur);
    } else if (s.op === "L") {
      if (!cur) {
        cur = { pts: [s.p], closed: false };
        out.push(cur);
      } else cur.pts.push(s.p);
    } else if (s.op === "Z") {
      if (cur) cur.closed = true;
    } else {
      return [];
    }
  }
  return out;
}

/** Returns the rectangle when a sub-path is an axis-aligned rectangle. */
function asRect(pts: Point[]): Rect | null {
  const p = [...pts];
  if (p.length === 5 && Math.abs(p[0]![0] - p[4]![0]) < 0.05 && Math.abs(p[0]![1] - p[4]![1]) < 0.05) p.pop();
  if (p.length !== 4) return null;
  for (let i = 0; i < 4; i++) {
    const a = p[i]!;
    const b = p[(i + 1) % 4]!;
    if (Math.abs(a[0] - b[0]) > 0.05 && Math.abs(a[1] - b[1]) > 0.05) return null;
  }
  const xs = p.map((q) => q[0]);
  const ys = p.map((q) => q[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function ruleFromRect(r: Rect, color: string, source: PathItem): Rule | null {
  const w = width(r);
  const h = height(r);
  if (h <= THIN && w > h * 3) return { orient: "h", pos: (r[1] + r[3]) / 2, from: r[0], to: r[2], thickness: Math.max(h, 0.1), color, dashed: false, source, sources: [source] };
  if (w <= THIN && h > w * 3) return { orient: "v", pos: (r[0] + r[2]) / 2, from: r[1], to: r[3], thickness: Math.max(w, 0.1), color, dashed: false, source, sources: [source] };
  return null;
}

/** Removes exact duplicates (same geometry and paint), which PDFs often contain. */
export function dedupe(items: GraphicItem[]): GraphicItem[] {
  const seen = new Set<string>();
  const out: GraphicItem[] = [];
  for (const g of items) {
    if (g.kind === "path") {
      const key =
        JSON.stringify(g.segs.map((s) => (s.op === "Z" ? "Z" : s.op === "C" ? [s.c1, s.c2, s.p] : s.p)).flat(2).map((v) => (typeof v === "number" ? Math.round(v * 10) : v))) +
        `|${g.fill?.color}|${g.stroke?.color}|${g.stroke?.width.toFixed(2)}`;
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(g);
  }
  return out;
}

export function classify(items: GraphicItem[], pageRect: Rect): ClassifiedGraphics {
  const rules: Rule[] = [];
  const boxes: Box[] = [];
  const others: GraphicItem[] = [];
  const ignored = new Set<PathItem>();
  const pageArea = area(pageRect);

  for (const g of items) {
    if (g.kind !== "path" || g.complex) {
      others.push(g);
      continue;
    }
    const subs = polylines(g.segs);
    if (subs.length === 0) {
      others.push(g);
      continue;
    }
    const found: Rule[] = [];
    const foundBoxes: Box[] = [];
    let ok = true;
    for (const sub of subs) {
      const rect = asRect(sub.pts);
      if (g.fill && rect) {
        const asRule = ruleFromRect(rect, g.fill.color, g);
        if (asRule) found.push(asRule);
        else if (width(rect) > 0.5 && height(rect) > 0.5) {
          foundBoxes.push({ rect, color: g.fill.color, alpha: g.fill.alpha, stroke: g.stroke ? { color: g.stroke.color, width: g.stroke.width } : null, source: g });
        }
        if (g.stroke && !asRule) {
          // A filled and stroked rectangle: its outline edges are rules too.
          const sw = g.stroke.width;
          found.push(
            { orient: "h", pos: rect[1], from: rect[0], to: rect[2], thickness: sw, color: g.stroke.color, dashed: !!g.stroke.dashes, source: g, sources: [g] },
            { orient: "h", pos: rect[3], from: rect[0], to: rect[2], thickness: sw, color: g.stroke.color, dashed: !!g.stroke.dashes, source: g, sources: [g] },
            { orient: "v", pos: rect[0], from: rect[1], to: rect[3], thickness: sw, color: g.stroke.color, dashed: !!g.stroke.dashes, source: g, sources: [g] },
            { orient: "v", pos: rect[2], from: rect[1], to: rect[3], thickness: sw, color: g.stroke.color, dashed: !!g.stroke.dashes, source: g, sources: [g] },
          );
        }
        continue;
      }
      if (g.stroke && !g.fill) {
        const sw = g.stroke.width;
        if (sw > THIN * 2) {
          ok = false;
          break;
        }
        const pts = sub.closed ? [...sub.pts, sub.pts[0]!] : sub.pts;
        for (let i = 0; i + 1 < pts.length; i++) {
          const a = pts[i]!;
          const b = pts[i + 1]!;
          const dashed = !!g.stroke.dashes;
          if (Math.abs(a[1] - b[1]) < 0.3 && Math.abs(a[0] - b[0]) > 0.3) {
            found.push({ orient: "h", pos: (a[1] + b[1]) / 2, from: Math.min(a[0], b[0]), to: Math.max(a[0], b[0]), thickness: sw, color: g.stroke.color, dashed, source: g, sources: [g] });
          } else if (Math.abs(a[0] - b[0]) < 0.3 && Math.abs(a[1] - b[1]) > 0.3) {
            found.push({ orient: "v", pos: (a[0] + b[0]) / 2, from: Math.min(a[1], b[1]), to: Math.max(a[1], b[1]), thickness: sw, color: g.stroke.color, dashed, source: g, sources: [g] });
          } else if (Math.abs(a[0] - b[0]) >= 0.3 || Math.abs(a[1] - b[1]) >= 0.3) {
            ok = false;
            break;
          }
        }
        if (!ok) break;
        continue;
      }
      ok = false;
      break;
    }
    if (!ok) {
      others.push(g);
      continue;
    }
    rules.push(...found);
    for (const b of foundBoxes) {
      // Page-sized white backgrounds carry no information.
      if (area(b.rect) > pageArea * 0.9 && b.color === "FFFFFF") {
        ignored.add(b.source);
        continue;
      }
      boxes.push(b);
    }
  }
  return { rules: mergeRules(rules), boxes, others, ignored };
}

/**
 * Joins collinear rules that touch (tables are often drawn one cell border at a time). Rules a
 * fraction of a point apart count as collinear, so they can come in any order along the line: two
 * radical overbars at 436.51 are not part of a third at 436.43 further right.
 */
function mergeRules(rules: Rule[]): Rule[] {
  let out: Rule[] = [...rules]
    .sort((a, b) => (a.orient === b.orient ? a.pos - b.pos || a.from - b.from : a.orient < b.orient ? -1 : 1))
    .map((r) => ({ ...r, sources: [...r.sources] }));
  const joins = (a: Rule, b: Rule) =>
    a.orient === b.orient && Math.abs(a.pos - b.pos) < 0.6 && b.from <= a.to + 1 && b.to >= a.from - 1 && Math.abs(a.thickness - b.thickness) < 0.3 && a.color === b.color && a.dashed === b.dashed;
  for (let changed = true; changed; ) {
    changed = false;
    const next: Rule[] = [];
    for (const r of out) {
      const host = next.find((h) => joins(h, r));
      if (!host) {
        next.push(r);
        continue;
      }
      host.from = Math.min(host.from, r.from);
      host.to = Math.max(host.to, r.to);
      for (const s of r.sources) if (!host.sources.includes(s)) host.sources.push(s);
      changed = true;
    }
    out = next;
  }
  return out;
}
