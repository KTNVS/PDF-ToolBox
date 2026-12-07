import type { FontFallback } from "./model.ts";

/**
 * The Word document tree produced by layout and consumed by the OOXML writer.
 * Lengths are in points unless a name says otherwise. Positions for anchored
 * drawings are relative to the page's top-left corner.
 */

export interface RunStyle {
  /** Word font family. */
  font: string;
  size: number;
  bold: boolean;
  italic: boolean;
  underline: "none" | "single" | "double" | "dotted" | "dash" | "wave";
  strike: boolean;
  color: string;
  /** Background fill behind the run (w:shd), "RRGGBB". */
  shading: string | null;
  vertAlign: "baseline" | "superscript" | "subscript";
  /** Extra space between characters, in points (can be negative). */
  charSpacing: number;
  /** Raise (positive) or lower the baseline, in points. */
  position: number;
  smallCaps: boolean;
  /** Horizontal scale in percent (w:w), 100 = normal. */
  scale: number;
  /** Right-to-left script run. */
  rtl: boolean;
  /**
   * Pair kerning: the reader has the PDF's own font (not a substitute or a rebuilt copy) and the
   * PDF kerned it. Only slides ask for it; Word and Writer documents keep their spacing.
   */
  kern?: boolean;
}

/** Equation content (Office Math). Lengths don't apply: Word lays maths out itself. */
export type MathNode =
  | {
      k: "r";
      text: string;
      /** Plain (upright) text; italic is the maths default for letters. */
      sty: "i" | "p" | "b" | "bi" | null;
      scr: "script" | "fraktur" | "double-struck" | null;
      /** Ordinary text inside maths (keeps spaces, text font). */
      nor: boolean;
    }
  | { k: "f"; num: MathNode[]; den: MathNode[] }
  | { k: "rad"; deg: MathNode[] | null; e: MathNode[] }
  | { k: "sup"; e: MathNode[]; sup: MathNode[] }
  | { k: "sub"; e: MathNode[]; sub: MathNode[] }
  | { k: "subsup"; e: MathNode[]; sub: MathNode[]; sup: MathNode[] }
  | { k: "acc"; chr: string; e: MathNode[] }
  | { k: "nary"; chr: string; sub: MathNode[] | null; sup: MathNode[] | null; e: MathNode[]; limits: "undOvr" | "subSup" }
  | { k: "d"; beg: string; end: string; e: MathNode[] }
  | { k: "bar"; top: boolean; e: MathNode[] }
  /** A grid (matrix, cases): rows of cells, every row as long; `jc` aligns the cells of every column. */
  | { k: "m"; rows: MathNode[][][]; jc: "left" | "center" | "right" }
  /** Rows aligned with each other (align, eqnarray): each row's pieces, split where it aligns with the others. */
  | { k: "eqArr"; rows: MathNode[][][] }
  /** Invisible content of no width that only lends its height (lines numbers up with the rows they belong to). */
  | { k: "phant"; e: MathNode[] };

export type Inline =
  | { type: "text"; text: string; style: RunStyle }
  | { type: "tab"; style: RunStyle }
  | { type: "break"; kind: "line" | "column" | "page" }
  | { type: "softHyphen"; style: RunStyle }
  | { type: "field"; code: "PAGE" | "NUMPAGES"; placeholder: string; style: RunStyle }
  | { type: "link"; uri: string | null; anchor: string | null; children: Inline[] }
  | { type: "bookmark"; name: string }
  | { type: "drawing"; drawing: Drawing }
  /** Reference to a footnote. `mark` is the original mark when Word shouldn't number it. */
  | { type: "footnoteRef"; id: number; mark: string | null; style: RunStyle }
  /** The footnote's own number at the start of its text (inside the footnote). */
  | { type: "footnoteMark"; mark: string | null; style: RunStyle }
  /** An equation. `display` ones fill their paragraph (Word display maths). */
  | {
      type: "math";
      nodes: MathNode[];
      display: boolean;
      size: number;
      color: string;
      /** Where display maths sits in its paragraph: centred unless set (the right-aligned numbers of aligned rows). */
      jc?: "left" | "right";
      /** Where the equation is drawn on its PDF page (x0, y0, x1, y1), for writers that show it as an image. */
      box?: [number, number, number, number];
      /** Slides: a picture of the equation at its place on the slide, for writers that show it instead of the text. */
      picture?: PictureChild;
    };

