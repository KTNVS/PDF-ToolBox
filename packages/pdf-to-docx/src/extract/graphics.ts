import type { Color, ColorSpace, Image, Matrix as MuMatrix, Page, Path, StrokeState, Text } from "mupdf";
import type { Fill, GraphicItem, ImageItem, PathSeg, Point, Rect, Stroke } from "../model.ts";
import { colorHex } from "./color.ts";
import { glyphKey, type GlyphHit } from "./fonts.ts";
import type { MuPdf } from "./mupdfLoader.ts";

interface ClipEntry {
  rect: Rect;
  complex: boolean;
}

const apply = (m: number[], x: number, y: number): Point => [m[0]! * x + m[2]! * y + m[4]!, m[1]! * x + m[3]! * y + m[5]!];

function boundsOf(points: Point[]): Rect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of points) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

function intersect(a: Rect, b: Rect): Rect {
  return [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
}

const isEmpty = (r: Rect) => r[2] <= r[0] || r[3] <= r[1];

/** True when the segments describe one axis-aligned rectangle. */
function isRectPath(segs: PathSeg[]): boolean {
  const pts: Point[] = [];
  for (const s of segs) {
    if (s.op === "C") return false;
    if (s.op === "M" && pts.length > 0) return false;
    if (s.op === "M" || s.op === "L") pts.push(s.p);
  }
  if (pts.length === 5) {
    const [a, b] = [pts[0]!, pts[4]!];
    if (Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01) pts.pop();
  }
  if (pts.length !== 4) return false;
  for (let i = 0; i < 4; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % 4]!;
    if (Math.abs(p[0] - q[0]) > 0.01 && Math.abs(p[1] - q[1]) > 0.01) return false;
  }
  return true;
}

const CAPS = ["Butt", "Round", "Square", "Butt"] as const;
const JOINS = ["Miter", "Round", "Bevel", "Miter"] as const;

export interface GraphicsResult {
  items: GraphicItem[];
  /** Rounded origins ("x,y", absolute page coordinates) of glyphs drawn invisibly. */
  invisibleOrigins: Set<string>;
  /** Visible glyphs by font name and origin (see `glyphKey`). */
  glyphs: Map<string, GlyphHit[]>;
}

