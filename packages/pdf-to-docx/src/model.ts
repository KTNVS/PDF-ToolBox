/**
 * Extracted page content: what the PDF draws, before any layout analysis.
 * All geometry is in PDF points with a top-left origin, relative to the page's bounds.
 */

import type { TexKind } from "./extract/texfonts.ts";

export type Rect = [x0: number, y0: number, x1: number, y1: number];
export type Point = [x: number, y: number];
/** 2D affine matrix [a, b, c, d, e, f], as in PDF. */
export type Matrix = [number, number, number, number, number, number];

export interface FontInfo {
  /** Font name without subset prefix, e.g. "TimesNewRomanPS-BoldMT". */
  name: string;
  bold: boolean;
  italic: boolean;
  mono: boolean;
  serif: boolean;
  /** TeX font family encoding, when the font is a TeX (Computer Modern / AMS / math) font. */
  tex: TexKind | null;
  /** The PDF's embedded font program, which can be embedded in the DOCX in turn. */
  embed: EmbedSource | null;
  /** Set by the layout: the PDF kerns this font (some letter pairs sit closer than their advances). */
  kerned?: boolean;
}

/** A font rebuilt from the PDF's font program for embedding in the DOCX. */
export interface EmbeddedFace {
  /** Family name in the DOCX (one of up to four styles of the family). */
  family: string;
  bold: boolean;
  italic: boolean;
  /** Descent below the baseline as a fraction of the em, as the embedded font declares it. */
  descent: number;
  /** Advance width of a character at size 1, or null when the embedded font lacks it. */
  advance(ch: string): number | null;
  /** The installed font a viewer should use if it can't load the embedded one (set by layout). */
  fallback: FontFallback | null;
}

export interface FontFallback {
  family: string;
  /** Generic class, for viewers that substitute by kind. */
  generic: "roman" | "swiss" | "modern";
}

export interface EmbedSource {
  /** The embeddable face, or null when the program can't or may not be embedded. */
  face(): EmbeddedFace | null;
}

export interface Char {
  c: string;
  /** Glyph box (from the quad). */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Pen position (baseline origin). */
  ox: number;
  oy: number;
  /** A lowercase letter drawn as a small capital. */
  smallCaps?: boolean;
  /** A space mupdf inserted for a gap between glyphs: nothing was drawn (it takes the previous glyph's font and box). */
  gap?: boolean;
  /** Where the character sits in a Tagged PDF's logical structure. */
  tag?: TagRef;
}

/**
 * A character's place in the PDF's logical structure (Tagged PDF), from its innermost element
 * outwards. Element ids are unique on their page. Shared by all characters of an element.
 */
export interface TagRef {
  /** Innermost block element: "P", "H1"…"H6", "H", "Title", "Lbl", "LBody", "TD", "TH", "Caption"…, or "" when only containers and inline elements enclose it. */
  block: string;
  /** The block element, or the innermost element when there is no block. */
  id: number;
  /** Enclosing list item (LI), and how many lists (L) enclose the character. */
  item: number | null;
  listDepth: number;
  /** Inside a list item's label (Lbl). */
  label: boolean;
  /** Enclosing table, table row (TR), table cell (TD or TH) and figure. */
  table: number | null;
  row: number | null;
  cell: number | null;
  figure: number | null;
}

/** A run of characters with identical style inside one fragment. */
export interface Span {
  chars: Char[];
  font: FontInfo;
  size: number;
  /** sRGB hex, e.g. "1A1A1A". */
  color: string;
  bbox: Rect;
}

/**
 * A piece of text on one baseline, as mupdf groups it (an stext line).
 * Layout merges fragments that share a baseline into visual lines.
 */
export interface Fragment {
  id: number;
  bbox: Rect;
  /** Baseline y (for horizontal text). */
  baseline: number;
  /** Unit writing direction; [1, 0] for normal horizontal text. */
  dir: Point;
  spans: Span[];
  /** Dominant font size (by character count). */
  size: number;
  /** True when the text is drawn invisibly (OCR layers). */
  invisible: boolean;
}

export type PathSeg =
  | { op: "M"; p: Point }
  | { op: "L"; p: Point }
  | { op: "C"; c1: Point; c2: Point; p: Point }
  | { op: "Z" };

export interface Fill {
  color: string;
  alpha: number;
  evenOdd: boolean;
}

export interface Stroke {
  color: string;
  alpha: number;
  width: number;
  dashes: number[] | null;
  cap: "Butt" | "Round" | "Square";
  join: "Miter" | "Round" | "Bevel";
}

export interface PathItem {
  kind: "path";
  id: number;
  /** Painting order on the page. */
  z: number;
  /** Segments in page coordinates. */
  segs: PathSeg[];
  bbox: Rect;
  fill: Fill | null;
  stroke: Stroke | null;
  /** Intersection of active rectangular clips, if any. */
  clip: Rect | null;
  /** True when a non-rectangular clip, soft mask or blend applies; it can't be reproduced as a shape. */
  complex: boolean;
}

export interface ImageItem {
  kind: "image";
  id: number;
  z: number;
  /** Bounds of the drawn image (before clipping). */
  bbox: Rect;
  /** Visible part after rectangular clipping. */
  visible: Rect;
  /** Clockwise rotation in degrees (0, 90, 180, 270), and mirroring. */
  rotation: number;
  flipH: boolean;
  flipV: boolean;
  /** Not representable as an axis-aligned picture (skew, odd angle, non-rect clip). */
  complex: boolean;
  data: Uint8Array;
  mime: "image/png" | "image/jpeg";
  pixelWidth: number;
  pixelHeight: number;
}

/** A region painted with something that has no shape equivalent (shadings, tiling patterns). */
export interface RasterItem {
  kind: "raster";
  id: number;
  z: number;
  bbox: Rect;
}

export type GraphicItem = PathItem | ImageItem | RasterItem;

export interface LinkItem {
  bbox: Rect;
  /** External URI, or null for an internal link. */
  uri: string | null;
  /** 0-based target page for internal links. */
  page: number | null;
}

export interface PageModel {
  /** 0-based index in the source PDF. */
  index: number;
  width: number;
  height: number;
  fragments: Fragment[];
  graphics: GraphicItem[];
  links: LinkItem[];
  /** Factor applied to fit Word's maximum page size (1 when the page fits). */
  scale: number;
  /** The PDF is tagged: characters carry their place in its logical structure. */
  tagged?: boolean;
}

export interface OutlineEntry {
  title: string;
  page: number;
  level: number;
}

export interface DocumentModel {
  pages: PageModel[];
  title: string | null;
  author: string | null;
  subject: string | null;
  keywords: string | null;
  outline: OutlineEntry[];
  /** The PDF has a structure tree (Tagged PDF). */
  tagged: boolean;
}
