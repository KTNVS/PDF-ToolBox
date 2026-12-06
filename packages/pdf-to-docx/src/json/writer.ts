import type { Cell, Inline, Paragraph, RunStyle, Table } from "../doc.ts";
import type { PdfSource } from "../extract/document.ts";
import type { MuPdf } from "../extract/mupdfLoader.ts";
import { analyseDocument, assignHeadings, type LayoutOptions } from "../layout/document.ts";
import { placedParagraphs, ruledTable } from "../layout/flow.ts";
import type { Container } from "../layout/paragraphs.ts";
import type { Line } from "../layout/lines.ts";
import { mathToLatex } from "../markdown/latex.ts";
import { inlineText, listLabel, Numbering } from "../slides/common.ts";

/**
 * The document as JSON: every page broken down into its elements in reading order (headings,
 * paragraphs, list items, tables, equations, images, page headers and footers), each with its
 * box on the page and, for text, its runs. Lengths are points from the page's top-left corner.
 * The schema is described in the package README.
 */

type Box = [number, number, number, number];

interface JsonRun {
  text?: string;
  /** An equation, in LaTeX. */
  math?: string;
  font?: string;
  size?: number;
  bold?: true;
  italic?: true;
  underline?: true;
  strike?: true;
  smallCaps?: true;
  /** Raised or lowered text. */
  script?: "super" | "sub";
  color?: string;
  link?: string;
}

type JsonElement =
  | { type: "heading"; level: number; text: string; box: Box; runs: JsonRun[] }
  | { type: "paragraph" | "header" | "footer"; text: string; box: Box; align: Paragraph["align"]; runs: JsonRun[] }
  | { type: "listItem"; level: number; label: string; ordered: boolean; text: string; box: Box; runs: JsonRun[] }
  | { type: "equation"; latex: string; box: Box }
  | { type: "table"; box: Box; rows: { text: string; colSpan?: number; rowSpan?: number }[][] }
  | { type: "image"; box: Box; description?: string };

const r1 = (v: number) => Math.round(v * 10) / 10;
const box = (x0: number, y0: number, x1: number, y1: number): Box => [r1(x0), r1(y0), r1(x1), r1(y1)];
const latexOf = (nodes: Parameters<typeof mathToLatex>[0], display: boolean) => (display ? `$$${mathToLatex(nodes)}$$` : `$${mathToLatex(nodes)}$`);

/** Runs of a paragraph, neighbours with the same look merged. Defaults (not bold, the body font...) are left out. */
function runs(inlines: Inline[], d: { font: string; size: number; color: string; name: (font: string) => string }, link?: string): JsonRun[] {
  const out: JsonRun[] = [];
  const look = (s: RunStyle): JsonRun => {
    const r: JsonRun = {};
    if (s.font !== d.font) r.font = d.name(s.font);
    if (Math.abs(s.size - d.size) >= 0.25) r.size = r1(s.size);
    if (s.bold) r.bold = true;
    if (s.italic) r.italic = true;
    if (s.underline !== "none") r.underline = true;
    if (s.strike) r.strike = true;
    if (s.smallCaps) r.smallCaps = true;
    if (s.vertAlign === "superscript" || s.position > 0.25 * s.size) r.script = "super";
    else if (s.vertAlign === "subscript" || s.position < -0.25 * s.size) r.script = "sub";
    if (s.color.toUpperCase() !== d.color.toUpperCase()) r.color = `#${s.color.toUpperCase()}`;
    if (link) r.link = link;
    return r;
  };
  const push = (text: string, s: RunStyle | null) => {
    const r = s ? look(s) : link ? { link } : {};
    const last = out[out.length - 1];
    if (last && last.text !== undefined && JSON.stringify({ ...last, text: "" }) === JSON.stringify({ ...r, text: "" })) last.text += text;
    else out.push({ text, ...r });
  };
  for (const i of inlines) {
    if (i.type === "text") push(i.text, i.style);
    else if (i.type === "tab") push("\t", i.style);
    else if (i.type === "break") push("\n", null);
    else if (i.type === "field") push(i.placeholder, i.style);
    else if (i.type === "footnoteRef") push(i.mark ?? String(i.id), { ...i.style, vertAlign: "superscript" });
    else if (i.type === "link") out.push(...runs(i.children, d, i.uri ?? (i.anchor ? `#${i.anchor}` : link)));
    else if (i.type === "math") out.push({ math: mathToLatex(i.nodes) });
  }
  return out.filter((r) => r.math !== undefined || r.text);
}

function tableRows(t: Table): { text: string; colSpan?: number; rowSpan?: number }[][] {
  const cellText = (c: Cell) =>
    c.blocks
      .map((b) => (b.type === "p" ? inlineText(b.inlines, latexOf) : ""))
      .filter((s) => s.trim())
      .join("\n")
      .trim();
  const rows = t.rows.filter((r) => r.cells.length > 0);
  const starts = rows.map((r) => {
    let g = 0;
    return r.cells.map((c) => {
      const s = g;
      g += Math.max(1, c.gridSpan);
      return s;
    });
  });
  return rows.map((row, ri) =>
    row.cells.flatMap((c, ci) => {
      if (c.vMerge === "continue") return [];
      const out: { text: string; colSpan?: number; rowSpan?: number } = { text: cellText(c) };
      if (c.gridSpan > 1) out.colSpan = c.gridSpan;
      if (c.vMerge === "restart") {
        let down = 1;
        for (let r = ri + 1; r < rows.length; r++) {
          const k = starts[r]!.indexOf(starts[ri]![ci]!);
          if (k < 0 || rows[r]!.cells[k]!.vMerge !== "continue") break;
          down++;
        }
        if (down > 1) out.rowSpan = down;
      }
      return [out];
    }),
  );
}

