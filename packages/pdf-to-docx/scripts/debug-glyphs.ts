// node scripts/debug-glyphs.ts file.pdf page [options]
import { readFileSync } from "node:fs";
import * as mupdf from "mupdf";
const [file, pageNo, opts = "preserve-whitespace"] = process.argv.slice(2);
const doc = mupdf.Document.openDocument(readFileSync(file!), "application/pdf");
const page = doc.loadPage(Number(pageNo) - 1);
const seen = new Map<string, number>();
page.toStructuredText(opts).walk({
  onChar(c, _o, font, size) {
    const name = font.getName().replace(/^[A-Z]{6}\+/, "");
    if (!/^(CM|MSAM|MSBM|EUFM|RSFS|LM|Nimbus)/i.test(name) || /Nimbus/.test(name)) return;
    const key = `${name} U+${c.codePointAt(0)!.toString(16).padStart(4, "0")} ${JSON.stringify(c)} @${size.toFixed(1)}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  },
});
for (const [k, n] of [...seen].sort()) console.log(k, "x" + n);