export function extractGraphics(mupdf: MuPdf, page: Page, offset: Point, pageRect: Rect): GraphicsResult {
  const [ox, oy] = offset;
  const items: GraphicItem[] = [];
  const invisibleOrigins = new Set<string>();
  const glyphs = new Map<string, GlyphHit[]>();
  const clips: ClipEntry[] = [{ rect: pageRect, complex: false }];
  const groupComplex: boolean[] = [];
  const groupAlpha: number[] = [];
  let maskDepth = 0;
  let tileDepth = 0;
  let z = 0;
  let nextId = 0;

  const currentClip = (): { rect: Rect; complex: boolean } => {
    let rect = clips[0]!.rect;
    let complex = false;
    for (let i = 1; i < clips.length; i++) {
      rect = intersect(rect, clips[i]!.rect);
      complex ||= clips[i]!.complex;
    }
    return { rect, complex: complex || groupComplex.some(Boolean) };
  };
  const alphaScale = () => groupAlpha.reduce((a, b) => a * b, 1);
  const skipping = () => maskDepth > 0 || tileDepth > 0;

  const walkPath = (path: Path, ctm: number[]): PathSeg[] => {
    const segs: PathSeg[] = [];
    const t = (x: number, y: number): Point => {
      const [px, py] = apply(ctm, x, y);
      return [px - ox, py - oy];
    };
    path.walk({
      moveTo: (x, y) => segs.push({ op: "M", p: t(x, y) }),
      lineTo: (x, y) => segs.push({ op: "L", p: t(x, y) }),
      curveTo: (x1, y1, x2, y2, x3, y3) => segs.push({ op: "C", c1: t(x1, y1), c2: t(x2, y2), p: t(x3, y3) }),
      closePath: () => segs.push({ op: "Z" }),
    });
    return segs;
  };

  const segBounds = (segs: PathSeg[]): Rect => {
    const pts: Point[] = [];
    for (const s of segs) {
      if (s.op === "C") pts.push(s.c1, s.c2, s.p);
      else if (s.op !== "Z") pts.push(s.p);
    }
    return pts.length ? boundsOf(pts) : [0, 0, 0, 0];
  };

  const pushPath = (segs: PathSeg[], fill: Fill | null, stroke: Stroke | null) => {
    if (segs.length === 0) return;
    let bbox = segBounds(segs);
    if (stroke) {
      const h = stroke.width / 2;
      bbox = [bbox[0] - h, bbox[1] - h, bbox[2] + h, bbox[3] + h];
    }
    const clip = currentClip();
    const local: Rect = [clip.rect[0] - ox, clip.rect[1] - oy, clip.rect[2] - ox, clip.rect[3] - oy];
    if (isEmpty(intersect(bbox, local))) return;
    const contained = bbox[0] >= local[0] - 0.5 && bbox[1] >= local[1] - 0.5 && bbox[2] <= local[2] + 0.5 && bbox[3] <= local[3] + 0.5;
    items.push({
      kind: "path",
      id: nextId++,
      z: z++,
      segs,
      bbox,
      fill,
      stroke,
      clip: contained ? null : local,
      complex: clip.complex && !contained,
    });
  };

  const clipEntryForPath = (path: Path, ctm: number[], stroke: boolean): ClipEntry => {
    const segs = walkPath(path, ctm).map((s): PathSeg => {
      // Back to absolute coordinates for clip bookkeeping.
      if (s.op === "Z") return s;
      if (s.op === "C") return { op: "C", c1: [s.c1[0] + ox, s.c1[1] + oy], c2: [s.c2[0] + ox, s.c2[1] + oy], p: [s.p[0] + ox, s.p[1] + oy] };
      return { op: s.op, p: [s.p[0] + ox, s.p[1] + oy] };
    });
    const rect = segBounds(segs);
    return { rect, complex: stroke || !isRectPath(segs) };
  };

  const pushImage = (image: Image, ctm: number[], alpha: number, maskColor: string | null) => {
    const corners = [apply(ctm, 0, 0), apply(ctm, 1, 0), apply(ctm, 1, 1), apply(ctm, 0, 1)];
    const abs = boundsOf(corners);
    const clip = currentClip();
    const visibleAbs = intersect(abs, clip.rect);
    if (isEmpty(visibleAbs)) return;
    // Transparency only matters over other drawing; on bare page it is flattened onto white,
    // which every reader shows correctly.
    const local: Rect = [abs[0] - ox, abs[1] - oy, abs[2] - ox, abs[3] - oy];
    const overDrawing = items.some(
      (g) =>
        g.bbox[0] < local[2] && g.bbox[2] > local[0] && g.bbox[1] < local[3] && g.bbox[3] > local[1] &&
        (g.kind !== "path" || (g.fill !== null && g.fill.color !== "FFFFFF") || g.stroke !== null),
    );
    const encoded = encodeImage(mupdf, image, maskColor, alpha, !overDrawing);
    if (!encoded) return;
    const [a, b, c, d] = ctm as [number, number, number, number];
    const angle = (Math.atan2(b, a) * 180) / Math.PI;
    const snapped = Math.round(angle / 90) * 90;
    const axisAligned = Math.abs(angle - snapped) < 0.5;
    // Rows run along (c, d); for a plain rotation they point 90 degrees clockwise of (a, b).
    const theta = (snapped * Math.PI) / 180;
    const expectedRow: Point = [-Math.sin(theta), Math.cos(theta)];
    const rowDot = c * expectedRow[0] + d * expectedRow[1];
    const rotation = ((snapped % 360) + 360) % 360;
    const item: ImageItem = {
      kind: "image",
      id: nextId++,
      z: z++,
      bbox: [abs[0] - ox, abs[1] - oy, abs[2] - ox, abs[3] - oy],
      visible: [visibleAbs[0] - ox, visibleAbs[1] - oy, visibleAbs[2] - ox, visibleAbs[3] - oy],
      rotation,
      flipH: false,
      flipV: rowDot < 0,
      complex: !axisAligned || clip.complex,
      data: encoded.data,
      mime: encoded.mime,
      pixelWidth: encoded.width,
      pixelHeight: encoded.height,
    };
    items.push(item);
  };

  const pushRaster = (absRect: Rect) => {
    const clip = currentClip();
    const r = intersect(absRect, clip.rect);
    if (isEmpty(r)) return;
    items.push({ kind: "raster", id: nextId++, z: z++, bbox: [r[0] - ox, r[1] - oy, r[2] - ox, r[3] - oy] });
  };

  const strokeOf = (stroke: StrokeState, ctm: number[], cs: ColorSpace, color: number[], alpha: number): Stroke => {
    const scale = Math.sqrt(Math.abs(ctm[0]! * ctm[3]! - ctm[1]! * ctm[2]!));
    const dashes = stroke.getDashes();
    return {
      color: colorHex(cs, color, mupdf),
      alpha: alpha * alphaScale(),
      width: Math.max(0.1, stroke.getLineWidth() * scale),
      dashes: dashes && dashes.length > 0 ? dashes.map((v) => v * scale) : null,
      cap: CAPS[stroke.getLineCap()] ?? "Butt",
      join: JOINS[stroke.getLineJoin()] ?? "Miter",
    };
  };

  const recordInvisible = (text: Text, ctm: number[]) => {
    text.walk({
      showGlyph(_font, trm) {
        const [x, y] = apply(ctm, trm[4], trm[5]);
        invisibleOrigins.add(`${Math.round(x)},${Math.round(y)}`);
      },
    });
  };

  // Which glyph drew each character, so its font can be rebuilt with the right outlines.
  const recordGlyphs = (text: Text, ctm: number[]) => {
    let last: GlyphHit | null = null;
    text.walk({
      showGlyph(font, trm, gid, uni) {
        if (gid < 0) {
          // More characters for the previous glyph: a ligature.
          if (last) last.ligature = true;
          return;
        }
        const [x, y] = apply(ctm, trm[4], trm[5]);
        const key = glyphKey(font.getName(), x, y);
        const hit: GlyphHit = { gid, uni, ligature: false };
        const list = glyphs.get(key);
        if (list) list.push(hit);
        else glyphs.set(key, [hit]);
        last = hit;
      },
    });
  };

  const device = new mupdf.Device({
    fillText(text, ctm) {
      recordGlyphs(text, ctm);
    },
    strokeText(text, _stroke, ctm) {
      recordGlyphs(text, ctm);
    },
    fillPath(path, evenOdd, ctm, cs, color, alpha) {
      if (skipping()) return;
      pushPath(walkPath(path, ctm), { color: colorHex(cs, color, mupdf), alpha: alpha * alphaScale(), evenOdd }, null);
    },
    strokePath(path, stroke, ctm, cs, color, alpha) {
      if (skipping()) return;
      pushPath(walkPath(path, ctm), null, strokeOf(stroke, ctm, cs, color, alpha));
    },
    clipPath(path, _evenOdd, ctm) {
      clips.push(clipEntryForPath(path, ctm, false));
    },
    clipStrokePath(path, _stroke, ctm) {
      clips.push(clipEntryForPath(path, ctm, true));
    },
    clipText(text, ctm) {
      recordGlyphs(text, ctm);
      clips.push({ rect: textBounds(mupdf, text, ctm), complex: true });
    },
    clipStrokeText(text, _stroke, ctm) {
      clips.push({ rect: textBounds(mupdf, text, ctm), complex: true });
    },
    ignoreText(text, ctm) {
      if (!skipping()) recordInvisible(text, ctm);
    },
    fillShade(shade, ctm) {
      if (skipping()) return;
      const r = mupdf.Rect.transform(shade.getBounds(), ctm as MuMatrix) as Rect;
      pushRaster(r);
    },
    fillImage(image, ctm, alpha) {
      if (skipping()) return;
      pushImage(image, ctm, alpha * alphaScale(), null);
    },
    fillImageMask(image, ctm, cs, color, alpha) {
      if (skipping()) return;
      // Thin stencils are rules (old dvips output draws \hrule and fraction bars this way).
      const corners = [apply(ctm, 0, 0), apply(ctm, 1, 0), apply(ctm, 1, 1), apply(ctm, 0, 1)];
      const b = boundsOf(corners);
      const w = b[2] - b[0];
      const h = b[3] - b[1];
      if ((h <= 2.5 && w > 3 * h) || (w <= 2.5 && h > 3 * w)) {
        const [x0, y0, x1, y1] = [b[0] - ox, b[1] - oy, b[2] - ox, b[3] - oy];
        pushPath(
          [{ op: "M", p: [x0, y0] }, { op: "L", p: [x1, y0] }, { op: "L", p: [x1, y1] }, { op: "L", p: [x0, y1] }, { op: "Z" }],
          { color: colorHex(cs, color, mupdf), alpha: alpha * alphaScale(), evenOdd: false },
          null,
        );
        return;
      }
      pushImage(image, ctm, alpha * alphaScale(), colorHex(cs, color, mupdf));
    },
    clipImageMask(image, ctm) {
      void image;
      const corners = [apply(ctm, 0, 0), apply(ctm, 1, 0), apply(ctm, 1, 1), apply(ctm, 0, 1)];
      clips.push({ rect: boundsOf(corners), complex: true });
    },
    popClip() {
      if (clips.length > 1) clips.pop();
    },
    beginMask() {
      maskDepth++;
    },
    endMask() {
      maskDepth = Math.max(0, maskDepth - 1);
      // The mask now applies to what follows until the matching popClip.
      clips.push({ rect: clips[clips.length - 1]!.rect, complex: true });
    },
    beginGroup(_bbox, _cs, _isolated, _knockout, blendmode, alpha) {
      groupComplex.push(blendmode !== "Normal");
      groupAlpha.push(alpha);
    },
    endGroup() {
      groupComplex.pop();
      groupAlpha.pop();
    },
    beginTile(area) {
      if (!skipping()) pushRaster(area as Rect);
      tileDepth++;
      return 0;
    },
    endTile() {
      tileDepth = Math.max(0, tileDepth - 1);
    },
  });

  try {
    page.run(device, mupdf.Matrix.identity);
  } finally {
    device.close();
    device.destroy();
  }
  return { items, invisibleOrigins, glyphs };
}

