import type { Color, Device, Document, PDFPage, Page } from "mupdf";
import type { DocumentModel, LinkItem, OutlineEntry, PageModel, Rect } from "../model.ts";
import { FontLibrary } from "./fonts.ts";
import { extractGraphics } from "./graphics.ts";
import type { MuPdf } from "./mupdfLoader.ts";
import { tagFragments } from "./structure.ts";
import { extractText, type TextContext } from "./text.ts";

export interface RenderOptions {
  /** Pixels per inch. */
  dpi: number;
  /** Leave text out (used when text is reproduced separately). */
  withoutText: boolean;
  /** Transparent background instead of white. */
  transparent: boolean;
  /** Only the text and small shapes inside the region (an equation), on a transparent background. */
  inkOnly?: boolean;
}

/** Opens a PDF and keeps it open for extraction and on-demand region rendering. */
export class PdfSource {
  readonly pageCount: number;
  /** The PDF's embedded fonts, rebuilt for the DOCX; null when fonts aren't embedded. */
  readonly fonts: FontLibrary | null;
  /** The PDF has a structure tree (Tagged PDF). */
  readonly tagged: boolean;
  private readonly doc: Document;
  private readonly mupdf: MuPdf;
  private readonly text: TextContext;

  constructor(mupdf: MuPdf, data: Uint8Array, options: { embedFonts?: boolean; tags?: boolean } = {}) {
    this.mupdf = mupdf;
    this.fonts = options.embedFonts === false ? null : new FontLibrary();
    this.text = { fonts: new Map(), library: this.fonts };
    this.doc = mupdf.Document.openDocument(data, "application/pdf");
    if (this.doc.needsPassword()) {
      this.doc.destroy();
      throw new Error("The PDF is password protected.");
    }
    this.pageCount = this.doc.countPages();
    const pdf = this.doc.asPDF();
    this.tagged = options.tags !== false && !!pdf && pdf.getTrailer().get("Root").get("StructTreeRoot").isDictionary();
  }

  close(): void {
    this.doc.destroy();
  }

  meta(): Omit<DocumentModel, "pages"> {
    const get = (key: string) => {
      const v = this.doc.getMetaData(key)?.trim();
      return v ? v : null;
    };
    return {
      title: get("info:Title"),
      author: get("info:Author"),
      subject: get("info:Subject"),
      keywords: get("info:Keywords"),
      outline: this.outline(),
      tagged: this.tagged,
    };
  }

  private outline(): OutlineEntry[] {
    const out: OutlineEntry[] = [];
    let items;
    try {
      items = this.doc.loadOutline();
    } catch {
      return out;
    }
    const visit = (list: NonNullable<typeof items>, level: number) => {
      for (const item of list) {
        if (item.title && typeof item.page === "number" && item.page >= 0) {
          out.push({ title: item.title.trim(), page: item.page, level });
        }
        if (item.down) visit(item.down, level + 1);
      }
    };
    if (items) visit(items, 0);
    return out;
  }

  extractPage(index: number): PageModel {
    const page = this.doc.loadPage(index);
    try {
      const bounds = page.getBounds() as Rect;
      const offset: [number, number] = [bounds[0], bounds[1]];
      this.fonts?.scanPage(page);
      const { items, invisibleOrigins, glyphs } = extractGraphics(this.mupdf, page, offset, bounds);
      const fragments = extractText(page, offset, invisibleOrigins, glyphs, this.text);
      if (this.tagged) tagFragments(page, offset, fragments);
      const model: PageModel = {
        index,
        width: bounds[2] - bounds[0],
        height: bounds[3] - bounds[1],
        fragments,
        graphics: items,
        links: this.links(page, offset),
        scale: 1,
        tagged: this.tagged,
      };
      const longest = Math.max(model.width, model.height);
      return longest > MAX_PAGE ? scalePage(model, MAX_PAGE / longest) : model;
    } finally {
      page.destroy();
    }
  }

  private links(page: Page | PDFPage, [ox, oy]: [number, number]): LinkItem[] {
    const out: LinkItem[] = [];
    for (const link of page.getLinks()) {
      const r = link.getBounds();
      const bbox: Rect = [r[0] - ox, r[1] - oy, r[2] - ox, r[3] - oy];
      if (link.isExternal()) {
        out.push({ bbox, uri: link.getURI(), page: null });
      } else {
        let target: number | null = null;
        try {
          target = this.doc.resolveLink(link);
        } catch {
          target = null;
        }
        if (target !== null && target >= 0) out.push({ bbox, uri: null, page: target });
      }
    }
    return out;
  }

