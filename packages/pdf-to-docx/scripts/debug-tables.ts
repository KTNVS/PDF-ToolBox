import { readFileSync } from "node:fs";
import { loadMuPdf } from "../src/extract/mupdfLoader.ts";
import { PdfSource } from "../src/extract/document.ts";
import { buildLines, lineText } from "../src/layout/lines.ts";
import { classify, dedupe } from "../src/layout/graphics.ts";
import { applyDecorations } from "../src/layout/decorations.ts";
import { detectTables } from "../src/layout/tables.ts";
const mupdf = await loadMuPdf();
const src = new PdfSource(mupdf, new Uint8Array(readFileSync(process.argv[2]!)));
const page = src.extractPage(Number(process.argv[3] ?? 1) - 1);
const { lines } = buildLines(page.fragments);
const cls = classify(dedupe(page.graphics), [0, 0, page.width, page.height]);
const used = applyDecorations(lines, cls.rules, cls.boxes);
const rules = cls.rules.filter((r) => !r.sources.some((s) => used.has(s)));
const det = detectTables(rules, cls.boxes, lines, cls.others, 10);
const f = (n: number) => n.toFixed(1);
for (const t of det.tables) {
  console.log("TABLE", t.bbox.map(f).join(","), "xs", t.xs.map(f).join(" "), "ys", t.ys.map(f).join(" "));
  for (const c of t.cells) console.log("  ", c.r0, c.r1, c.c0, c.c1, c.lines.map((l) => lineText(l).trim()).join(" | "));
}