function textBounds(mupdf: MuPdf, text: Text, ctm: number[]): Rect {
  const stroke = new mupdf.StrokeState({ lineCap: "Butt", lineJoin: "Miter", lineWidth: 0, miterLimit: 10 });
  try {
    return text.getBounds(stroke, ctm as MuMatrix) as Rect;
  } finally {
    stroke.destroy();
  }
}

interface EncodedImage {
  data: Uint8Array;
  mime: "image/png" | "image/jpeg";
  width: number;
  height: number;
}

/** Most pixels any one picture is encoded at; larger images are downsampled. */
const MAX_PIXELS = 16_000_000;

function encodeImage(mupdf: MuPdf, image: Image, maskColor: string | null, alpha: number, flatten: boolean): EncodedImage | null {
  let w = image.getWidth();
  let h = image.getHeight();
  if (w <= 0 || h <= 0) return null;
  const scale = w * h > MAX_PIXELS ? Math.sqrt(MAX_PIXELS / (w * h)) : 1;
  w = Math.max(1, Math.round(w * scale));
  h = Math.max(1, Math.round(h * scale));
  const masked = maskColor !== null || image.getMask() !== null || image.getImageMask() || alpha < 0.999;
  const needsAlpha = masked && !flatten;

  let pix;
  if (masked) {
    // Paint through a draw device so stencil masks, soft masks and alpha all apply.
    pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], needsAlpha);
    pix.clear(needsAlpha ? 0 : 255);
    const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
    try {
      const m: MuMatrix = [w, 0, 0, h, 0, 0];
      if (maskColor !== null) {
        const rgb = [0, 2, 4].map((i) => parseInt(maskColor.slice(i, i + 2), 16) / 255);
        dev.fillImageMask(image, m, mupdf.ColorSpace.DeviceRGB, rgb as Color, alpha);
      } else {
        dev.fillImage(image, m, alpha);
      }
      dev.close();
    } finally {
      dev.destroy();
    }
  } else {
    pix = image.toPixmap();
    const cs = pix.getColorSpace();
    if (!cs || !(cs.isRGB() || cs.isGray()) || pix.getAlpha()) {
      const converted = pix.convertToColorSpace(mupdf.ColorSpace.DeviceRGB, false);
      pix.destroy();
      pix = converted;
    }
    if (scale < 1) {
      const scaled = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], false);
      scaled.clear(255);
      const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, scaled);
      dev.fillImage(new mupdf.Image(pix), [w, 0, 0, h, 0, 0], 1);
      dev.close();
      dev.destroy();
      pix.destroy();
      pix = scaled;
    }
  }
  try {
    const png = pix.asPNG();
    if (needsAlpha) return { data: png.slice(), mime: "image/png", width: w, height: h };
    // Photographs compress far better as JPEG; keep PNG for flat-colour art where it is smaller or close.
    const jpeg = pix.asJPEG(92, false);
    if (jpeg.length * 1.5 < png.length) return { data: jpeg.slice(), mime: "image/jpeg", width: w, height: h };
    return { data: png.slice(), mime: "image/png", width: w, height: h };
  } finally {
    pix.destroy();
  }
}

