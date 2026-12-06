// Dev harness: node scripts/compare.ts outDir file1.pdf [file2.pdf ...]
// Converts each PDF, renders the DOCX with LibreOffice, and writes side-by-side PNGs (original | converted).
// Env: SOFFICE (LibreOffice path), PAGES=1,3 (pages to render), DPI, OVERLAY=1 (red/blue overlay), EMBED=0 (no embedded fonts),
// FORMAT=odt|pptx|odp (export format instead of DOCX), PRINT=1 (page-image export), TAGS=0 (ignore Tagged PDF structure).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import * as mupdf from "mupdf";
import { exportPdf, type ExportFormat } from "../src/index.ts";

const SOFFICE = process.env.SOFFICE ?? "soffice";
const [outDir, ...files] = process.argv.slice(2);
if (!outDir || files.length === 0) throw new Error("usage: compare.ts outDir file.pdf...");
mkdirSync(outDir, { recursive: true });
const pageFilter = process.env.PAGES ? process.env.PAGES.split(",").map(Number) : null;

const format = (process.env.FORMAT ?? "docx") as ExportFormat;
const docxPaths: string[] = [];
for (const f of files) {
  const name = basename(f).replace(/\.pdf$/i, "").replace(/[^\w-]+/g, "_");
  const t = performance.now();
  const r = await exportPdf(new Uint8Array(readFileSync(f)), { format, mode: process.env.PRINT ? "print" : "editable", embedFonts: process.env.EMBED !== "0", tags: process.env.TAGS !== "0" });
  const p = join(outDir, `${name}.${r.extension}`);
  writeFileSync(p, r.data);
  docxPaths.push(p);
  console.log(`${name}: ${r.pageCount} pages, ${(r.data.length / 1024).toFixed(0)} KB, ${Math.round(performance.now() - t)} ms`);
}
const profile = "file:///" + resolve(outDir, "..", "lo-profile").split(String.fromCharCode(92)).join("/");
execFileSync(SOFFICE, ["--headless", "--norestore", `-env:UserInstallation=${profile}`, "--convert-to", "pdf", "--outdir", outDir, ...docxPaths], { stdio: "pipe" });

const DPI = Number(process.env.DPI ?? 60);
for (let k = 0; k < files.length; k++) {
  const orig = mupdf.Document.openDocument(readFileSync(files[k]!), "application/pdf");
  const convPath = docxPaths[k]!.replace(/\.\w+$/, ".pdf");
  if (!existsSync(convPath)) {
    console.log(`  !! LibreOffice produced no PDF for ${convPath}`);
    continue;
  }
  const conv = mupdf.Document.openDocument(readFileSync(convPath), "application/pdf");
  const n1 = orig.countPages();
  const n2 = conv.countPages();
  console.log(`  ${basename(convPath)}: original ${n1} pages, converted ${n2} pages${n1 !== n2 ? "  <-- PAGE COUNT DIFFERS" : ""}`);
  const s = DPI / 72;
  for (let i = 0; i < Math.max(n1, n2); i++) {
    if (pageFilter && !pageFilter.includes(i + 1)) continue;
    const render = (d: mupdf.Document, idx: number) => (idx < d.countPages() ? d.loadPage(idx).toPixmap([s, 0, 0, s, 0, 0], mupdf.ColorSpace.DeviceRGB, false, true) : null);
    const a = render(orig, i);
    const b = render(conv, i);
    if (process.env.OVERLAY && a && b && a.getWidth() === b.getWidth() && a.getHeight() === b.getHeight()) {
      // Original ink in red, converted ink in blue; overlap shows dark.
      // Allocate first: getPixels() views the WASM heap, which a later allocation can move.
      const ov = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, a.getWidth(), a.getHeight()], false);
      const pa = a.getPixels();
      const pb = b.getPixels();
      const po = ov.getPixels();
      for (let k = 0; k < pa.length; k += 3) {
        const ia = 255 - (pa[k]! + pa[k + 1]! + pa[k + 2]!) / 3;
        const ib = 255 - (pb[k]! + pb[k + 1]! + pb[k + 2]!) / 3;
        po[k] = 255 - ib;
        po[k + 1] = 255 - Math.max(ia, ib);
        po[k + 2] = 255 - ia;
      }
      writeFileSync(join(outDir, `${basename(convPath, ".pdf")}-p${i + 1}-overlay.png`), ov.asPNG());
    }
    const w = (a?.getWidth() ?? 0) + (b?.getWidth() ?? 0) + 12;
    const h = Math.max(a?.getHeight() ?? 0, b?.getHeight() ?? 0) + 4;
    const out = new mupdf.PDFDocument();
    const xobj: Record<string, unknown> = {};
    let content = "";
    let x = 2;
    [a, b].forEach((p, j) => {
      if (!p) return;
      xobj["I" + j] = out.addImage(new mupdf.Image(p));
      const y = h - 2 - p.getHeight();
      content += `q ${p.getWidth()} 0 0 ${p.getHeight()} ${x} ${y} cm /I${j} Do Q 1 0 0 RG ${x} ${y} ${p.getWidth()} ${p.getHeight()} re S\n`;
      x += p.getWidth() + 8;
    });
    const res = out.addObject({ XObject: xobj });
    out.insertPage(-1, out.addPage([0, 0, w, h], 0, res, content));
    const png = out.loadPage(0).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, false, true).asPNG();
    writeFileSync(join(outDir, `${basename(convPath, ".pdf")}-p${i + 1}.png`), png);
  }
}
