import type { Page } from "mupdf";
import type { Fragment, Point, Rect, TagRef } from "../model.ts";

/** Structure roles that hold a block of text (a paragraph's worth), not just containers or inline spans. */
const BLOCKS = new Set(["P", "H", "H1", "H2", "H3", "H4", "H5", "H6", "Title", "Lbl", "LBody", "TD", "TH", "Caption", "BlockQuote", "Note", "Code", "Formula", "TOCI", "BibEntry", "Index"]);

interface JsonBlock {
  type: string;
  std?: string;
  raw?: string;
  contents?: JsonBlock[];
  lines?: { bbox: { x: number; y: number; w: number; h: number } }[];
}

/**
 * Tags each character with its place in the page's logical structure (Tagged PDF). mupdf's
 * structured text nests the page's text in its structure elements; its lines are matched to the
 * extracted characters by position. Text outside any element (artifacts such as running headers)
 * stays untagged.
 */
export function tagFragments(page: Page, [dx, dy]: Point, fragments: Fragment[]): void {
  const stext = page.toStructuredText("structured,preserve-whitespace");
  let json: { blocks?: JsonBlock[] };
  try {
    // Scaled by 100: the JSON rounds coordinates to whole units.
    json = JSON.parse(stext.asJSON(100)) as { blocks?: JsonBlock[] };
  } finally {
    stext.destroy();
  }
  const boxes: { box: Rect; tag: TagRef }[] = [];
  let next = 0;
  const visit = (blocks: JsonBlock[] | undefined, ctx: TagRef | null) => {
    for (const b of blocks ?? []) {
      if (b.type === "structure") {
        // mupdf spells the standard name of NonStruct "NonDtruct".
        const role = (b.std ?? b.raw ?? "").replace("NonDtruct", "NonStruct");
        const id = next++;
        const t: TagRef = ctx ? { ...ctx } : { block: "", id, item: null, listDepth: 0, label: false, table: null, row: null, cell: null, figure: null };
        if (BLOCKS.has(role)) {
          t.block = role;
          t.id = id;
        } else if (!t.block) t.id = id;
        if (role === "L") t.listDepth++;
        else if (role === "LI") t.item = id;
        else if (role === "Lbl") t.label = true;
        else if (role === "Table") t.table = id;
        else if (role === "TR") t.row = id;
        else if (role === "TD" || role === "TH") t.cell = id;
        else if (role === "Figure") t.figure = id;
        visit(b.contents, t);
      } else if (b.type === "text" && ctx) {
        for (const l of b.lines ?? []) {
          const { x, y, w, h } = l.bbox;
          boxes.push({ box: [x / 100 - dx, y / 100 - dy, (x + w) / 100 - dx, (y + h) / 100 - dy], tag: ctx });
        }
      }
    }
  };
  visit(json.blocks, null);
  if (boxes.length === 0) return;
  for (const f of fragments) {
    const near = boxes.filter(({ box }) => box[0] < f.bbox[2] + 1 && box[2] > f.bbox[0] - 1 && box[1] < f.bbox[3] + 1 && box[3] > f.bbox[1] - 1);
    if (near.length === 0) continue;
    for (const s of f.spans) {
      for (const ch of s.chars) {
        const cx = (ch.x0 + ch.x1) / 2;
        const cy = (ch.y0 + ch.y1) / 2;
        const hit = near.find(({ box }) => cx >= box[0] - 0.5 && cx <= box[2] + 0.5 && cy >= box[1] - 0.5 && cy <= box[3] + 0.5);
        if (hit) ch.tag = hit.tag;
      }
    }
  }
}
