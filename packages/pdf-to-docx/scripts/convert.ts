// Usage: npm run convert -- input.pdf [output.docx|.odt|.md|.pptx|.odp|.txt|.json|.png|.jpg] [--print]
// The output's extension picks the format (DOCX by default); --print writes page images instead.
// .png and .jpg export every page as an image, in a .zip.
// Markdown with images is written as a .zip, as the app does.
import { writeFileSync, readFileSync } from "node:fs";
import { exportPdf, type ExportFormat } from "../src/index.ts";

const args = process.argv.slice(2);
const print = args.includes("--print");
const [input, out] = args.filter((a) => a !== "--print");
if (!input) {
  console.error("Usage: npm run convert -- input.pdf [output.docx|.odt|.md|.pptx|.odp|.txt|.json|.png|.jpg] [--print]");
  process.exit(1);
}
const output = out ?? input.replace(/\.pdf$/i, "") + ".docx";
const ext = /\.(\w+)$/.exec(output)?.[1]?.toLowerCase() ?? "docx";
const formats: Record<string, ExportFormat> = { docx: "docx", odt: "odt", md: "md", pptx: "pptx", odp: "odp", txt: "txt", json: "json", png: "images", jpg: "images" };
const format = formats[ext];
if (!format) {
  console.error(`Unknown output format: .${ext}`);
  process.exit(1);
}
const started = performance.now();
const result = await exportPdf(readFileSync(input), { format, mode: print ? "print" : "editable", image: { format: ext === "jpg" ? "jpeg" : "png" } });
const path = result.extension === ext ? output : output.replace(/\.\w+$/, `.${result.extension}`);
writeFileSync(path, result.data);
console.log(`${result.pageCount} page(s) -> ${path} in ${Math.round(performance.now() - started)} ms`);
