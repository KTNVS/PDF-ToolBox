// Usage: npm run convert -- input.pdf [output.docx]
import { readFileSync, writeFileSync } from "node:fs";
import { convertPdfToDocx } from "../src/index.ts";

const [input, output = input?.replace(/\.pdf$/i, "") + ".docx"] = process.argv.slice(2);
if (!input) {
  console.error("Usage: npm run convert -- input.pdf [output.docx]");
  process.exit(1);
}
const started = performance.now();
const result = await convertPdfToDocx(readFileSync(input));
writeFileSync(output!, result.docx);
console.log(`${result.pageCount} page(s) -> ${output} in ${Math.round(performance.now() - started)} ms`);
