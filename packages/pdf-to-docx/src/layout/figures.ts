import type { Drawing, ImageAsset, Paragraph, PictureChild, ShapeDrawing, ShapeStyle, TextBoxDrawing } from "../doc.ts";
import type { Char, Fragment, GraphicItem, ImageItem, PathItem, Rect } from "../model.ts";
import { area, contains, DisjointSet, expand, height, intersect, intersects, unionAll, width } from "./geom.ts";
import type { Box } from "./graphics.ts";
import { buildLines, dominantTag, lineText, type Line } from "./lines.ts";
import { charsToInlines, type RunOptions } from "./runs.ts";
import { lineDescent } from "./vertical.ts";

export interface PageRaster {
  /** Renders a page region to PNG; text is left out. */
  (region: Rect): { png: Uint8Array; width: number; height: number };
}

export interface FigureContext {
  run: Omit<RunOptions, "baseline" | "justified">;
  raster: PageRaster;
  hashBytes: (data: Uint8Array) => string;
  /** Paragraph defaults for text boxes. */
  emptyParagraph: () => Paragraph;
}

export interface PlacedDrawing {
  drawing: Drawing;
  /** Page position of the drawing's frame. */
  origin: [number, number];
  /** Area the drawing covers, labels included. */
  bbox: Rect;
  z: number;
}

/** Figures bigger than this are rasterised instead of drawn as shapes (Word slows down badly). */
const MAX_VECTOR_SEGMENTS = 6000;
const MAX_SHAPES = 1200;

/**
 * Rows of small identical dots (dotted leaders and borders drawn dot by dot) become one dotted line.
 */
export function mergeDotRuns(graphics: GraphicItem[]): GraphicItem[] {
  const dots = graphics.filter(
    (g): g is PathItem => g.kind === "path" && !g.complex && !!(g.fill || g.stroke) && width(g.bbox) <= 3 && height(g.bbox) <= 3 && width(g.bbox) > 0.1,
  );
  if (dots.length < 6) return graphics;
  const key = (g: PathItem) => `${Math.round(((g.bbox[1] + g.bbox[3]) / 2) * 2)}|${g.fill?.color ?? g.stroke?.color}|${Math.round(width(g.bbox) * 4)}`;
  const rows = new Map<string, PathItem[]>();
  for (const d of dots) {
    const k = key(d);
    let r = rows.get(k);
    if (!r) rows.set(k, (r = []));
    r.push(d);
  }
  const replaced = new Set<GraphicItem>();
  const added: PathItem[] = [];
  for (const row of rows.values()) {
    row.sort((a, b) => a.bbox[0] - b.bbox[0]);
    let run: PathItem[] = [];
    const flush = () => {
      if (run.length >= 6) {
        const first = run[0]!;
        const last = run[run.length - 1]!;
        const dot = width(first.bbox);
        const pitch = (last.bbox[0] - first.bbox[0]) / (run.length - 1);
        const y = (first.bbox[1] + first.bbox[3]) / 2;
        const h = height(first.bbox);
        added.push({
          kind: "path",
          id: first.id,
          z: first.z,
          segs: [{ op: "M", p: [first.bbox[0], y] }, { op: "L", p: [last.bbox[2], y] }],
          bbox: [first.bbox[0], y - h / 2, last.bbox[2], y + h / 2],
          fill: null,
          stroke: { color: first.fill?.color ?? first.stroke!.color, alpha: 1, width: h, dashes: [dot, Math.max(0.1, pitch - dot)], cap: "Butt", join: "Miter" },
          clip: null,
          complex: false,
        });
        for (const d of run) replaced.add(d);
      }
      run = [];
    };
    for (const d of row) {
      const prev = run[run.length - 1];
      if (prev && d.bbox[0] - prev.bbox[2] > Math.max(6, width(d.bbox) * 4)) flush();
      run.push(d);
    }
    flush();
  }
  if (replaced.size === 0) return graphics;
  return [...graphics.filter((g) => !replaced.has(g)), ...added].sort((a, b) => a.z - b.z);
}

function pathIsComplex(p: PathItem): boolean {
  if (p.complex) return true;
  if (p.clip) {
    // Clipped noticeably: shapes can't clip, so the figure must be rasterised.
    const a = area(p.bbox);
    if (a > 1 && area(intersect(p.bbox, p.clip)) < a * 0.97) return true;
  }
  return false;
}

