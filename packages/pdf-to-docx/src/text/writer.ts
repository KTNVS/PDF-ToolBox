import type { Block, Cell, Inline, Paragraph, Table, WordDocument } from "../doc.ts";
import { inlineText, mathText, Numbering } from "../slides/common.ts";

const plain = (inlines: Inline[]): string => inlines.map((i) => (i.type === "text" ? i.text : i.type === "link" ? plain(i.children) : "")).join("");

/** Paragraph `b` run on after `a`, which ended where its table cell did. */
function joined(a: Paragraph, b: Paragraph): Paragraph {
  const inlines = [...a.inlines];
  const last = inlines[inlines.length - 1];
  if (last?.type === "softHyphen") inlines.pop();
  else if (last?.type === "text") inlines[inlines.length - 1] = { ...last, text: last.text.replace(/\s*$/, " ") };
  return { ...a, inlines: [...inlines, ...b.inlines] };
}

/**
 * A borderless table of running text (newspaper columns, cut into rows where they cross a page)
 * in reading order: cell by cell, with a paragraph that runs on into the next cell joined back up.
 * Null for any other table, which reads as a table.
 */
export function proseColumns(t: Table): Block[] | null {
  const cells = t.rows.flatMap((r) => r.cells.filter((c) => c.vMerge !== "continue"));
  if (t.rows.some((r) => r.cells.length < 2) || cells.some((c) => c.shading || Object.values(c.borders).some(Boolean))) return null;
  const texts = cells.map((c) => c.blocks.map((b) => (b.type === "p" ? plain(b.inlines) : "")).join(" ").trim()).filter(Boolean);
  if (texts.length === 0 || texts.reduce((n, s) => n + s.length, 0) / texts.length < 60) return null;
  const out: Block[] = [];
  let runsOn = false;
  for (const c of cells) {
    c.blocks.forEach((b, k) => {
      const prev = out[out.length - 1];
      if (k === 0 && runsOn && b.type === "p" && prev?.type === "p" && /^\p{Ll}/u.test(plain(b.inlines).trimStart())) out[out.length - 1] = joined(prev, b);
      else out.push(b);
    });
    const last = c.blocks[c.blocks.length - 1];
    if (last) runsOn = last.type === "p" && !/[.!?:;"”')\]]\s*$/.test(plain(last.inlines));
  }
  return out;
}

/**
 * Plain text in reading order: a blank line between paragraphs, list items on lines of their own
 * with their labels, table rows with tab-separated cells, equations as Unicode ("x² + y²"), and the
 * footnotes at the end. Page headers and footers are left out: they repeat on every page.
 */
export function writeText(doc: WordDocument): string {
  const numbering = new Numbering(doc.lists);
  const text = (p: Paragraph) => inlineText(p.inlines, (nodes) => mathText(nodes)).replace(/[ \u00a0]+\n/g, "\n").trim();
  const cell = (c: Cell) => c.blocks.map((b) => (b.type === "p" ? text(b) : "")).filter(Boolean).join(" ").replace(/\s*\n\s*/g, " ");
  const parts: { text: string; list: boolean }[] = [];
  const add = (blocks: Block[]) => {
    for (const b of blocks) {
      if (b.type === "table") {
        const columns = b.asColumns ? b.rows.flatMap((r) => r.cells.flatMap((c) => c.blocks)) : proseColumns(b);
        if (columns) {
          add(columns);
          continue;
        }
        const rows = b.rows.map((r) => r.cells.map((c) => (c.vMerge === "continue" ? "" : cell(c))).join("\t").replace(/\t+$/, ""));
        const t = rows.filter((r) => r.trim()).join("\n");
        if (t) parts.push({ text: t, list: false });
        continue;
      }
      // A boxed aside the text wraps around (a text box anchored here) reads before it.
      for (const i of b.inlines) if (i.type === "drawing" && i.drawing.kind === "textbox" && i.drawing.wrap) add(i.drawing.blocks);
      const item = numbering.next(b);
      const t = text(b);
      if (!t) continue;
      if (item) parts.push({ text: `${"  ".repeat(b.numbering!.level)}${item.label} ${t}`, list: true });
      // Numbers kept as text ("1. ", "a) ") make a list all the same.
      else parts.push({ text: t, list: /^(?:[•◦▪●○■*\-–]|\(?(?:\d{1,3}|[a-zA-Z]|[ivxlcdmIVXLCDM]{1,6})[.)])\s/.test(t) });
    }
  };
  add(doc.body);
  const notes = doc.footnotes
    .map((n) => {
      const mark = n.blocks[0]?.inlines.find((i) => i.type === "footnoteMark");
      const t = n.blocks.map(text).filter(Boolean).join(" ");
      return t ? `[${(mark?.type === "footnoteMark" && mark.mark) || n.id}] ${t}` : "";
    })
    .filter(Boolean);
  let out = "";
  parts.forEach((p, k) => {
    if (k > 0) out += p.list && parts[k - 1]!.list ? "\n" : "\n\n";
    out += p.text;
  });
  if (notes.length > 0) out += `\n\n${"_".repeat(10)}\n${notes.join("\n")}`;
  return out + "\n";
}
