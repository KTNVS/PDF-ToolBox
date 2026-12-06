import { readFileSync } from "node:fs";
import { loadMuPdf } from "../src/extract/mupdfLoader.ts";
import { PdfSource } from "../src/extract/document.ts";
import { layoutDocument } from "../src/layout/document.ts";
import type { Block, Inline } from "../src/doc.ts";
const mupdf = await loadMuPdf();
const src = new PdfSource(mupdf, new Uint8Array(readFileSync(process.argv[2]!)), { tags: process.env.TAGS !== "0" });
const doc = layoutDocument(mupdf, src, [Number(process.argv[3]) - 1], {});
const text = (xs: Inline[]): string => xs.map((i) => (i.type === "text" ? i.text : i.type === "tab" ? "→" : i.type === "link" ? text(i.children) : "")).join("");
const show = (bs: Block[], ind: string) => {
  for (const b of bs) {
    if (b.type === "p") {
      const kind = b.styleId ? ` ${b.styleId}` : b.numbering ? ` list${b.numbering.numId}.${b.numbering.level}` : "";
      console.log(ind + `[${b.align} L${b.indentLeft.toFixed(1)} R${b.indentRight.toFixed(1)} sb${b.spaceBefore}${kind}]`, JSON.stringify(text(b.inlines)).slice(0, 90));
    }
    else { console.log(ind + `TABLE cols=${b.columns.map((c) => c.toFixed(0)).join(",")}`); b.rows.forEach((r, ri) => r.cells.forEach((c, ci) => { console.log(ind + `  r${ri}c${ci}:`); show(c.blocks, ind + "    "); })); }
  }
};
show(doc.body, "");