export interface TabStop {
  /** Distance from the text column's left edge. */
  pos: number;
  align: "left" | "center" | "right" | "decimal";
  leader: "none" | "dot" | "hyphen" | "underscore";
}

export interface Border {
  style: "single" | "dashed" | "dotted" | "double";
  width: number;
  color: string;
  /** Gap between border and text. */
  space: number;
}

export interface LineSpacing {
  rule: "exact" | "atLeast" | "auto";
  /** Points for exact/atLeast; a multiple (1 = single) for auto. */
  value: number;
}

export interface Paragraph {
  type: "p";
  styleId: string | null;
  align: "left" | "center" | "right" | "both";
  indentLeft: number;
  indentRight: number;
  /**
   * Ragged lines: how far past the right indent the text could reach before the PDF's wrapping
   * would change (the next line's first word fitting). Null when not known.
   */
  wrapRoom?: number | null;
  /** Positive: first-line indent. Negative: hanging indent. */
  firstLine: number;
  spaceBefore: number;
  spaceAfter: number;
  line: LineSpacing;
  tabs: TabStop[];
  numbering: { numId: number; level: number } | null;
  keepNext: boolean;
  keepLines: boolean;
  pageBreakBefore: boolean;
  shading: string | null;
  borders: Partial<Record<"top" | "bottom" | "left" | "right", Border>> | null;
  outlineLevel: number | null;
  /** Right-to-left paragraph; align "left"/"right" then mean start/end. */
  bidi: boolean;
  inlines: Inline[];
  /** Mark of a paragraph-level run style (affects the pilcrow and empty paragraph height). */
  markStyle: RunStyle | null;
  /** When set, this paragraph ends a section with these properties. */
  section: Section | null;
}

export interface CellBorders {
  top?: Border;
  left?: Border;
  bottom?: Border;
  right?: Border;
}

export interface Cell {
  gridSpan: number;
  vMerge: "restart" | "continue" | null;
  borders: CellBorders;
  shading: string | null;
  vAlign: "top" | "center" | "bottom";
  margins: { top: number; left: number; bottom: number; right: number };
  blocks: Block[];
}

export interface Row {
  height: number;
  heightRule: "atLeast" | "exact";
  cells: Cell[];
  header: boolean;
  cantSplit: boolean;
}

export interface Table {
  type: "table";
  /** Grid column widths. */
  columns: number[];
  /** Left edge relative to the text column's left edge. */
  indent: number;
  rows: Row[];
  /** Space reserved before the table, emitted as an empty paragraph height when needed. */
  spaceBefore: number;
  /**
   * Set on borderless layout tables that hold newspaper-style text columns: at page level they
   * become a Word section with these columns (one per cell) instead of a table.
   */
  asColumns?: { width: number; space: number }[];
}

export type Block = Paragraph | Table;

export interface Section {
  pageWidth: number;
  pageHeight: number;
  /**
   * `footerTop`: how far above the page's bottom edge the footer's content starts (its rule
   * included). Word stacks the footer up from `footer`; readers that hang it from the text area's
   * end (LibreOffice) need it when the text area ends well above the footer.
   */
  margins: { top: number; right: number; bottom: number; left: number; header: number; footer: number; footerTop?: number };
  /** Column layout; null for one column. */
  columns: { width: number; space: number }[] | null;
  breakType: "nextPage" | "continuous";
  headerId: string | null;
  footerId: string | null;
  /** Different header/footer on the section's first page (w:titlePg). */
  firstHeaderId?: string | null;
  firstFooterId?: string | null;
  /**
   * Header/footer of even-numbered pages (books). When any section has one, `headerId`/`footerId`
   * are the odd pages' and every section with a header/footer sets these too.
   */
  evenHeaderId?: string | null;
  evenFooterId?: string | null;
  /** Page number of the section's first page, when numbering doesn't continue (or start at 1). */
  pageNumberStart?: number;
}

export interface ImageAsset {
  key: string;
  data: Uint8Array;
  mime: "image/png" | "image/jpeg";
}

