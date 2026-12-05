// Debug: node scripts/debug-fonts.ts file.pdf [outDir]
// Lists the fonts the DOCX would embed. With outDir, writes each as .ttf plus fonts.png, a sample
// line drawn with every rebuilt font (blank where the PDF never used a character).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PdfSource } from "../src/extract/document.ts";
import { loadMuPdf } from "../src/extract/mupdfLoader.ts";
import { layoutDocument } from "../src/layout/document.ts";

const [file, outDir] = process.argv.slice(2);
if (!file) throw new Error("usage: debug-fonts.ts file.pdf [outDir]");
const mupdf = await loadMuPdf();
const src = new PdfSource(mupdf, new Uint8Array(readFileSync(file)));
const doc = layoutDocument(mupdf, src, Array.from({ length: src.pageCount }, (_, i) => i), {});
const sample = "The quick brown fox jumps over the lazy dog 0123456789 (x+y)=z “a” — é";
const lineH = 40;
let pix: InstanceType<typeof mupdf.Pixmap> | null = null;
let dev: InstanceType<typeof mupdf.DrawDevice> | null = null;
if (outDir) {
  mkdirSync(outDir, { recursive: true });
  pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 1200, lineH * doc.fonts.length + 16], false);
  pix.clear(255);
  dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
}
const label = new mupdf.Font("Helvetica");
doc.fonts.forEach((f, i) => {
  const style = f.bold && f.italic ? "BoldItalic" : f.bold ? "Bold" : f.italic ? "Italic" : "Regular";
  const fallback = f.fallback ? `, fallback ${f.fallback.family} (${f.fallback.generic})` : "";
  console.log(`${f.family} ${style}: ${f.data.length} B${fallback}`);
  if (!outDir || !dev) return;
  writeFileSync(join(outDir, `${f.family.replace(/\W+/g, "_")}-${style}.ttf`), f.data);
  const font = new mupdf.Font(f.family, f.data);
  const t = new mupdf.Text();
  t.showString(label, [9, 0, 0, -9, 8, 28 + i * lineH], `${f.family} ${style}`);
  t.showString(font, [22, 0, 0, -22, 230, 30 + i * lineH], sample);
  dev.fillText(t, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, [0, 0, 0], 1);
});
if (outDir && dev && pix) {
  dev.close();
  writeFileSync(join(outDir, "fonts.png"), pix.asPNG());
}
console.log(`body font: ${doc.defaults.font}`);
src.close();
