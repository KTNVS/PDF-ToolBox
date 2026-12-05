import type { Block, Inline, Paragraph, Table } from "../doc.ts";
import type { Container, ParagraphMeta } from "./paragraphs.ts";

/** Plain text of a block's inlines (for comparing repeated table headers). */
function text(inlines: Inline[]): string {
  return inlines.map((i) => (i.type === "text" ? i.text : i.type === "link" ? text(i.children) : "")).join("");
}

const rowText = (t: Table, r: number) =>
  t.rows[r]!.cells.map((c) => c.blocks.map((b) => (b.type === "p" ? text(b.inlines) : "")).join("\n")).join("\t").replace(/\s+/g, " ").trim();

/** Same columns at the same place: one table split by a page break. */
function sameGrid(a: Table, b: Table): boolean {
  return (
    a.columns.length === b.columns.length &&
    Math.abs(a.indent - b.indent) < 2 &&
    a.columns.every((w, i) => Math.abs(w - b.columns[i]!) < 1.5)
  );
}

function mergeTables(a: Table, b: Table): boolean {
  if (!sameGrid(a, b) || a.rows.length === 0 || b.rows.length === 0) return false;
  // A header row repeated on the new page becomes Word's repeating header row.
  if (rowText(a, 0) !== "" && rowText(a, 0) === rowText(b, 0)) {
    b.rows.shift();
    a.rows[0]!.header = true;
  }
  a.rows.push(...b.rows);
  return true;
}

function mergeParagraphs(p1: Paragraph, p2: Paragraph, c: Container, meta: Map<Paragraph, ParagraphMeta>): boolean {
  const m1 = meta.get(p1);
  const m2 = meta.get(p2);
  if (!m1 || !m2 || m2.list || p1.styleId || p2.styleId || p1.section || p2.section) return false;
  if (p1.inlines.some((i) => i.type === "math" && i.display) || p2.inlines.some((i) => i.type === "math" && i.display)) return false;
  if (Math.abs(m1.size - m2.size) > 0.3) return false;
  // A continuation starts at the top of the page; space kept above it is a figure's (its caption follows).
  if (p2.spaceBefore > 3 * m2.size || p2.inlines.some((i) => i.type === "drawing")) return false;
  // The paragraph ran to the end of the page: its last line is a full line.
  const s = m1.size;
  if (m1.lastLine.bbox[2] < c.x1 - p1.indentRight - 2.5 * s) return false;
  // The continuation starts at the paragraph's left edge (a new paragraph would be indented).
  const left = c.x0 + p1.indentLeft;
  if (Math.abs(m2.firstLine.bbox[0] - left) > 1.5) return false;
  const last = [...p1.inlines].reverse().find((i): i is Extract<Inline, { type: "text" }> => i.type === "text");
  const next = p2.inlines.find((i): i is Extract<Inline, { type: "text" }> => i.type === "text");
  if (last && next && last.text.endsWith("-") && /^\p{Ll}/u.test(next.text)) {
    last.text = last.text.slice(0, -1);
    p1.inlines.push({ type: "softHyphen", style: last.style });
  } else if (last && !/\s$/.test(last.text)) {
    p1.inlines.push({ type: "text", text: " ", style: { ...last.style, charSpacing: 0, position: 0, underline: "none" } });
  }
  p1.inlines.push(...p2.inlines);
  m1.lines += m2.lines;
  m1.chars += m2.chars;
  m1.lastLine = m2.lastLine;
  return true;
}

/**
 * Joins what a natural page break cut in two: the last block of one page and the first of the
 * next. Removes the continuation from `next` when it was merged.
 */
export function joinAcrossPages(prev: Block[], next: Block[], c: Container, meta: Map<Paragraph, ParagraphMeta>, paragraphs: boolean): void {
  const a = prev[prev.length - 1];
  const b = next[0];
  if (!a || !b) return;
  if (a.type === "table" && b.type === "table" && !a.asColumns && !b.asColumns) {
    if (mergeTables(a, b)) next.shift();
  } else if (paragraphs && a.type === "p" && b.type === "p") {
    if (mergeParagraphs(a, b, c, meta)) next.shift();
  }
}