/** The document's pages as a JSON string (pretty-printed). */
export function documentJson(
  mupdf: MuPdf,
  src: PdfSource,
  indices: number[],
  options: LayoutOptions,
  properties: { title: string | null; author: string | null; subject: string | null; keywords: string | null },
): string {
  const A = analyseDocument(mupdf, src, indices, { ...options, footnotes: false, squeeze: false });
  // Embedded fonts' names carry the document's tag (see FontLibrary); JSON names the family.
  const d = { font: A.bodyFont, size: A.bodySize, color: A.bodyColor, name: (f: string) => src.fonts?.plainFamily(f) ?? f };
  type Placed = { p: Paragraph; box: Box; role: "body" | "header" | "footer" };
  const pages = A.analyses.map((a) => {
    const place = (lines: Line[], role: (top: number) => Placed["role"]): Placed[] => {
      if (lines.length === 0) return [];
      const c: Container = { x0: Math.min(...lines.map((l) => l.bbox[0])), x1: Math.max(...lines.map((l) => l.bbox[2])) };
      return placedParagraphs(lines, c, A.flowCtx).map((pp) => {
        // The paragraph's own lines give its box; the placement gives top and bottom.
        const x0 = pp.c.x0 + pp.paragraph.indentLeft + Math.min(0, pp.paragraph.firstLine);
        const x1 = pp.c.x1 - Math.max(0, pp.paragraph.indentRight);
        return { p: pp.paragraph, box: box(x0, pp.top, x1, pp.bottom), role: role(pp.top) };
      });
    };
    const body = place(a.lines, () => "body");
    const hf = place([...a.hf], (top) => (top < a.page.height / 2 ? "header" : "footer"));
    return { a, body, hf };
  });
  // Heading levels come from sizes across the whole document.
  assignHeadings(
    pages.flatMap((pg) => pg.body.map((x) => x.p)),
    A.paraMeta,
    A.bodySize,
  );
  const numbering = new Numbering(A.flowCtx.lists);

  const out = pages.map(({ a, body, hf }, k) => {
    const items: { top: number; x0: number; x1: number; el: JsonElement }[] = [];
    const text = (p: Paragraph) => inlineText(p.inlines, latexOf).trim();
    for (const { p, box: b, role } of body) {
      const item = numbering.next(p);
      const t = text(p);
      if (!t) continue;
      const rs = runs(p.inlines, d);
      let el: JsonElement;
      const only = p.inlines.filter((i) => !(i.type === "text" && !i.text.trim()));
      if (only.length === 1 && only[0]!.type === "math" && only[0]!.display) el = { type: "equation", latex: mathToLatex(only[0]!.nodes), box: b };
      else if (item) el = { type: "listItem", level: p.numbering!.level, label: listLabel(item.level, item.value), ordered: item.level.format !== "bullet", text: t, box: b, runs: rs };
      else if (p.styleId?.startsWith("Heading")) el = { type: "heading", level: Number(p.styleId.slice(7)), text: t, box: b, runs: rs };
      else el = { type: role === "body" ? "paragraph" : role, text: t, box: b, align: p.align, runs: rs };
      items.push({ top: b[1], x0: b[0], x1: b[2], el });
    }
    // Tables and images go before the first text below them in the same column.
    const extra: { top: number; x0: number; x1: number; el: JsonElement }[] = [];
    for (const t of a.tables) {
      const { table } = ruledTable(t, { x0: t.bbox[0], x1: t.bbox[2] }, t.bbox[1], A.flowCtx);
      extra.push({ top: t.bbox[1], x0: t.bbox[0], x1: t.bbox[2], el: { type: "table", box: box(...t.bbox), rows: tableRows(table) } });
    }
    for (const pd of a.drawings) {
      const dr = pd.drawing;
      const pictured = dr.kind === "picture" || (dr.kind === "group" && dr.children.some((c) => c.kind === "picture"));
      if (!pictured) continue;
      const description = dr.kind === "picture" ? dr.description : undefined;
      extra.push({ top: pd.bbox[1], x0: pd.bbox[0], x1: pd.bbox[2], el: { type: "image", box: box(...pd.bbox), ...(description ? { description } : {}) } });
    }
    const ordered = [...items];
    for (const e of extra.sort((p, q) => p.top - q.top)) {
      const at = ordered.findIndex((x) => x.top >= e.top && x.x0 < e.x1 && x.x1 > e.x0);
      ordered.splice(at < 0 ? ordered.length : at, 0, e);
    }
    const headers = hf.filter((x) => x.role === "header");
    const footers = hf.filter((x) => x.role === "footer");
    const band = (xs: Placed[]): JsonElement[] =>
      xs.flatMap(({ p, box: b, role }) => {
        const t = text(p);
        return t ? [{ type: role as "header" | "footer", text: t, box: b, align: p.align, runs: runs(p.inlines, d) }] : [];
      });
    return {
      page: indices[k]! + 1,
      width: r1(a.page.width),
      height: r1(a.page.height),
      elements: [...band(headers), ...ordered.map((x) => x.el), ...band(footers)],
    };
  });

  // Pretty-printed, with number arrays (boxes) kept on one line.
  const json = JSON.stringify(
    {
      format: "pdf-toolbox/document",
      version: 1,
      metadata: { ...properties, pages: out.length },
      defaults: { font: d.name(d.font), size: r1(d.size), color: `#${d.color.toUpperCase()}` },
      pages: out,
    },
    null,
    2,
  );
  return json.replace(/\[\s+(-?[\d.]+(?:,\s+-?[\d.]+)*)\s+\]/g, (_, inner: string) => `[${inner.split(/,\s+/).join(", ")}]`);
}
