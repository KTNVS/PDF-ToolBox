// node scripts/split-convert.ts in.pdf outDir : one DOCX per page
import { readFileSync, writeFileSync } from "node:fs";
import { convertPdfToDocx } from "../src/index.ts";
import * as mupdf from "mupdf";
const [inp, out] = process.argv.slice(2);
const bytes = new Uint8Array(readFileSync(inp!));
const n = mupdf.Document.openDocument(bytes, "application/pdf").countPages();
for (let i = 0; i < n; i++) writeFileSync(`${out}/p${String(i + 1).padStart(2, "0")}.docx`, (await convertPdfToDocx(bytes, { pages: [i] })).docx);
console.log(n, "pages");
