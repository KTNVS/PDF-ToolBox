// Dev: node scripts/extract-pages.ts in.pdf out.pdf 3,5,7 (1-based)
import { readFileSync, writeFileSync } from "node:fs";
import * as mupdf from "mupdf";
const [inp, out, list] = process.argv.slice(2);
const src = mupdf.Document.openDocument(readFileSync(inp!), "application/pdf") as mupdf.PDFDocument;
const dst = new mupdf.PDFDocument();
for (const n of list!.split(",").map(Number)) dst.graftPage(-1, src, n - 1);
writeFileSync(out!, dst.saveToBuffer("garbage").asUint8Array());
