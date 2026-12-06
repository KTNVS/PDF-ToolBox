import type { Block, Cell, Drawing, ImageAsset, Inline, ListDef, Paragraph, RunStyle, Table, WordDocument } from "../doc.ts";
import { proseColumns } from "../text/writer.ts";
import { mathToLatex } from "./latex.ts";
import { compound, listLabel } from "../slides/common.ts";

export interface MarkdownOutput {
  /** The Markdown text. Images are referenced by relative paths that are keys of `files`. */
  markdown: string;
  /** Extra files (images), keyed by relative path such as "images/image1.png". */
  files: Map<string, Uint8Array>;
}

/** A piece of output: list items are joined by one newline, everything else by a blank line. */
interface Chunk {
  text: string;
  list: boolean;
  /** List that the item belongs to (a different list right after needs a separator). */
  listKey?: string;
}

/** Text with one set of emphasis, or ready-made Markdown (links, maths, references). */
type Piece = { kind: "text"; text: string; b: boolean; i: boolean; s: boolean; script: "sup" | "sub" | null } | { kind: "raw"; md: string };

const isAlnum = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
const isPunct = (c: string | undefined) => !!c && /[\p{P}\p{S}]/u.test(c);

/** Escapes text so Markdown shows it as written. */
function escapeText(s: string, table: boolean): string {
  let out = "";
  const chars = [...s];
  chars.forEach((c, k) => {
    if ("\\`*<~$".includes(c)) out += `\\${c}`;
    // Brackets only matter where they could make a link, image or footnote reference.
    else if (c === "[") out += chars[k + 1] === "^" ? "\\[" : "[";
    else if (c === "]") out += "([:".includes(chars[k + 1] ?? " ") ? "\\]" : "]";
    // An underscore inside a word never starts emphasis in GFM.
    else if (c === "_") out += isAlnum(chars[k - 1]) && isAlnum(chars[k + 1]) ? "_" : "\\_";
    else if (c === "&" && /^&#?\w+;/.test(chars.slice(k, k + 12).join(""))) out += "\\&";
    else if (c === "|" && table) out += "\\|";
    else out += c;
  });
  return out;
}

/** Escapes what would start a block at the beginning of a line (headings, lists, quotes, rules). */
function escapeLineStart(line: string): string {
  if (/^\s*([-=_])(\s*\1){2,}\s*$/.test(line)) return line.replace(/^(\s*)(.)/, "$1\\$2");
  return line
    .replace(/^(\s*)(#{1,6})(?=\s|$)/, "$1\\$2")
    .replace(/^(\s*)([>+-])(?=\s|$)/, "$1\\$2")
    .replace(/^(\s*)(\d{1,9})([.)])(?=\s|$)/, "$1$2\\$3");
}

function linkTarget(uri: string): string {
  return /[\s()<>]/.test(uri) ? `<${uri.replace(/[<>]/g, (c) => encodeURIComponent(c))}>` : uri;
}

const ROMAN: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
function roman(n: number): string {
  let out = "";
  for (const [v, s] of ROMAN) while (n >= v) [out, n] = [out + s, n - v];
  return out;
}
function letters(n: number): string {
  let out = "";
  for (let k = Math.max(1, n); k > 0; k = Math.floor((k - 1) / 26)) out = String.fromCharCode(97 + ((k - 1) % 26)) + out;
  return out;
}

class MarkdownWriter {
  readonly files = new Map<string, Uint8Array>();
  private readonly imagePaths = new Map<string, string>();
  private readonly labels = new Map<number, string>();
  private readonly usedLabels = new Set<string>();
  private readonly anchors = new Set<string>();
  private readonly counters = new Map<number, (number | null)[]>();
  /** Open list items, innermost last: their Word level, indent and marker width. */
  private stack: { level: number; indent: number; width: number }[] = [];
  private lastList: string | null = null;
  readonly chunks: Chunk[] = [];
  private readonly doc: WordDocument;

  constructor(doc: WordDocument) {
    this.doc = doc;
    const visit = (inlines: Inline[]) => {
      for (const i of inlines) {
        if (i.type === "link") {
          if (!i.uri && i.anchor) this.anchors.add(i.anchor);
          visit(i.children);
        } else if (i.type === "drawing") this.drawingBlocks(i.drawing).forEach((b) => visitBlocks([b]));
      }
    };
    const visitBlocks = (blocks: Block[]) => {
      for (const b of blocks) {
        if (b.type === "p") visit(b.inlines);
        else for (const r of b.rows) for (const c of r.cells) visitBlocks(c.blocks);
      }
    };
    visitBlocks(doc.body);
    for (const n of doc.footnotes) visitBlocks(n.blocks);
  }

  // ---- Images and drawings

  private image(asset: ImageAsset, description: string): string {
    let path = this.imagePaths.get(asset.key);
    if (!path) {
      path = `images/image${this.imagePaths.size + 1}.${asset.mime === "image/jpeg" ? "jpg" : "png"}`;
      this.imagePaths.set(asset.key, path);
      this.files.set(path, asset.data);
    }
    const alt = (description || "image").replace(/\s+/g, " ").replace(/[[\]\\]/g, "\\$&");
    return `![${alt}](${path})`;
  }

  /** Paragraphs held by a drawing: text boxes' own, and those of the text boxes in a group. */
  private drawingBlocks(d: Drawing): Paragraph[] {
    if (d.kind === "textbox") return d.blocks;
    if (d.kind === "group") return d.children.flatMap((c) => (c.kind === "textbox" ? c.blocks : []));
    return [];
  }

  /** Markdown for the pictures in a drawing (shapes have no Markdown form). */
  private drawingImages(d: Drawing): string[] {
    if (d.kind === "picture") return [this.image(d.image, d.description)];
    if (d.kind === "group") return d.children.flatMap((c) => (c.kind === "picture" ? [this.image(c.image, c.description)] : []));
    return [];
  }

  // ---- Inline content

  private footnoteLabel(id: number, mark: string | null): string {
    let label = this.labels.get(id);
    if (label) return label;
    const base = mark && /^[\p{L}\p{N}†‡§¶∗⋆]+$/u.test(mark) ? mark : String(id);
    label = this.usedLabels.has(base) ? `${base}-${id}` : base;
    this.labels.set(id, label);
    this.usedLabels.add(label);
    return label;
  }

  private pieces(inlines: Inline[], base: number, table: boolean, out: Piece[] = []): Piece[] {
    const text = (t: string, s: RunStyle) => {
      let script: "sup" | "sub" | null = null;
      if (s.vertAlign === "superscript") script = "sup";
      else if (s.vertAlign === "subscript") script = "sub";
      else if (s.position > 0 && s.size <= base * 0.85) script = "sup";
      else if (s.position < 0 && s.size <= base * 0.85) script = "sub";
      out.push({ kind: "text", text: t, b: s.bold, i: s.italic, s: s.strike, script });
    };
    for (const i of inlines) {
      switch (i.type) {
        case "text":
          text(i.text.replace(/­/g, "").replace(/\t/g, " "), i.style);
          break;
        case "tab":
          out.push({ kind: "text", text: " ", b: false, i: false, s: false, script: null });
          break;
        case "break":
          out.push(i.kind === "line" ? { kind: "raw", md: table ? "<br>" : "\\\n" } : { kind: "text", text: " ", b: false, i: false, s: false, script: null });
          break;
        case "field":
          text(i.placeholder, i.style);
          break;
        case "link": {
          const inner = this.render(this.pieces(i.children, base, table), false).trim();
          if (i.uri) {
            const plain = i.children.map((c) => (c.type === "text" ? c.text : "")).join("").trim();
            out.push({ kind: "raw", md: plain === i.uri && /^(https?:|mailto:)/i.test(i.uri) && !/[\s<>]/.test(i.uri) ? `<${i.uri}>` : `[${inner || escapeText(i.uri, table)}](${linkTarget(i.uri)})` });
          } else if (i.anchor && inner) out.push({ kind: "raw", md: `[${inner}](#${i.anchor})` });
          else if (inner) out.push({ kind: "raw", md: inner });
          break;
        }
        case "bookmark":
          if (this.anchors.has(i.name)) out.push({ kind: "raw", md: `<a id="${i.name}"></a>` });
          break;
        case "footnoteRef":
          out.push({ kind: "raw", md: `[^${this.footnoteLabel(i.id, i.mark)}]` });
          break;
        case "math": {
          const tex = mathToLatex(i.nodes);
          // In a table a bar would end the cell; the table parser turns \| back into |.
          const t = table ? tex.replace(/\|/g, "\\|") : tex;
          if (t) out.push({ kind: "raw", md: i.display ? `$$${t}$$` : `$${t}$` });
          break;
        }
        case "drawing":
          if (table) for (const md of this.drawingImages(i.drawing)) out.push({ kind: "raw", md });
          break;
        case "softHyphen":
        case "footnoteMark":
          break;
      }
    }
    return out;
  }

  /** Joins pieces, merging runs of the same emphasis and keeping the delimiters valid. */
  private render(pieces: Piece[], table: boolean, noBold = false): string {
    // Merge neighbours with the same emphasis.
    const merged: Piece[] = [];
    for (const p of pieces) {
      const prev = merged[merged.length - 1];
      if (p.kind === "text" && noBold) p.b = false;
      if (p.kind === "text" && prev?.kind === "text" && prev.b === p.b && prev.i === p.i && prev.s === p.s && prev.script === p.script) prev.text += p.text;
      else merged.push(p.kind === "text" ? { ...p } : p);
    }
    const firstChar = (k: number): string | undefined => {
      const p = merged[k];
      if (!p) return undefined;
      return p.kind === "text" ? p.text[0] : p.md[0];
    };
    let out = "";
    merged.forEach((p, k) => {
      if (p.kind === "raw") {
        // Maths set apart from the words around it (PDF text often has no space there).
        const math = p.md.startsWith("$");
        if (math && isAlnum(out.replace(/[*~]+$/, "").slice(-1))) out += " ";
        out += p.md;
        if (math && isAlnum(firstChar(k + 1))) out += " ";
        return;
      }
      const emph = p.b || p.i || p.s;
      if (!emph && !p.script) {
        out += escapeText(p.text, table);
        return;
      }
      let lead = /^\s*/.exec(p.text)![0];
      let trail = /\s*$/.exec(p.text)![0];
      let core = p.text.slice(lead.length, p.text.length - trail.length);
      if (emph) {
        // A delimiter can't touch a space on its inner side, and one next to punctuation only
        // works when its outer side is a space or punctuation too: move such characters out.
        for (let changed = true; changed && core; ) {
          changed = false;
          const ws0 = /^\s+/.exec(core)?.[0];
          if (ws0) [lead, core, changed] = [lead + ws0, core.slice(ws0.length), true];
          const ws1 = /\s+$/.exec(core)?.[0];
          if (ws1) [trail, core, changed] = [ws1 + trail, core.slice(0, core.length - ws1.length), true];
          if (core && isPunct(core[0]) && isAlnum(lead ? lead.slice(-1) : out.slice(-1))) [lead, core, changed] = [lead + core[0], core.slice(1), true];
          const last = core[core.length - 1];
          if (core && isPunct(last) && isAlnum(trail ? trail[0] : firstChar(k + 1))) [trail, core, changed] = [last + trail, core.slice(0, -1), true];
        }
      }
      // Emphasis on punctuation and symbols alone is invisible noise ("*{*", "*↔*").
      if (!core || (!p.script && !/[\p{L}\p{N}]/u.test(core))) {
        out += escapeText(p.text, table);
        return;
      }
      let inner = escapeText(core, table);
      if (p.s) inner = `~~${inner}~~`;
      if (p.b && p.i) inner = `***${inner}***`;
      else if (p.b) inner = `**${inner}**`;
      else if (p.i) inner = `*${inner}*`;
      if (p.script) inner = `<${p.script}>${inner}</${p.script}>`;
      out += escapeText(lead, table) + inner + escapeText(trail, table);
    });
    return out;
  }

  /** The most common run size in a paragraph, by characters. */
  private baseSize(p: Paragraph): number {
    const sizes = new Map<number, number>();
    const visit = (inlines: Inline[]) => {
      for (const i of inlines) {
        if (i.type === "text") sizes.set(i.style.size, (sizes.get(i.style.size) ?? 0) + i.text.length);
        else if (i.type === "link") visit(i.children);
      }
    };
    visit(p.inlines);
    let best = this.doc.defaults.size;
    let n = -1;
    for (const [s, c] of sizes) if (c > n) [best, n] = [s, c];
    return best;
  }

  private inlineText(p: Paragraph, table: boolean, heading = false): string {
    const text = this.render(this.pieces(p.inlines, this.baseSize(p), table), table, heading);
    return text.replace(/[  ]{2,}/g, " ").trim();
  }

  // ---- Blocks

  private push(text: string, list = false, listKey?: string): void {
    if (!list) {
      this.stack = [];
      this.lastList = null;
    }
    this.chunks.push({ text, list, listKey });
  }

  private listItem(p: Paragraph, text: string): void {
    const { numId, level } = p.numbering!;
    const def: ListDef | undefined = this.doc.lists[numId - 1];
    const lvl = def?.levels[level];
    // Number this item: Word numbering continues for the same list, deeper levels restart.
    let counts = this.counters.get(numId);
    if (!counts) this.counters.set(numId, (counts = []));
    const value = (counts[level] ?? (lvl?.start ?? 1) - 1) + 1;
    counts[level] = value;
    for (let k = level + 1; k < counts.length; k++) counts[k] = null;
    let marker = "-";
    let label = "";
    if (lvl && compound(lvl)) {
      // Markdown numbers one level at a time: "1.2.1" stays as text after a bullet.
      const at = (j: number) => (j === level ? value : (counts![j] ?? def!.levels[j]?.start ?? 1));
      label = `${escapeText(lvl.text.replace(/%(\d)/g, (_, d: string) => listLabel({ ...(def!.levels[Number(d) - 1] ?? lvl), text: "%1" }, at(Number(d) - 1))), false)} `;
    } else if (lvl && lvl.format === "decimal") marker = `${value}${/\)\s*$/.test(lvl.text) && !/^\(/.test(lvl.text) ? ")" : "."}`;
    else if (lvl && lvl.format !== "bullet") {
      const v = lvl.format === "lowerLetter" ? letters(value) : lvl.format === "upperLetter" ? letters(value).toUpperCase() : lvl.format === "lowerRoman" ? roman(value) : roman(value).toUpperCase();
      label = `${escapeText(lvl.text.replace(/%\d/, v), false)} `;
    }
    // Nesting: a deeper Word level nests under the item above it.
    const key = `${numId}`;
    if (this.lastList !== null && this.lastList !== key && this.stack.length > 0 && this.stack[0]!.level >= level) this.stack = [];
    while (this.stack.length && this.stack[this.stack.length - 1]!.level > level) this.stack.pop();
    let indent = 0;
    const top = this.stack[this.stack.length - 1];
    if (top && top.level === level) {
      indent = top.indent;
      this.stack.pop();
    } else if (top) indent = top.indent + top.width;
    this.stack.push({ level, indent, width: marker.length + 1 });
    const pad = " ".repeat(indent);
    const cont = " ".repeat(indent + marker.length + 1);
    const body = (label + text).split("\n").map((l, k) => (k === 0 ? escapeLineStart(l) : cont + escapeLineStart(l))).join("\n");
    // Two lists in a row would merge (and renumber): an HTML comment keeps them apart.
    if (this.lastList !== null && this.lastList !== key && indent === 0) this.chunks.push({ text: "<!-- -->", list: false });
    this.lastList = key;
    this.chunks.push({ text: `${pad}${marker} ${body}`, list: true, listKey: key });
  }

  paragraph(p: Paragraph): void {
    // Pictures first, then text boxes' paragraphs, then the paragraph's own text.
    for (const i of p.inlines) {
      if (i.type !== "drawing") continue;
      for (const md of this.drawingImages(i.drawing)) this.push(md);
      for (const b of this.drawingBlocks(i.drawing)) this.paragraph(b);
    }
    const content = p.inlines.filter((i) => i.type !== "drawing" && i.type !== "bookmark" && !(i.type === "text" && !i.text.trim()));
    const only = content[0];
    if (content.length === 1 && only?.type === "math" && only.display) {
      const tex = mathToLatex(only.nodes);
      if (tex) this.push(`$$\n${tex}\n$$`);
      return;
    }
    const heading = p.styleId && /^Heading(\d)$/.exec(p.styleId) ? Number(/^Heading(\d)$/.exec(p.styleId)![1]) : p.outlineLevel !== null ? p.outlineLevel + 1 : 0;
    const text = this.inlineText(p, false, heading > 0);
    if (!text) return;
    if (heading > 0) this.push(`${"#".repeat(Math.min(6, heading))} ${text.replace(/\\\n/g, " ")}`);
    else if (p.numbering) this.listItem(p, text);
    else this.push(text.split("\n").map(escapeLineStart).join("\n"));
  }

  /** A table cell as one line of Markdown (paragraphs joined with <br>). */
  private cellText(cell: Cell): string {
    const parts: string[] = [];
    const visit = (blocks: Block[]) => {
      for (const b of blocks) {
        if (b.type === "table") {
          for (const r of b.rows) for (const c of r.cells) visit(c.blocks);
          continue;
        }
        let t = this.inlineText(b, true);
        for (const d of b.inlines) if (d.type === "drawing") for (const tb of this.drawingBlocks(d.drawing)) visit([tb]);
        if (b.numbering && t) t = `• ${t}`;
        if (t) parts.push(t.replace(/\n/g, " "));
      }
    };
    visit(cell.blocks);
    return parts.join("<br>");
  }

  private blocksOf(cells: Cell[]): void {
    for (const c of cells) this.blocks(c.blocks);
  }

  table(t: Table): void {
    if (t.asColumns) return this.blocksOf(t.rows[0]?.cells ?? []);
    const prose = proseColumns(t);
    if (prose) return this.blocks(prose);
    const row0 = t.rows[0];
    // A numbered display equation: spacer | equation | (n).
    if (t.rows.length === 1 && row0 && row0.cells.length === 3) {
      const eq = row0.cells[1]!.blocks.filter((b): b is Paragraph => b.type === "p");
      const math = eq.length === 1 ? eq[0]!.inlines.find((i) => i.type === "math" && i.display) : undefined;
      const num = this.cellText(row0.cells[2]!).replace(/\\/g, "").trim();
      if (math && math.type === "math" && /^\(.{1,12}\)$/.test(num)) {
        this.push(`$$\n${mathToLatex(math.nodes)} \\tag{${num.slice(1, -1)}}\n$$`);
        return;
      }
    }
    // Layout tables of one row or one column just hold blocks side by side or stacked.
    if (t.rows.length === 1 || t.rows.every((r) => r.cells.length <= 1)) return this.blocksOf(t.rows.flatMap((r) => r.cells));
    const n = Math.max(t.columns.length, ...t.rows.map((r) => r.cells.reduce((s, c) => s + c.gridSpan, 0)));
    const lines: string[] = [];
    let any = false;
    t.rows.forEach((r, ri) => {
      const cells: string[] = [];
      for (const c of r.cells) {
        const text = c.vMerge === "continue" ? "" : this.cellText(c);
        if (text) any = true;
        cells.push(text);
        for (let k = 1; k < c.gridSpan; k++) cells.push("");
      }
      while (cells.length < n) cells.push("");
      lines.push(`| ${cells.map((c) => c || " ").join(" | ")} |`);
      if (ri === 0) lines.push(`|${" --- |".repeat(n)}`);
    });
    if (any) this.push(lines.join("\n"));
  }

  blocks(blocks: Block[]): void {
    for (const b of blocks) {
      if (b.type === "p") this.paragraph(b);
      else this.table(b);
    }
  }

  footnotes(): void {
    const notes = [...this.doc.footnotes].sort((a, b) => {
      const ia = [...this.labels.keys()].indexOf(a.id);
      const ib = [...this.labels.keys()].indexOf(b.id);
      return (ia < 0 ? Infinity : ia) - (ib < 0 ? Infinity : ib);
    });
    for (const n of notes) {
      const label = this.footnoteLabel(n.id, null);
      const paras = n.blocks.map((p) => this.inlineText(p, false)).filter(Boolean);
      if (paras.length === 0) continue;
      const body = paras.map((t, k) => (k === 0 ? t : `    ${t}`).replace(/\n/g, "\n    ")).join("\n\n");
      this.push(`[^${label}]: ${body}`);
    }
  }
}

/** Writes Markdown (GitHub flavour) from the Word document model. */
export function writeMarkdown(doc: WordDocument): MarkdownOutput {
  const w = new MarkdownWriter(doc);
  w.blocks(doc.body);
  w.footnotes();
  let md = "";
  w.chunks.forEach((c, k) => {
    const prev = w.chunks[k - 1];
    if (k > 0) md += prev?.list && c.list ? "\n" : "\n\n";
    md += c.text;
  });
  md = md.replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
  return { markdown: md ? `${md}\n` : "", files: w.files };
}
