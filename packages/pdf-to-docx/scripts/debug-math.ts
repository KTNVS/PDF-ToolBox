// node scripts/debug-math.ts file.pdf page : print equations found on a page
import { readFileSync } from "node:fs";
import { loadMuPdf } from "../src/extract/mupdfLoader.ts";
import { PdfSource } from "../src/extract/document.ts";
import { layoutDocument } from "../src/layout/document.ts";
import type { Block, Inline, MathNode } from "../src/doc.ts";
const mupdf = await loadMuPdf();
const src = new PdfSource(mupdf, new Uint8Array(readFileSync(process.argv[2]!)));
const doc = layoutDocument(mupdf, src, [Number(process.argv[3]) - 1], {});
const m = (ns: MathNode[]): string => ns.map((n) => {
  switch (n.k) {
    case "r": return n.text;
    case "f": return `(${m(n.num)})/(${m(n.den)})`;
    case "rad": return `√(${m(n.e)})`;
    case "sup": return `${m(n.e)}^{${m(n.sup)}}`;
    case "sub": return `${m(n.e)}_{${m(n.sub)}}`;
    case "subsup": return `${m(n.e)}_{${m(n.sub)}}^{${m(n.sup)}}`;
    case "acc": return `acc[${n.chr}](${m(n.e)})`;
    case "nary": return `${n.chr}_{${n.sub ? m(n.sub) : ""}}^{${n.sup ? m(n.sup) : ""}}[${m(n.e)}]`;
    case "d": return `${n.beg}${m(n.e)}${n.end}`;
    case "bar": return `bar(${m(n.e)})`;
    case "m": return `matrix[${n.rows.map((r) => r.map(m).join(" & ")).join(" ; ")}]`;
    case "eqArr": return `aligned{${n.rows.map((r) => r.map(m).join(" &")).join(" \\\\ ")}}`;
    case "phant": return `phantom(${m(n.e)})`;
  }
}).join("");
const walk = (xs: Inline[]) => xs.forEach((i) => { if (i.type === "math") console.log(i.display ? "DISPLAY" : "inline ", m(i.nodes)); if (i.type === "link") walk(i.children); });
const visit = (bs: Block[]) => bs.forEach((b) => (b.type === "p" ? walk(b.inlines) : b.rows.forEach((r) => r.cells.forEach((c) => visit(c.blocks)))));
visit(doc.body);