function shapeFromPath(p: PathItem): ShapeDrawing | null {
  const pts: [number, number][] = [];
  for (const s of p.segs) {
    if (s.op === "C") pts.push(s.c1, s.c2, s.p);
    else if (s.op !== "Z") pts.push(s.p);
  }
  if (pts.length === 0) return null;
  const x0 = Math.min(...pts.map((q) => q[0]));
  const y0 = Math.min(...pts.map((q) => q[1]));
  const x1 = Math.max(...pts.map((q) => q[0]));
  const y1 = Math.max(...pts.map((q) => q[1]));
  const segs: ShapeDrawing["geometry"]["segs"] = p.segs.map((s) => {
    if (s.op === "Z") return { op: "Z" };
    if (s.op === "C") return { op: "C", x1: s.c1[0] - x0, y1: s.c1[1] - y0, x2: s.c2[0] - x0, y2: s.c2[1] - y0, x: s.p[0] - x0, y: s.p[1] - y0 };
    return { op: s.op, x: s.p[0] - x0, y: s.p[1] - y0 };
  });
  let stroke: ShapeStyle["stroke"] = null;
  if (p.stroke) {
    const d = p.stroke.dashes;
    let dash: "solid" | "dash" | "dot" | "dashDot" | "lgDash" = "solid";
    if (d && d.length > 0) {
      const on = d[0]!;
      const w = p.stroke.width;
      dash = d.length >= 4 ? "dashDot" : on <= w * 1.5 ? "dot" : on > w * 6 ? "lgDash" : "dash";
    }
    stroke = {
      color: p.stroke.color,
      alpha: p.stroke.alpha,
      width: p.stroke.width,
      dash,
      cap: p.stroke.cap === "Round" ? "round" : p.stroke.cap === "Square" ? "square" : "flat",
      join: p.stroke.join === "Round" ? "round" : p.stroke.join === "Bevel" ? "bevel" : "miter",
      ...(d && d.length >= 2 ? { custom: d.length % 2 ? [...d, ...d] : d } : {}),
    };
  }
  return {
    kind: "shape",
    x: x0,
    y: y0,
    width: x1 - x0,
    height: y1 - y0,
    geometry: { segs },
    style: { fill: p.fill ? { color: p.fill.color, alpha: p.fill.alpha } : null, stroke },
    placement: { kind: "inline" },
  };
}

function imageAsset(img: ImageItem, ctx: FigureContext): ImageAsset {
  return { key: ctx.hashBytes(img.data), data: img.data, mime: img.mime };
}

/** A picture for an image item: frame, crop and rotation. */
export function pictureOf(img: ImageItem, ctx: FigureContext): PictureChild {
  const rotated = img.rotation === 90 || img.rotation === 270;
  // Unrotated frame size, centred on the drawn bounds.
  const w = rotated ? height(img.bbox) : width(img.bbox);
  const h = rotated ? width(img.bbox) : height(img.bbox);
  const cxv = (img.bbox[0] + img.bbox[2]) / 2;
  const cyv = (img.bbox[1] + img.bbox[3]) / 2;
  let crop: PictureChild["crop"] = null;
  let fx = cxv - w / 2;
  let fy = cyv - h / 2;
  let fw = w;
  let fh = h;
  const vis = img.visible;
  if (!rotated && img.rotation === 0 && (vis[0] > img.bbox[0] + 0.5 || vis[1] > img.bbox[1] + 0.5 || vis[2] < img.bbox[2] - 0.5 || vis[3] < img.bbox[3] - 0.5)) {
    const bw = width(img.bbox);
    const bh = height(img.bbox);
    const top = (vis[1] - img.bbox[1]) / bh;
    const bottom = (img.bbox[3] - vis[3]) / bh;
    crop = {
      left: (vis[0] - img.bbox[0]) / bw,
      right: (img.bbox[2] - vis[2]) / bw,
      top: img.flipV ? bottom : top,
      bottom: img.flipV ? top : bottom,
    };
    fx = vis[0];
    fy = vis[1];
    fw = width(vis);
    fh = height(vis);
  }
  return {
    kind: "picture",
    image: imageAsset(img, ctx),
    width: fw,
    height: fh,
    crop,
    rotation: img.rotation,
    flipH: img.flipH,
    flipV: img.flipV,
    x: fx,
    y: fy,
    placement: { kind: "inline" },
    description: "",
  };
}