  /** Renders a whole page to JPEG, for image-only ("print") exports. The size is the page's, in points. */
  renderPage(index: number, dpi: number): { jpeg: Uint8Array; width: number; height: number } {
    const { mupdf } = this;
    const page = this.doc.loadPage(index);
    try {
      const [x0, y0, x1, y1] = page.getBounds();
      const s = dpi / 72;
      const pix = page.toPixmap(mupdf.Matrix.scale(s, s), mupdf.ColorSpace.DeviceRGB, false, true);
      try {
        return { jpeg: pix.asJPEG(85, false).slice(), width: x1 - x0, height: y1 - y0 };
      } finally {
        pix.destroy();
      }
    } finally {
      page.destroy();
    }
  }

  /** A whole page as SVG, its text drawn as shapes so it looks the same without the fonts. */
  renderPageSvg(index: number): Uint8Array {
    const { mupdf } = this;
    const page = this.doc.loadPage(index);
    const buffer = new mupdf.Buffer();
    try {
      const writer = new mupdf.DocumentWriter(buffer, "svg", "text=path");
      const device = writer.beginPage(page.getBounds());
      page.run(device, mupdf.Matrix.identity);
      writer.endPage();
      writer.close();
      return buffer.asUint8Array().slice();
    } finally {
      buffer.destroy();
      page.destroy();
    }
  }

  /** Renders a whole page to a PNG or JPEG file (JPEG quality 1-100). */
  renderPageImage(index: number, dpi: number, format: "png" | "jpeg", quality = 90): Uint8Array {
    const { mupdf } = this;
    const page = this.doc.loadPage(index);
    try {
      const s = dpi / 72;
      const pix = page.toPixmap(mupdf.Matrix.scale(s, s), mupdf.ColorSpace.DeviceRGB, false, true);
      try {
        return (format === "png" ? pix.asPNG() : pix.asJPEG(Math.max(1, Math.min(100, Math.round(quality))), false)).slice();
      } finally {
        pix.destroy();
      }
    } finally {
      page.destroy();
    }
  }

  /** Renders a region of a page (page-local points, in the page model's scale) to PNG. */
  renderRegion(index: number, scaledRegion: Rect, options: RenderOptions, scale = 1): { png: Uint8Array; width: number; height: number } {
    const { mupdf } = this;
    const region = scaledRegion.map((v) => v / scale) as Rect;
    const page = this.doc.loadPage(index);
    try {
      const bounds = page.getBounds();
      const s = options.dpi / 72;
      const x0 = Math.floor((region[0] + bounds[0]) * s);
      const y0 = Math.floor((region[1] + bounds[1]) * s);
      const x1 = Math.ceil((region[2] + bounds[0]) * s);
      const y1 = Math.ceil((region[3] + bounds[1]) * s);
      const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [x0, y0, x1, y1], options.transparent || options.inkOnly === true);
      // clear() with a value makes every pixel opaque; without one, transparent.
      if (options.transparent || options.inkOnly) pix.clear();
      else pix.clear(255);
      const draw = new mupdf.DrawDevice(mupdf.Matrix.scale(s, s), pix);
      try {
        if (options.inkOnly) {
          const filter = inkFilter(mupdf, draw, [region[0] + bounds[0], region[1] + bounds[1], region[2] + bounds[0], region[3] + bounds[1]]);
          page.run(filter, mupdf.Matrix.identity);
          filter.close();
          filter.destroy();
        } else if (options.withoutText) {
          const filter = textFilter(mupdf, draw);
          page.run(filter, mupdf.Matrix.identity);
          filter.close();
          filter.destroy();
        } else {
          page.run(draw, mupdf.Matrix.identity);
        }
        draw.close();
      } finally {
        draw.destroy();
      }
      const png = pix.asPNG().slice();
      const result = { png, width: pix.getWidth(), height: pix.getHeight() };
      pix.destroy();
      return result;
    } finally {
      page.destroy();
    }
  }
}

/**
 * Passes on text and the small vector shapes inside `region` (fraction bars, radical signs); leaves
 * out backgrounds, images and shading. `region` is in the page's own coordinates.
 */