export type Placement =
  | { kind: "inline" }
  | {
      kind: "anchor";
      /** Offset of the frame's top-left from the page's left edge and from `yFrom`. */
      x: number;
      y: number;
      /** Vertical reference: the page, or the paragraph holding the anchor (moves with the text). */
      yFrom?: "page" | "paragraph";
      behindText: boolean;
      /** Painting order among anchored drawings. */
      z: number;
      wrap: "none" | "square" | "topAndBottom";
      /** Square wrapping: the side the text may take ("both" when unset). */
      wrapSide?: "both" | "left" | "right";
      /** Square wrapping: the gap kept between the frame and the text on each side. */
      wrapDist?: { top: number; bottom: number; left: number; right: number };
    };

export interface PictureDrawing {
  kind: "picture";
  image: ImageAsset;
  width: number;
  height: number;
  /** Fractions of the image cut away on each side. */
  crop: { left: number; top: number; right: number; bottom: number } | null;
  rotation: number;
  flipH: boolean;
  flipV: boolean;
  placement: Placement;
  description: string;
}

export interface ShapeGeometry {
  /** Path coordinates relative to the shape's frame, in points. */
  segs: (
    | { op: "M" | "L"; x: number; y: number }
    | { op: "C"; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
    | { op: "Z" }
  )[];
}

export interface ShapeStyle {
  fill: { color: string; alpha: number } | null;
  stroke: {
    color: string;
    alpha: number;
    width: number;
    dash: "solid" | "dash" | "dot" | "dashDot" | "lgDash";
    /** Exact dash pattern in points (on, off, on, off...), overriding `dash`. */
    custom?: number[];
    cap: "flat" | "round" | "square";
    join: "miter" | "round" | "bevel";
  } | null;
}

export interface ShapeDrawing {
  kind: "shape";
  /** Frame in page coordinates (for anchors) or group coordinates (inside a group). */
  x: number;
  y: number;
  width: number;
  height: number;
  geometry: ShapeGeometry;
  style: ShapeStyle;
  placement: Placement;
}

export interface TextBoxDrawing {
  kind: "textbox";
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  blocks: Paragraph[];
  /** Vertical text direction inside the box. */
  vertical: "horz" | "vert" | "vert270";
  fill: string | null;
  border: Border | null;
  placement: Placement;
  /** Text wraps at the box's width (a boxed aside); otherwise each paragraph is one line. */
  wrap?: boolean;
}

export interface GroupDrawing {
  kind: "group";
  x: number;
  y: number;
  width: number;
  height: number;
  /** Children positioned in page points (same space as the group frame). */
  children: (ShapeDrawing | PictureChild | TextBoxDrawing)[];
  placement: Placement;
}

/** A picture inside a group, positioned like a shape. */
export interface PictureChild extends Omit<PictureDrawing, "placement"> {
  x: number;
  y: number;
  placement: Placement;
}

export type Drawing = PictureDrawing | ShapeDrawing | TextBoxDrawing | GroupDrawing;

export interface HeaderFooter {
  id: string;
  kind: "header" | "footer";
  blocks: Block[];
}

export interface ParagraphStyleDef {
  id: string;
  name: string;
  basedOn: string | null;
  next: string | null;
  outlineLevel: number | null;
  run: Partial<RunStyle>;
  spaceBefore?: number;
  spaceAfter?: number;
}

export interface ListLevelDef {
  format: "bullet" | "decimal" | "lowerLetter" | "upperLetter" | "lowerRoman" | "upperRoman";
  /** Level text, e.g. "•" or "%1." */
  text: string;
  start: number;
  /** Indent of the text, and the hanging distance of the marker. */
  indent: number;
  hanging: number;
  font: string | null;
  size: number | null;
  color: string | null;
  bold: boolean;
}

export interface ListDef {
  numId: number;
  levels: ListLevelDef[];
}

export interface Footnote {
  id: number;
  blocks: Paragraph[];
}

export interface WordDocument {
  body: Block[];
  footnotes: Footnote[];
  finalSection: Section;
  headersFooters: HeaderFooter[];
  styles: ParagraphStyleDef[];
  defaults: { font: string; size: number; color: string };
  lists: ListDef[];
  properties: { title: string | null; author: string | null; subject: string | null; keywords: string | null };
  /** TrueType fonts to embed: the PDF's own typefaces, one file per family style. */
  fonts: EmbeddedFontFile[];
}

export interface EmbeddedFontFile {
  family: string;
  bold: boolean;
  italic: boolean;
  fixedPitch: boolean;
  /** TrueType font bytes. */
  data: Uint8Array;
  /** What to show instead where the embedded font can't be used. */
  fallback: FontFallback | null;
}
