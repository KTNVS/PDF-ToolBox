import type { Color, Device, Document, PDFPage, Page } from "mupdf";
import type { DocumentModel, LinkItem, OutlineEntry, PageModel, Rect } from "../model.ts";
import { extractGraphics } from "./graphics.ts";
import type { MuPdf } from "./mupdfLoader.ts";
import { extractText } from "./text.ts";

export interface RenderOptions {
  /** Pixels per inch. */
  dpi: number;
  /** Leave text out (used when text is reproduced separately). */
  withoutText: boolean;
  /** Transparent background instead of white. */
  transparent: boolean;
}

/** Opens a PDF and keeps it open for extraction and on-demand region rendering. */
export class PdfSource {
  readonly pageCount: number;
  private readonly doc: Document;
  private readonly mupdf: MuPdf;

  constructor(mupdf: MuPdf, data: Uint8Array) {
    this.mupdf = mupdf;
    this.doc = mupdf.Document.openDocument(data, "application/pdf");
    if (this.doc.needsPassword()) {
      this.doc.destroy();
      throw new Error("The PDF is password protected.");
    }
    this.pageCount = this.doc.countPages();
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
      const { items, invisibleOrigins } = extractGraphics(this.mupdf, page, offset, bounds);
      const fragments = extractText(page, offset, invisibleOrigins);
      const model: PageModel = {
        index,
        width: bounds[2] - bounds[0],
        height: bounds[3] - bounds[1],
        fragments,
        graphics: items,
        links: this.links(page, offset),
        scale: 1,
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
      const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [x0, y0, x1, y1], options.transparent);
      pix.clear(options.transparent ? 0 : 255);
      const draw = new mupdf.DrawDevice(mupdf.Matrix.scale(s, s), pix);
      try {
        if (options.withoutText) {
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

