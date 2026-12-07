// Dev harness: node scripts/regress.ts outDir [file.pdf ...]
// Exports each PDF (by default every PDF under test_pdfs/) to DOCX, ODT, PPTX and ODP, renders the files with
// LibreOffice and writes outDir/results.json: page counts and the share of the original's text lines that appear
// unchanged on the same page of the render (or the page either side).
// node scripts/regress.ts --diff baseDir newDir: what changed between two runs.
// Env: SOFFICE (LibreOffice path), FORMATS=docx,odt (a subset), TEST_PDFS (folder of test PDFs),
// TAGS=0 (ignore the PDF's structure tags), RENDERER=office (DOCX in Word and PPTX in PowerPoint through office-render.ps1; ODT and ODP stay in LibreOffice).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import * as mupdf from "mupdf";
import { exportPdf, type ExportFormat } from "../src/index.ts";

// mupdf frees what an export leaves behind through finalizers, but the collector doesn't count its
// heap, so a run of many large files fills it before they run. Collect and yield after each file.
setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;
const settle = async () => {
  gc();
  await new Promise((r) => setTimeout(r, 50));
};

interface Result {
  pages: number;
  rendered: number | null;
  lines: number;
  found: number;
}
type Results = Record<string, Record<string, Result>>;

const args = process.argv.slice(2);
if (args[0] === "--diff") {
  diff(args[1]!, args[2]!);
} else {
  await run(args[0], args.slice(1));
}

async function run(outDir: string | undefined, files: string[]) {
  if (!outDir) throw new Error("usage: regress.ts outDir [file.pdf...] | --diff baseDir newDir");
  mkdirSync(outDir, { recursive: true });
  const root = process.env.TEST_PDFS ?? resolve(dirname(fileURLToPath(import.meta.url)), "../../../test_pdfs");
  if (files.length === 0) {
    for (const dir of [root, join(root, "latex"), join(root, "synthetic")]) {
      if (!existsSync(dir)) continue;
      for (const f of readdirSync(dir)) if (f.toLowerCase().endsWith(".pdf")) files.push(join(dir, f));
    }
  }
  const formats = (process.env.FORMATS ?? "docx,odt,pptx,odp").split(",") as ExportFormat[];
  const results: Results = {};
  for (const format of formats) {
    const dir = join(outDir, format);
    mkdirSync(dir, { recursive: true });
    const outputs: string[] = [];
    for (const f of files) {
      const name = basename(f).replace(/\.pdf$/i, "").replace(/[^\w-]+/g, "_");
      const r = await exportPdf(new Uint8Array(readFileSync(f)), { format, tags: process.env.TAGS !== "0" });
      const p = join(dir, `${name}.${r.extension}`);
      writeFileSync(p, r.data);
      outputs.push(p);
      await settle();
    }
    const office = process.env.RENDERER === "office" && (format === "docx" || format === "pptx");
    const profile = "file:///" + resolve(outDir, `lo-profile-${format}`).split("\\").join("/");
    try {
      if (office) {
        const script = join(dirname(fileURLToPath(import.meta.url)), "office-render.ps1");
        const log = execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, dir, ...outputs], { encoding: "utf8", timeout: 20 * 60_000 });
        if (log.trim()) console.log(log.trim());
      } else {
        execFileSync(process.env.SOFFICE ?? "soffice", ["--headless", "--norestore", `-env:UserInstallation=${profile}`, "--convert-to", "pdf", "--outdir", dir, ...outputs], { stdio: "pipe" });
      }
    } catch (e) {
      console.log(`  !! ${office ? "Office" : "LibreOffice"} failed for ${format}: ${(e as Error).message.split("\n")[0]}`);
    }
    for (const [k, f] of files.entries()) {
      const name = basename(outputs[k]!).replace(/\.\w+$/, "");
      const rendered = outputs[k]!.replace(/\.\w+$/, ".pdf");
      const orig = mupdf.Document.openDocument(readFileSync(f), "application/pdf");
      const conv = existsSync(rendered) ? mupdf.Document.openDocument(readFileSync(rendered), "application/pdf") : null;
      const r = score(orig, conv);
      // mupdf's heap isn't collected: free what was opened, or a long run runs out of memory.
      orig.destroy();
      conv?.destroy();
      (results[name] ??= {})[format] = r;
      console.log(`${format} ${name}: ${r.pages} -> ${r.rendered ?? "none"} pages, ${pct(r)}`);
    }
  }
  writeFileSync(join(outDir, "results.json"), JSON.stringify(results, null, 1));
}

function pageLines(doc: mupdf.Document, i: number): string[] {
  const page = doc.loadPage(i);
  const stext = page.toStructuredText();
  const t = JSON.parse(stext.asJSON()) as { blocks: { lines?: { text: string }[] }[] };
  stext.destroy();
  page.destroy();
  const out: string[] = [];
  for (const b of t.blocks) {
    for (const l of b.lines ?? []) {
      const s = l.text.replace(/[\uf000-\uf0ff]/g, "").replace(/\s+/g, "").replace(/^[^\p{L}\p{N}(“"]+/u, "");
      if (s.length > 3) out.push(s);
    }
  }
  return out;
}

function score(orig: mupdf.Document, conv: mupdf.Document | null): Result {
  const pages = orig.countPages();
  if (!conv) return { pages, rendered: null, lines: 0, found: 0 };
  const rendered = conv.countPages();
  const conv1 = Array.from({ length: rendered }, (_, i) => new Set(pageLines(conv, i)));
  let lines = 0;
  let found = 0;
  for (let i = 0; i < pages; i++) {
    for (const s of pageLines(orig, i)) {
      lines++;
      if ([i - 1, i, i + 1].some((j) => conv1[j]?.has(s))) found++;
    }
  }
  return { pages, rendered, lines, found };
}

function pct(r: Result): string {
  return r.lines ? `${((100 * r.found) / r.lines).toFixed(1)}%` : "-";
}

function diff(baseDir: string, newDir: string) {
  const a = JSON.parse(readFileSync(join(baseDir, "results.json"), "utf8")) as Results;
  const b = JSON.parse(readFileSync(join(newDir, "results.json"), "utf8")) as Results;
  for (const name of Object.keys(b)) {
    for (const [format, r] of Object.entries(b[name]!)) {
      const o = a[name]?.[format];
      if (!o) continue;
      const d = r.lines && o.lines ? (100 * r.found) / r.lines - (100 * o.found) / o.lines : 0;
      const mark = r.rendered !== o.rendered ? "  <-- PAGES" : d <= -0.5 ? "  <-- WORSE" : d >= 0.5 ? "  better" : "";
      console.log(`${format.padEnd(4)} ${name.padEnd(28)} pages ${o.rendered ?? "-"} -> ${r.rendered ?? "-"} (of ${r.pages})   lines ${pct(o)} -> ${pct(r)}${mark}`);
    }
  }
}
