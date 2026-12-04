// node scripts/debug-region.ts file.pdf page y0 y1 : chars and graphics in a band
import { readFileSync } from "node:fs";
import * as mupdf from "mupdf";
const [file, pageNo, y0s, y1s] = process.argv.slice(2);
const [y0, y1] = [Number(y0s), Number(y1s)];
const doc = mupdf.Document.openDocument(readFileSync(file!), "application/pdf");
const page = doc.loadPage(Number(pageNo) - 1);
const f = (n: number) => n.toFixed(1);
page.toStructuredText("preserve-whitespace,use-cid-for-unknown-unicode").walk({
  beginLine(b) { if (b[3] >= y0 && b[1] <= y1) console.log("LINE", b.map(f).join(",")); },
  onChar(c, o, font, size, q) {
    if (o[1] < y0 || o[1] > y1 + 15) return;
    const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]];
    console.log(`  ${JSON.stringify(c)} U+${c.codePointAt(0)!.toString(16)} ${font.getName().replace(/^[A-Z]{6}\+/, "")} ${f(size)} o=${f(o[0])},${f(o[1])} box=${f(Math.min(...xs))},${f(Math.min(...ys))},${f(Math.max(...xs))},${f(Math.max(...ys))}`);
  },
});
const dev = new mupdf.Device({
  fillPath(path, _eo, ctm) { const pts: number[] = []; path.walk({ moveTo: (x, y) => pts.push(x, y), lineTo: (x, y) => pts.push(x, y), curveTo: (_a, _b, _c, _d, x, y) => pts.push(x, y) }); const xs = pts.filter((_, i) => i % 2 === 0).map((x, i) => x * ctm[0] + pts[i * 2 + 1]! * ctm[2] + ctm[4]); const ys = pts.filter((_, i) => i % 2 === 1).map((y, i) => pts[i * 2]! * ctm[1] + y * ctm[3] + ctm[5]); const b = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; if (b[3] >= y0 && b[1] <= y1) console.log("FILL", b.map(f).join(",")); },
  strokePath(path, st, ctm) { const pts: number[] = []; path.walk({ moveTo: (x, y) => pts.push(x, y), lineTo: (x, y) => pts.push(x, y) }); const ys = pts.filter((_, i) => i % 2 === 1).map((y, i) => pts[i * 2]! * ctm[1] + y * ctm[3] + ctm[5]); const xs = pts.filter((_, i) => i % 2 === 0).map((x, i) => x * ctm[0] + pts[i * 2 + 1]! * ctm[2] + ctm[4]); if (Math.max(...ys) >= y0 && Math.min(...ys) <= y1) console.log("STROKE", f(Math.min(...xs)), f(Math.min(...ys)), f(Math.max(...xs)), f(Math.max(...ys)), "w", st.getLineWidth()); },
});
page.run(dev, mupdf.Matrix.identity);
