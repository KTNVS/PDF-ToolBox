import type { Block, Paragraph, PictureDrawing, Section, WordDocument } from "../doc.ts";
import type { PdfSource } from "../extract/document.ts";
import { emptyParagraph } from "../layout/document.ts";
import type { SlideDeck } from "../slides/model.ts";

/** A page rendered to an image: its size in points and the JPEG. */
export interface PageImage {
  width: number;
  height: number;
  jpeg: Uint8Array;
}

/** Word's largest page side, 22 inches. Bigger pages are scaled down to fit (the image keeps its pixels). */
const MAX_PAGE = 1584;

export function renderPageImages(
  src: PdfSource,
  indices: number[],
  dpi: number,
  progress: (done: number) => void,
  signal?: { throwIfAborted(): void },
): PageImage[] {
  return indices.map((index, i) => {
    signal?.throwIfAborted();
    const r = src.renderPage(index, dpi);
    progress(i + 1);
    return r;
  });
}

const fitWord = (p: PageImage) => {
  const s = Math.min(1, MAX_PAGE / Math.max(p.width, p.height));
  return { width: p.width * s, height: p.height * s };
};

/**
 * A document of page images: each page its own section of the page's size with no margins,
 * holding the image behind an empty paragraph.
 */
export function printWordDocument(pages: PageImage[], properties: WordDocument["properties"]): WordDocument {
  const sections = pages.map((p): Section => {
    const { width, height } = fitWord(p);
    return {
      pageWidth: width,
      pageHeight: height,
      margins: { top: 0, right: 0, bottom: 0, left: 0, header: 0, footer: 0 },
      columns: null,
      breakType: "nextPage",
      headerId: null,
      footerId: null,
    };
  });
  const body: Block[] = pages.map((p, i) => {
    const { width, height } = fitWord(p);
    const picture: PictureDrawing = {
      kind: "picture",
      image: { key: `page-${i + 1}`, data: p.jpeg, mime: "image/jpeg" },
      width,
      height,
      crop: null,
      rotation: 0,
      flipH: false,
      flipV: false,
      placement: { kind: "anchor", x: 0, y: 0, yFrom: "page", behindText: true, z: i + 1, wrap: "none" },
      description: `Page ${i + 1}`,
    };
    const para: Paragraph = emptyParagraph();
    para.line = { rule: "exact", value: 1 };
    para.inlines = [{ type: "drawing", drawing: picture }];
    if (i < pages.length - 1) para.section = sections[i]!;
    return para;
  });
  return {
    body,
    footnotes: [],
    finalSection: sections[sections.length - 1] ?? {
      pageWidth: 612,
      pageHeight: 792,
      margins: { top: 0, right: 0, bottom: 0, left: 0, header: 0, footer: 0 },
      columns: null,
      breakType: "nextPage",
      headerId: null,
      footerId: null,
    },
    headersFooters: [],
    styles: [],
    defaults: { font: "Arial", size: 1, color: "000000" },
    lists: [],
    properties,
    fonts: [],
  };
}

/** A deck of page images: the most common page size, each page fitted and centred on its slide. */
export function printSlideDeck(pages: PageImage[], properties: SlideDeck["properties"]): SlideDeck {
  const sizes = new Map<string, { w: number; h: number; n: number }>();
  for (const p of pages) {
    const k = `${Math.round(p.width)}x${Math.round(p.height)}`;
    const e = sizes.get(k) ?? { w: p.width, h: p.height, n: 0 };
    e.n++;
    sizes.set(k, e);
  }
  const size = [...sizes.values()].sort((a, b) => b.n - a.n)[0] ?? { w: 720, h: 540, n: 0 };
  return {
    width: size.w,
    height: size.h,
    slides: pages.map((p, i) => {
      const s = Math.min(size.w / p.width, size.h / p.height);
      const width = p.width * s;
      const height = p.height * s;
      return {
        items: [
          {
            kind: "drawing" as const,
            drawing: {
              kind: "picture" as const,
              image: { key: `page-${i + 1}`, data: p.jpeg, mime: "image/jpeg" as const },
              x: (size.w - width) / 2,
              y: (size.h - height) / 2,
              width,
              height,
              crop: null,
              rotation: 0,
              flipH: false,
              flipV: false,
              placement: { kind: "inline" as const },
              description: `Page ${i + 1}`,
            },
          },
        ],
      };
    }),
    lists: [],
    defaults: { font: "Arial", size: 18, color: "000000" },
    properties,
    fonts: [],
  };
}