/** A borderless text box holding one line of text, positioned so its baseline matches the PDF. */
export function textBoxForLine(line: Line, ctx: FigureContext): TextBoxDrawing {
  const lh = line.size * 1.25;
  const d = lineDescent(line);
  const chars = line.chars;
  const p = ctx.emptyParagraph();
  p.line = { rule: "exact", value: lh };
  p.inlines = charsToInlines(chars, { ...ctx.run, baseline: line.baseline, justified: false });
  const x0 = line.bbox[0];
  const w = width(line.bbox) + Math.max(2, line.size * 0.3);
  return {
    kind: "textbox",
    x: x0,
    y: line.baseline - lh + d,
    width: w,
    height: lh,
    rotation: 0,
    blocks: [p],
    vertical: "horz",
    fill: null,
    border: null,
    placement: { kind: "inline" },
  };
}

/** A text box for a rotated fragment. */
export function textBoxForRotated(frag: Fragment, ctx: FigureContext): TextBoxDrawing | null {
  const [dx, dy] = frag.dir;
  const all = frag.spans.flatMap((s) => s.chars);
  if (all.length === 0) return null;
  // Lay the characters out in the text's own frame: positions along the writing direction, on one
  // baseline. A glyph's advance comes from its upright box, the box of its quad turned by the angle.
  const pos = (c: Char) => c.ox * dx + c.oy * dy;
  const u0 = Math.min(...all.map(pos));
  const [ac, as] = [Math.abs(dx), Math.abs(dy)];
  const det = ac * ac - as * as;
  const steps = all.slice(1).map((c, i) => pos(c) - pos(all[i]!)).filter((d) => d > 0);
  const fallback = steps.length ? steps.sort((a, b) => a - b)[steps.length >> 1]! : frag.size / 2;
  const advance = (c: Char) => {
    const a = Math.abs(det) > 0.3 ? (ac * (c.x1 - c.x0) - as * (c.y1 - c.y0)) / det : NaN;
    return a > 0 ? a : fallback;
  };
  const spans = frag.spans.map((s) => ({
    ...s,
    chars: s.chars.map((c) => {
      const x = pos(c) - u0;
      return { ...c, ox: x, oy: 0, x0: x, x1: x + advance(c), y0: -0.8 * s.size, y1: 0.2 * s.size };
    }),
  }));
  const flat = spans.flatMap((s) => s.chars);
  // Text length along the writing direction.
  const along = Math.max(...flat.map((c) => c.x1)) - Math.min(...flat.map((c) => c.x0));
  const { lines } = buildLines([{ ...frag, dir: [1, 0], baseline: 0, spans, bbox: [0, -0.8 * frag.size, along, 0.2 * frag.size] }]);
  const line = lines[0];
  if (!line) return null;
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  const rotation = ((Math.round(angle) % 360) + 360) % 360;
  const chars = line.chars;
  const across = frag.size * 1.25;
  const p = ctx.emptyParagraph();
  p.line = { rule: "exact", value: across };
  p.inlines = charsToInlines(chars, { ...ctx.run, baseline: 0, justified: false });
  // Room to spare (the box is centred, unfilled and unbordered): Word's font can run longer than
  // the PDF's, and LibreOffice wraps vertical text despite wrap="none".
  const w = along * 1.15 + frag.size;
  const ccx = (frag.bbox[0] + frag.bbox[2]) / 2;
  const ccy = (frag.bbox[1] + frag.bbox[3]) / 2;
  // Quarter turns use vertical text in an upright box, which every reader supports.
  if (rotation === 90 || rotation === 270) {
    return {
      kind: "textbox",
      x: ccx - across / 2,
      y: ccy - w / 2,
      width: across,
      height: w,
      rotation: 0,
      blocks: [p],
      vertical: rotation === 90 ? "vert" : "vert270",
      fill: null,
      border: null,
      placement: { kind: "inline" },
    };
  }
  return {
    kind: "textbox",
    x: ccx - w / 2,
    y: ccy - across / 2,
    width: w,
    height: across,
    rotation,
    blocks: [p],
    vertical: "horz",
    fill: null,
    border: null,
    placement: { kind: "inline" },
  };
}

interface Item {
  bbox: Rect;
  z: number;
  g: GraphicItem;
}

/**
 * Groups the page's remaining graphics into figures and absorbs nearby label text.
 * Returns the drawings (unplaced) and the lines and rotated fragments they consumed.
 */