function inkFilter(mupdf: MuPdf, target: Device, region: Rect): Device {
  const inside = (r: Rect) => r[0] >= region[0] - 1 && r[1] >= region[1] - 1 && r[2] <= region[2] + 1 && r[3] <= region[3] + 1;
  const noStroke = new mupdf.StrokeState({ lineCap: "Butt", lineJoin: "Miter", lineWidth: 0, miterLimit: 10 });
  return new mupdf.Device({
    fillText: (t, m, cs, c, a) => target.fillText(t, m, cs, c as Color, a),
    strokeText: (t, s, m, cs, c, a) => target.strokeText(t, s, m, cs, c as Color, a),
    fillPath: (p, e, m, cs, c, a) => {
      if (inside(p.getBounds(noStroke, m))) target.fillPath(p, e, m, cs, c as Color, a);
    },
    strokePath: (p, s, m, cs, c, a) => {
      if (inside(p.getBounds(s, m))) target.strokePath(p, s, m, cs, c as Color, a);
    },
    clipPath: (...a) => target.clipPath(...a),
    clipStrokePath: (...a) => target.clipStrokePath(...a),
    clipText: (...a) => target.clipText(...a),
    clipStrokeText: (...a) => target.clipStrokeText(...a),
    clipImageMask: (...a) => target.clipImageMask(...a),
    popClip: () => target.popClip(),
    beginMask: (r, l, cs, c) => target.beginMask(r, l, cs, c as Color),
    endMask: () => target.endMask(),
    beginGroup: (...a) => target.beginGroup(...a),
    endGroup: () => target.endGroup(),
    beginTile: (...a) => target.beginTile(...a),
    endTile: () => target.endTile(),
  });
}

/** Word's largest page side: 22 inches. */
const MAX_PAGE = 1584;

/** Scales every coordinate and size of a page model (for pages larger than Word allows). */
function scalePage(p: PageModel, s: number): PageModel {
  const r = (x: Rect): Rect => [x[0] * s, x[1] * s, x[2] * s, x[3] * s];
  const pt = (q: [number, number]): [number, number] => [q[0] * s, q[1] * s];
  return {
    ...p,
    scale: s,
    width: p.width * s,
    height: p.height * s,
    fragments: p.fragments.map((f) => ({
      ...f,
      bbox: r(f.bbox),
      baseline: f.baseline * s,
      size: f.size * s,
      spans: f.spans.map((sp) => ({
        ...sp,
        size: sp.size * s,
        bbox: r(sp.bbox),
        chars: sp.chars.map((c) => ({ ...c, x0: c.x0 * s, y0: c.y0 * s, x1: c.x1 * s, y1: c.y1 * s, ox: c.ox * s, oy: c.oy * s })),
      })),
    })),
    graphics: p.graphics.map((g) => {
      if (g.kind === "image") return { ...g, bbox: r(g.bbox), visible: r(g.visible) };
      if (g.kind === "raster") return { ...g, bbox: r(g.bbox) };
      return {
        ...g,
        bbox: r(g.bbox),
        clip: g.clip ? r(g.clip) : null,
        stroke: g.stroke ? { ...g.stroke, width: g.stroke.width * s, dashes: g.stroke.dashes?.map((d) => d * s) ?? null } : null,
        segs: g.segs.map((sg) => (sg.op === "Z" ? sg : sg.op === "C" ? { op: "C" as const, c1: pt(sg.c1), c2: pt(sg.c2), p: pt(sg.p) } : { op: sg.op, p: pt(sg.p) })),
      };
    }),
    links: p.links.map((l) => ({ ...l, bbox: r(l.bbox) })),
  };
}

/** A device that forwards everything except visible text drawing to `target`. */
function textFilter(mupdf: MuPdf, target: Device): Device {
  return new mupdf.Device({
    fillPath: (p, e, m, cs, c, a) => target.fillPath(p, e, m, cs, c as Color, a),
    strokePath: (p, s, m, cs, c, a) => target.strokePath(p, s, m, cs, c as Color, a),
    clipPath: (...a) => target.clipPath(...a),
    clipStrokePath: (...a) => target.clipStrokePath(...a),
    clipText: (...a) => target.clipText(...a),
    clipStrokeText: (...a) => target.clipStrokeText(...a),
    fillShade: (...a) => target.fillShade(...a),
    fillImage: (...a) => target.fillImage(...a),
    fillImageMask: (i, m, cs, c, a) => target.fillImageMask(i, m, cs, c as Color, a),
    clipImageMask: (...a) => target.clipImageMask(...a),
    popClip: () => target.popClip(),
    beginMask: (r, l, cs, c) => target.beginMask(r, l, cs, c as Color),
    endMask: () => target.endMask(),
    beginGroup: (...a) => target.beginGroup(...a),
    endGroup: () => target.endGroup(),
    beginTile: (...a) => target.beginTile(...a),
    endTile: () => target.endTile(),
  });
}

