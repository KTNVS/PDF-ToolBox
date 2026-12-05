import type { EmbeddedFontFile, GroupDrawing, ListDef, Paragraph, PictureChild, ShapeDrawing, Table, TextBoxDrawing } from "../doc.ts";

/**
 * A presentation built from PDF pages, one slide per page, for the PPTX and ODP writers.
 * Every position is in points from the slide's top-left corner. Paragraphs, tables and drawings
 * reuse the Word document model (`doc.ts`); their placement fields are ignored here.
 */
export interface SlideDeck {
  /** Slide size. Every slide has it; a page of another size keeps its scale and is centred. */
  width: number;
  height: number;
  slides: Slide[];
  /** Numbering definitions that paragraphs' `numbering` refers to. */
  lists: ListDef[];
  defaults: { font: string; size: number; color: string };
  properties: { title: string | null; author: string | null; subject: string | null; keywords: string | null };
  /** The PDF's own fonts, as for the Word document. Writers that can't embed fonts ignore them. */
  fonts: EmbeddedFontFile[];
}

export interface Slide {
  /** The PDF page (0-based) the slide shows: internal links to that page jump to the slide. */
  page?: number;
  /** Items in painting order: the first is at the back. */
  items: SlideItem[];
}

/** A drawing on a slide: its own x, y, width and height are slide coordinates. */
export type SlideDrawing = ShapeDrawing | PictureChild | TextBoxDrawing | GroupDrawing;

export type SlideItem =
  /**
   * Text laid out in a frame with no insets, no autofit and word wrap on. Paragraph indents are
   * from the frame's left edge; the first paragraph's space before is 0.
   */
  | { kind: "text"; x: number; y: number; width: number; height: number; paragraphs: Paragraph[] }
  | { kind: "drawing"; drawing: SlideDrawing }
  /** A table whose top-left corner is at (x, y); its column widths add up to its width. */
  | { kind: "table"; x: number; y: number; table: Table };