export function buildFigures(
  graphics: GraphicItem[],
  boxes: Box[],
  lines: Line[],
  rotated: Fragment[],
  ctx: FigureContext,
  pageArea: number,
): { drawings: PlacedDrawing[]; usedLines: Set<Line>; backgrounds: PlacedDrawing[] } {
  const usedLines = new Set<Line>();
  const drawings: PlacedDrawing[] = [];
  const backgrounds: PlacedDrawing[] = [];

  // Boxes behind running text are backgrounds, drawn behind the text on their own.
  const boxSources = new Set(boxes.map((b) => b.source));
  const items: Item[] = [];
  for (const g of graphics) {
    if (g.kind === "path" && boxSources.has(g)) {
      const box = boxes.find((b) => b.source === g)!;
      const textInside = lines.filter((l) => contains(expand(box.rect, 1), l.bbox, 0));
      const paragraphLike = textInside.filter((l) => width(l.bbox) > width(box.rect) * 0.3 || lineText(l).length > 30);
      if (paragraphLike.length > 0) {
        const shape = shapeFromPath(g);
        if (shape) backgrounds.push({ drawing: shape, origin: [shape.x, shape.y], bbox: g.bbox, z: g.z });
        continue;
      }
    }
    if (g.kind === "image") {
      const textOver = lines.filter((l) => contains(g.visible, l.bbox, 1));
      if (textOver.length >= 3) {
        backgrounds.push({ ...imageDrawing(g, ctx), bbox: g.visible, z: g.z });
        continue;
      }
    }
    // A path's extent is what its clip leaves visible (plot curves run past the axes).
    const box = g.kind === "image" ? g.visible : g.kind === "path" && g.clip ? intersect(g.bbox, g.clip) : g.bbox;
    if (box[2] < box[0] || box[3] < box[1]) continue;
    items.push({ bbox: box, z: g.z, g });
  }

  // Cluster: vector items join when close; images join only when they overlap something.
  // Sweep along x so large drawings (maps, plots) stay fast.
  const ds = new DisjointSet(items.length);
  const order = items.map((_, i) => i).sort((a, b) => items[a]!.bbox[0] - items[b]!.bbox[0]);
  for (let oi = 0; oi < order.length; oi++) {
    const i = order[oi]!;
    const a = items[i]!;
    for (let oj = oi + 1; oj < order.length; oj++) {
      const j = order[oj]!;
      const b = items[j]!;
      if (b.bbox[0] > a.bbox[2] + 3) break;
      const tol = a.g.kind === "image" || b.g.kind === "image" ? -0.5 : 3;
      if (intersects(a.bbox, b.bbox, tol)) ds.join(i, j);
    }
  }

  for (const group of ds.groups()) {
    const members = group.map((i) => items[i]!).sort((a, b) => a.z - b.z);
    const bbox = unionAll(members.map((m) => m.bbox));
    const z = members[0]!.z;
    const vectorCount = members.filter((m) => m.g.kind === "path").length;

    // Labels: short lines inside or hugging the figure.
    const labels: Line[] = [];
    // Plain filled boxes only take text inside them; real drawings also take labels hugging them.
    const drawn = members.some((m) => m.g.kind === "image" || (m.g.kind === "path" && !boxSources.has(m.g)));
    if (vectorCount > 0 && (width(bbox) > 4 || height(bbox) > 4) && (drawn || area(bbox) < pageArea * 0.5)) {
      // A plot's tick labels (short, small or numeric) may sit further out than other labels.
      const plot = drawn && width(bbox) > 30 && height(bbox) > 30;
      const near = expand(bbox, drawn ? 6 : 0);
      const farNear = expand(bbox, plot ? 12 : drawn ? 6 : 0);
      const tick = (l: Line, text: string) => text.length <= 12 && (l.size <= 8 || /^[\d\s.,%+\-−–×^()eE]+$/.test(text));
      // Tagged PDFs say which text is a figure's (captions aside) and which is running text.
      const figureText = (l: Line) => {
        const t = dominantTag(l.chars);
        return t?.figure != null && t.block !== "Caption";
      };
      const prose = (l: Line) => {
        const t = dominantTag(l.chars);
        return !!t?.block && (t.figure == null || t.block === "Caption");
      };
      for (const l of lines) {
        if (usedLines.has(l)) continue;
        const text = lineText(l).trim();
        const short = text.length <= 40 && width(l.bbox) <= width(bbox) + 8;
        if (contains(bbox, l.bbox, 1.5) || (figureText(l) && contains(expand(bbox, 30), l.bbox, 0))) labels.push(l);
        else if (!prose(l) && short && (contains(near, l.bbox, 0) || (tick(l, text) && contains(farNear, l.bbox, 0)))) labels.push(l);
      }
      // Axis titles beyond the tick labels: text no larger than the labels, next to them.
      if (plot && labels.length > 0) {
        const around = expand(unionAll(labels.map((l) => l.bbox)), 6);
        const maxSize = Math.min(8.5, Math.max(...labels.map((l) => l.size)) + 0.5);
        for (const l of lines) {
          if (usedLines.has(l) || labels.includes(l)) continue;
          const fits = lineText(l).trim().length <= 40 && width(l.bbox) <= width(bbox) + 8;
          if (!prose(l) && l.size <= maxSize && fits && contains(expand(bbox, 24), l.bbox, 0) && intersects(around, l.bbox, 0)) labels.push(l);
        }
      }
      // A figure that would swallow lots of running text is really a decorated text area.
      const labelChars = labels.reduce((n, l) => n + lineText(l).length, 0);
      if (labelChars > 600 || labels.length > 40) labels.length = 0;
    }
    const rot: Fragment[] = vectorCount > 0 ? rotated.filter((f) => contains(expand(bbox, 8), f.bbox, 0)) : [];

    const single = members.length === 1 ? members[0]!.g : null;
    if (single && single.kind === "image" && !single.complex && labels.length === 0) {
      drawings.push({ ...imageDrawing(single, ctx), bbox: single.visible, z });
      continue;
    }
    for (const l of labels) usedLines.add(l);
    for (const f of rot) rotated.splice(rotated.indexOf(f), 1);
    const fullBox = unionAll([bbox, ...labels.map((l) => l.bbox), ...rot.map((f) => f.bbox)]);

    const segCount = members.reduce((n, m) => n + (m.g.kind === "path" ? m.g.segs.length : 0), 0);
    const mustRaster = segCount > MAX_VECTOR_SEGMENTS || members.length > MAX_SHAPES || members.some((m) => m.g.kind === "raster" || (m.g.kind === "path" && pathIsComplex(m.g)) || (m.g.kind === "image" && m.g.complex));

    const children: (ShapeDrawing | PictureChild | TextBoxDrawing)[] = [];
    if (mustRaster) {
      const region = expand(bbox, 1);
      const r = ctx.raster(region);
      children.push({
        kind: "picture",
        image: { key: ctx.hashBytes(r.png), data: r.png, mime: "image/png" },
        width: width(region),
        height: height(region),
        crop: null,
        rotation: 0,
        flipH: false,
        flipV: false,
        x: region[0],
        y: region[1],
        placement: { kind: "inline" },
        description: "Figure",
      });
    } else {
      for (const m of members) {
        if (m.g.kind === "path") {
          const s = shapeFromPath(m.g);
          if (s) children.push(s);
        } else if (m.g.kind === "image") {
          children.push(pictureOf(m.g, ctx));
        }
      }
    }
    for (const l of labels) children.push(textBoxForLine(l, ctx));
    // Rotated labels go on their own: some readers drop vertical text inside groups.
    for (const f of rot) {
      const tb = textBoxForRotated(f, ctx);
      if (tb) drawings.push({ drawing: tb, origin: [tb.x, tb.y], bbox: f.bbox, z: z + 0.5 });
    }
    if (children.length === 0) continue;
    const only = children.length === 1 ? children[0]! : null;
    if (only && only.kind === "shape") {
      drawings.push({ drawing: only, origin: [only.x, only.y], bbox: fullBox, z });
      continue;
    }
    if (only && only.kind === "picture") {
      const { x, y, ...pic } = only;
      drawings.push({ drawing: pic, origin: [x, y], bbox: fullBox, z });
      continue;
    }
    const gx0 = Math.min(...children.map((c) => c.x));
    const gy0 = Math.min(...children.map((c) => c.y));
    const gx1 = Math.max(...children.map((c) => c.x + c.width));
    const gy1 = Math.max(...children.map((c) => c.y + c.height));
    drawings.push({
      drawing: { kind: "group", x: gx0, y: gy0, width: gx1 - gx0, height: gy1 - gy0, children, placement: { kind: "inline" } },
      origin: [gx0, gy0],
      bbox: fullBox,
      z,
    });
  }
  return { drawings, usedLines, backgrounds };
}

function imageDrawing(img: ImageItem, ctx: FigureContext): { drawing: Drawing; origin: [number, number] } {
  if (img.complex) {
    const region = expand(img.visible, 0.5);
    const r = ctx.raster(region);
    return {
      drawing: {
        kind: "picture",
        image: { key: ctx.hashBytes(r.png), data: r.png, mime: "image/png" },
        width: width(region),
        height: height(region),
        crop: null,
        rotation: 0,
        flipH: false,
        flipV: false,
        placement: { kind: "inline" },
        description: "",
      },
      origin: [region[0], region[1]],
    };
  }
  const { x, y, ...pic } = pictureOf(img, ctx);
  return { drawing: pic, origin: [x, y] };
}
