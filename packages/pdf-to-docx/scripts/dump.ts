// Debug: node scripts/dump.ts file.pdf [page1based]
import { readFileSync } from "node:fs";
import { loadMuPdf } from "../src/extract/mupdfLoader.ts";
import { PdfSource } from "../src/extract/document.ts";

const [file, pageArg] = process.argv.slice(2);
const mupdf = await loadMuPdf();
const src = new PdfSource(mupdf, new Uint8Array(readFileSync(file!)));
console.log(JSON.stringify(src.meta()));
const pages = pageArg ? [Number(pageArg) - 1] : Array.from({ length: src.pageCount }, (_, i) => i);
const f1 = (n: number) => n.toFixed(1);
for (const i of pages) {
  const p = src.extractPage(i);
  console.log(`=== page ${i + 1} ${f1(p.width)}x${f1(p.height)} frags=${p.fragments.length} graphics=${p.graphics.length} links=${p.links.length}`);
  for (const fr of p.fragments) {
    const text = fr.spans.map((s) => s.chars.map((c) => c.c).join("")).join("|");
    const fonts = [...new Set(fr.spans.map((s) => `${s.font.name}${s.font.bold ? "/B" : ""}${s.font.italic ? "/I" : ""}@${f1(s.size)}#${s.color}`))].join(",");
    console.log(`  T [${fr.bbox.map(f1).join(",")}] bl=${f1(fr.baseline)} dir=${fr.dir.map(f1)} ${fr.invisible ? "INV " : ""}${JSON.stringify(text).slice(0, 90)} {${fonts}}`);
  }
  for (const g of p.graphics) {
    if (g.kind === "path") {
      const ops = g.segs.map((s) => s.op).join("");
      console.log(`  P [${g.bbox.map(f1).join(",")}] ${ops.slice(0, 30)}${ops.length > 30 ? "…" + ops.length : ""} fill=${g.fill?.color ?? "-"} stroke=${g.stroke ? g.stroke.color + "/" + f1(g.stroke.width) : "-"}${g.clip ? " clip" : ""}${g.complex ? " COMPLEX" : ""}`);
    } else if (g.kind === "image") {
      console.log(`  I [${g.bbox.map(f1).join(",")}] vis=[${g.visible.map(f1).join(",")}] rot=${g.rotation} flipV=${g.flipV} ${g.mime} ${g.pixelWidth}x${g.pixelHeight} ${g.data.length}B${g.complex ? " COMPLEX" : ""}`);
    } else console.log(`  R [${g.bbox.map(f1).join(",")}]`);
  }
  for (const l of p.links) console.log(`  L [${l.bbox.map(f1).join(",")}] ${l.uri ?? "page " + l.page}`);
}
src.close();
