/** Escapes text for XML element content and attribute values. */
export function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    // Lone surrogates are not allowed in XML either.
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");
}

/** NaN or Infinity in an attribute makes Word refuse the file. */
const fin = (v: number): number => (Number.isFinite(v) ? v : 0);
/** Word's limit for most lengths in twips (22 inches). */
export const MAX_TWIPS = 31680;
/** Points to twentieths of a point (twips): indents, spacing, page and table sizes. */
export const twips = (pt: number): number => Math.max(-MAX_TWIPS, Math.min(MAX_TWIPS, Math.round(fin(pt) * 20)));
/** Points to half-points: font sizes and run position. */
export const halfPt = (pt: number): number => Math.round(fin(pt) * 2);
/** Font size in half-points, within Word's 1-1638 pt range. */
export const fontHalfPt = (pt: number): number => Math.min(3276, Math.max(2, halfPt(pt)));
/** Points to English Metric Units: DrawingML geometry. */
export const emu = (pt: number): number => Math.round(fin(pt) * 12700);
/** Points to eighths of a point: border widths. */
export const eighths = (pt: number): number => Math.min(96, Math.max(2, Math.round(fin(pt) * 8)));

export const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export const NS = {
  w: "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  wp: "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  pic: "http://schemas.openxmlformats.org/drawingml/2006/picture",
  wps: "http://schemas.microsoft.com/office/word/2010/wordprocessingShape",
  wpg: "http://schemas.microsoft.com/office/word/2010/wordprocessingGroup",
  mc: "http://schemas.openxmlformats.org/markup-compatibility/2006",
  wp14: "http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing",
  w14: "http://schemas.microsoft.com/office/word/2010/wordml",
  m: "http://schemas.openxmlformats.org/officeDocument/2006/math",
};

/** Namespace declarations for a part that holds body content (document, header, footer). */
export const BODY_NAMESPACES =
  Object.entries(NS)
    .map(([prefix, uri]) => `xmlns:${prefix}="${uri}"`)
    .join(" ") + ' mc:Ignorable="w14 wp14"';

export const REL = {
  officeDocument: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument",
  styles: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles",
  numbering: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering",
  settings: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings",
  fontTable: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable",
  header: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header",
  footer: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer",
  image: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
  hyperlink: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
  footnotes: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes",
  coreProps: "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
  extendedProps: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties",
};
