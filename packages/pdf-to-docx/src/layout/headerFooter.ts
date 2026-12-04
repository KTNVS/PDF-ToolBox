import type { Block, Inline } from "../doc.ts";
import type { Rect } from "../model.ts";
import { lineText, type Line } from "./lines.ts";

export interface RepeatedBand {
  /** Lines of this band on each page (empty when the page doesn't have it). */
  perPage: Line[][];
  /** Page whose lines represent the band in the header/footer part. */
  representative: number;
}

const normalize = (s: string) => s.replace(/\d+/g, "#").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Finds text repeated at the same place near the top or bottom of most pages.
 * Lines that only hold a page number count even if their number changes.
 */
export function detectRepeated(pages: { lines: Line[]; height: number; shapes: Rect[] }[], zone: "top" | "bottom"): RepeatedBand | null {
  const n = pages.length;
  if (n < 2) return null;
  // A table's header row repeats on every page too; it sits in a shaded cell or between rules.
  const inTable = (l: Line, shapes: Rect[]) => {
    const s = l.size;
    const boxed = shapes.some((r) => r[3] - r[1] > 2 && r[0] <= l.bbox[0] + 2 && r[2] >= l.bbox[2] - 2 && r[1] <= l.bbox[1] + 2 && r[3] >= l.bbox[3] - 2 && r[3] - r[1] < 4 * s);
    const ruled = (above: boolean) =>
      shapes.some((r) => r[3] - r[1] <= 2 && r[0] <= l.bbox[0] + 2 && r[2] >= l.bbox[2] - 2 && (above ? r[3] <= l.bbox[1] + 1 && r[3] > l.bbox[1] - 1.5 * s : r[1] >= l.bbox[3] - 1 && r[1] < l.bbox[3] + 1.5 * s));
    return boxed || (ruled(true) && ruled(false));
  };
  const inZone = pages.map((p) =>
    p.lines.filter((l) => (zone === "top" ? l.bbox[3] < p.height * 0.12 : l.bbox[1] > p.height * 0.88) && !inTable(l, p.shapes)),
  );
  // Key: normalised text; value: baselines per page.
  const occurrences = new Map<string, { page: number; line: Line }[]>();
  inZone.forEach((lines, page) => {
    for (const line of lines) {
      const key = normalize(lineText(line));
      if (!key) continue;
      let list = occurrences.get(key);
      if (!list) occurrences.set(key, (list = []));
      list.push({ page, line });
    }
  });
  const accepted = new Set<Line>();
  for (const [, occ] of occurrences) {
    const pagesWith = new Set(occ.map((o) => o.page));
    if (pagesWith.size < Math.max(2, Math.ceil(n * 0.5))) continue;
    // Same vertical position (relative to its edge) everywhere.
    const ys = occ.map((o) => (zone === "top" ? o.line.baseline : pages[o.page]!.height - o.line.baseline));
    if (Math.max(...ys) - Math.min(...ys) > 6) continue;
    for (const o of occ) accepted.add(o.line);
  }
  if (accepted.size === 0) return null;
  const perPage = inZone.map((lines) => lines.filter((l) => accepted.has(l)));
  // Prefer a page whose number differs from the page count, so PAGE and NUMPAGES can be told apart.
  let representative = perPage.findIndex((l, i) => l.length > 0 && i + 1 !== n);
  if (representative < 0) representative = perPage.findIndex((l) => l.length > 0);
  return { perPage, representative };
}

/** Replaces the page number (and page count) in header/footer text with fields. */
export function insertPageFields(blocks: Block[], pageNumber: number, pageCount: number): void {
  const visit = (inlines: Inline[]): Inline[] => {
    const out: Inline[] = [];
    for (const i of inlines) {
      if (i.type === "link") {
        out.push({ ...i, children: visit(i.children) });
        continue;
      }
      if (i.type !== "text") {
        out.push(i);
        continue;
      }
      const parts = i.text.split(/(\d+)/);
      for (const part of parts) {
        if (!part) continue;
        if (/^\d+$/.test(part) && Number(part) === pageNumber) {
          out.push({ type: "field", code: "PAGE", placeholder: part, style: { ...i.style, charSpacing: 0 } });
        } else if (/^\d+$/.test(part) && Number(part) === pageCount && pageCount !== pageNumber) {
          out.push({ type: "field", code: "NUMPAGES", placeholder: part, style: { ...i.style, charSpacing: 0 } });
        } else {
          out.push({ type: "text", text: part, style: i.style });
        }
      }
    }
    return out;
  };
  for (const b of blocks) {
    if (b.type === "p") b.inlines = visit(b.inlines);
    else for (const r of b.rows) for (const c of r.cells) insertPageFields(c.blocks, pageNumber, pageCount);
  }
}
