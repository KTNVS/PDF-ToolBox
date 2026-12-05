import type { Block, Cell, Paragraph, WordDocument } from "../doc.ts";
import { inlineText, listLabel, mathText, Numbering } from "../slides/common.ts";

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
        const rows = b.rows.map((r) => r.cells.map((c) => (c.vMerge === "continue" ? "" : cell(c))).join("\t").replace(/\t+$/, ""));
        const t = rows.filter((r) => r.trim()).join("\n");
        if (t) parts.push({ text: t, list: false });
        continue;
      }
      const item = numbering.next(b);
      const t = text(b);
      if (!t) continue;
      if (item) parts.push({ text: `${"  ".repeat(b.numbering!.level)}${listLabel(item.level, item.value)} ${t}`, list: true });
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
