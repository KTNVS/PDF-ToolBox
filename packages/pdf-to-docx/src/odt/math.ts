import type { MathNode } from "../doc.ts";
import { esc } from "../docx/xml.ts";

/** Presentation MathML for equations, embedded in ODF as formula objects. */

const OPERATOR = /[+\-−*/=<>≤≥≠≈≡∼≃≅∝±∓×÷·∘∙∗⋅,;:!|‖()[\]{}⟨⟩⌊⌋⌈⌉→←↔⇒⇐⇔↦∈∉∋⊂⊃⊆⊇∪∩∖∧∨¬∀∃∄∂∇∑∏∫∮′″…⋯⋮⋱]/u;

const VARIANT: Record<string, string> = {
  "double-struck": "double-struck",
  fraktur: "fraktur",
  script: "script",
};

/*
 * LibreOffice reads the formula as StarMath, where an operator needs its operands and brackets must
 * pair: "x =", "*E" or "(x" alone show a red error mark. Operators without an operand get an empty
 * one, and brackets that don't pair (and "|", which never does) become text. A backslash, StarMath's
 * escape, is set minus.
 */
const BINARY = /[+\-−*/=<>≤≥≠≈≡∼≃≅∝±∓×÷·∘∙∗⋅∈∉∋⊂⊃⊆⊇∪∩∖∧∨→←↔⇒⇐⇔↦]/u;
/** Binary operators that may also stand before their operand. */
const SIGN = /[+\-−±∓]/u;
/** Operators that need an operand after them. */
const PREFIX = /[¬∑∏∫∮]/u;
const OPEN = "([{⟨⌊⌈";
const CLOSE = ")]}⟩⌋⌉";

/** A token of a row: "x" is an operand (or anything that needs none). */
interface Token {
  xml: string;
  kind: "bin" | "sign" | "prefix" | "open" | "close" | "x";
  ch: string;
}

const text = (c: string): Token => ({ xml: `<mtext>${esc(c)}</mtext>`, kind: "x", ch: c });

/** Splits a run's text into MathML tokens: numbers, operators and identifiers. */
function runTokens(n: Extract<MathNode, { k: "r" }>): Token[] {
  if (n.nor) return [text(n.text)];
  let variant = n.scr ? VARIANT[n.scr] ?? "" : "";
  if (!variant) variant = n.sty === "p" ? "normal" : n.sty === "b" ? "bold" : n.sty === "bi" ? "bold-italic" : "";
  const mv = (tag: string) => (variant && !(tag === "mi" && variant === "italic") ? ` mathvariant="${variant}"` : "");
  const out: Token[] = [];
  const chars = [...n.text].map((c) => (c === "\\" ? "∖" : c));
  for (let i = 0; i < chars.length; ) {
    const c = chars[i]!;
    // Wide spaces (between the items of a matrix cell) are kept; other spacing is the reader's.
    if (c === " " || c === " ") {
      out.push({ xml: `<mspace width="${c === " " ? "1em" : "0.33em"}"/>`, kind: "x", ch: "" });
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < chars.length && /[0-9.]/.test(chars[j]!)) j++;
      out.push({ xml: `<mn${mv("mn")}>${esc(chars.slice(i, j).join(""))}</mn>`, kind: "x", ch: "" });
      i = j;
    } else if (OPERATOR.test(c)) {
      const kind = OPEN.includes(c) ? "open" : CLOSE.includes(c) ? "close" : SIGN.test(c) ? "sign" : BINARY.test(c) ? "bin" : PREFIX.test(c) ? "prefix" : "x";
      out.push(c === "|" ? text(c) : { xml: `<mo>${esc(c)}</mo>`, kind, ch: c });
      i++;
    } else if (n.sty === "p" && /\p{L}/u.test(c)) {
      // Upright words (function names) stay one identifier: "sin", "log".
      let j = i;
      while (j < chars.length && /\p{L}/u.test(chars[j]!)) j++;
      out.push({ xml: `<mi${mv("mi")}>${esc(chars.slice(i, j).join(""))}</mi>`, kind: "x", ch: "" });
      i = j;
    } else {
      out.push({ xml: `<mi${mv("mi")}>${esc(c)}</mi>`, kind: "x", ch: "" });
      i++;
    }
  }
  return out;
}

/** Nodes in a row, made valid for StarMath. */
function seq(nodes: MathNode[] | null): string {
  const toks: Token[] = [];
  for (const n of nodes ?? []) {
    if (n.k === "r") toks.push(...runTokens(n));
    else toks.push({ xml: node(n), kind: "x", ch: "" });
  }
  // Pair brackets of the same type; the rest become text.
  const open: number[] = [];
  toks.forEach((t, i) => {
    if (t.kind === "open") open.push(i);
    else if (t.kind === "close") {
      const want = OPEN[CLOSE.indexOf(t.ch)];
      let k = open.length - 1;
      while (k >= 0 && toks[open[k]!]!.ch !== want) k--;
      if (k < 0) toks[i] = text(t.ch);
      else for (const j of open.splice(k).slice(1)) toks[j] = text(toks[j]!.ch);
    }
  });
  for (const j of open) toks[j] = text(toks[j]!.ch);
  const isOp = (t: Token | undefined) => t?.kind === "bin" || t?.kind === "sign" || t?.kind === "prefix";
  // A lone operator (a "*" footnote mark, the base of "≡₇") is a symbol.
  if (toks.length === 1 && isOp(toks[0])) return text(toks[0]!.ch).xml;
  let out = "";
  toks.forEach((t, i) => {
    const prev = toks[i - 1];
    const next = toks[i + 1];
    if (t.kind === "bin" && (!prev || prev.kind === "open" || isOp(prev))) out += "<mrow/>";
    out += t.xml;
    if (isOp(t) && (!next || next.kind === "close" || next.kind === "bin")) out += "<mrow/>";
  });
  return out;
}

/** Several nodes as one MathML argument. */
function row(nodes: MathNode[] | null): string {
  return `<mrow>${seq(nodes)}</mrow>`;
}

/** The base of a script. LibreOffice fails on a script on a lone radical: an empty operand avoids it. */
function base(nodes: MathNode[] | null): string {
  return nodes?.length === 1 && nodes[0]!.k === "rad" ? `<mrow><mrow/>${seq(nodes)}</mrow>` : row(nodes);
}

function node(n: MathNode): string {
  switch (n.k) {
    case "r":
      return seq([n]);
    case "f":
      return `<mfrac>${row(n.num)}${row(n.den)}</mfrac>`;
    case "rad":
      return n.deg && n.deg.length ? `<mroot>${row(n.e)}${row(n.deg)}</mroot>` : `<msqrt>${row(n.e)}</msqrt>`;
    case "sup":
      return `<msup>${base(n.e)}${row(n.sup)}</msup>`;
    case "sub":
      return `<msub>${base(n.e)}${row(n.sub)}</msub>`;
    case "subsup":
      return `<msubsup>${base(n.e)}${row(n.sub)}${row(n.sup)}</msubsup>`;
    case "acc":
      return `<mover accent="true">${row(n.e)}<mo>${esc(n.chr)}</mo></mover>`;
    case "nary": {
      const op = `<mo largeop="true" stretchy="false">${esc(n.chr)}</mo>`;
      let base = op;
      if (n.sub && n.sup) base = n.limits === "undOvr" ? `<munderover>${op}${row(n.sub)}${row(n.sup)}</munderover>` : `<msubsup>${op}${row(n.sub)}${row(n.sup)}</msubsup>`;
      else if (n.sub) base = n.limits === "undOvr" ? `<munder>${op}${row(n.sub)}</munder>` : `<msub>${op}${row(n.sub)}</msub>`;
      else if (n.sup) base = n.limits === "undOvr" ? `<mover>${op}${row(n.sup)}</mover>` : `<msup>${op}${row(n.sup)}</msup>`;
      return `<mrow>${base}${row(n.e)}</mrow>`;
    }
    case "d": {
      // The form is what lets "|" pair; a missing side is an empty fence.
      if (!n.beg && !n.end) return row(n.e);
      const fence = (c: string, form: string) => `<mo form="${form}" fence="true" stretchy="true">${esc(c)}</mo>`;
      return `<mrow>${fence(n.beg, "prefix")}${row(n.e)}${fence(n.end, "postfix")}</mrow>`;
    }
    case "bar":
      return n.top ? `<mover accent="true">${row(n.e)}<mo>¯</mo></mover>` : `<munder accentunder="true">${row(n.e)}<mo>_</mo></munder>`;
    case "m": {
      const cols = Math.max(1, ...n.rows.map((r) => r.length));
      const rows = n.rows.map((r) => `<mtr>${Array.from({ length: cols }, (_, k) => `<mtd>${cellRow(r[k])}</mtd>`).join("")}</mtr>`);
      return `<mtable columnalign="${n.jc}">${rows.join("")}</mtable>`;
    }
    case "eqArr": {
      // LibreOffice centres every column whatever columnalign says, so the sign each row aligns at
      // gets a column of its own: the signs line up, the sides centre beside them.
      const split = n.rows.map((r) => r.flatMap((piece, k) => (k === 0 ? [piece] : signFirst(piece))));
      const cols = Math.max(1, ...split.map((r) => r.length));
      const align = Array.from({ length: cols }, (_, k) => (k === 0 ? "right" : k % 2 === 1 ? "center" : "left")).join(" ");
      const rows = split.map((r) => `<mtr>${Array.from({ length: cols }, (_, k) => `<mtd>${cellRow(r[k])}</mtd>`).join("")}</mtr>`);
      return `<mtable columnalign="${align}">${rows.join("")}</mtable>`;
    }
    case "phant":
      return `<mphantom>${row(n.e)}</mphantom>`;
  }
}

/** A piece of an aligned row split after the sign it starts with (=, ≤...): [sign, the rest]. */
function signFirst(piece: MathNode[]): MathNode[][] {
  const [first, ...rest] = piece;
  if (first?.k !== "r" || !first.text) return [[], piece];
  const [sign, ...more] = [...first.text];
  const after = more.join("");
  return [[{ ...first, text: sign! }], after ? [{ ...first, text: after }, ...rest] : rest];
}

/** A table cell; an empty one holds a space (LibreOffice marks an empty one as an error). */
function cellRow(nodes: MathNode[] | undefined): string {
  return nodes && nodes.length ? row(nodes) : "<mtext> </mtext>";
}

/** A formula object's content.xml. */
export function mathDocument(nodes: MathNode[], display: boolean, colorHex: string | null): string {
  const body = seq(nodes);
  const styled = colorHex ? `<mstyle mathcolor="#${colorHex.toLowerCase()}">${body}</mstyle>` : body;
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<math xmlns="http://www.w3.org/1998/Math/MathML" display="${display ? "block" : "inline"}"><semantics><mrow>${styled}</mrow></semantics></math>`
  );
}

/** A formula object's settings.xml: the base font size, so the equation matches its text. */
export function mathSettings(size: number): string {
  const h = Math.max(4, Math.min(96, Math.round(size)));
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<office:document-settings xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0" office:version="1.3">' +
    '<office:settings><config:config-item-set config:name="ooo:configuration-settings">' +
    `<config:config-item config:name="BaseFontHeight" config:type="short">${h}</config:config-item>` +
    '<config:config-item config:name="IsTextMode" config:type="boolean">false</config:config-item>' +
    "</config:config-item-set></office:settings></office:document-settings>"
  );
}

/**
 * Characters across and levels of fractions down (each about 0.9 em). A grid is as wide as its
 * columns and as tall as its rows; a phantom has no width.
 */
function measure(ns: MathNode[] | null, depth: number): { chars: number; levels: number } {
  let chars = 0;
  let levels = depth;
  for (const n of ns ?? []) {
    if (n.k === "r") chars += [...n.text].length;
    else if (n.k === "f") {
      const num = measure(n.num, depth + 1);
      const den = measure(n.den, depth + 1);
      chars += num.chars + den.chars;
      levels = Math.max(levels, num.levels, den.levels);
    } else if (n.k === "m" || n.k === "eqArr") {
      const rows = n.rows.map((r) => r.map((cell) => measure(cell, 0)));
      const cols = Math.max(1, ...rows.map((r) => r.length));
      const widths = Array.from({ length: cols }, (_, k) => Math.max(0, ...rows.map((r) => r[k]?.chars ?? 0)));
      chars += n.k === "m" ? widths.reduce((a, b) => a + b, 0) + cols : Math.max(...rows.map((r) => r.reduce((a, c) => a + c.chars, 0)));
      // Rows of 1.25 em, each taller by its fractions, 0.25 em apart.
      const height = rows.reduce((h, r) => h + 1.25 + 0.9 * Math.max(0, ...r.map((c) => c.levels)), 0) + 0.25 * (rows.length - 1);
      levels = Math.max(levels, depth + (height - 1.25) / 0.9);
    } else if (n.k === "phant") {
      levels = Math.max(levels, measure(n.e, depth).levels);
    } else {
      chars += 1;
      for (const k of ["e", "sub", "sup", "deg", "num", "den"] as const) {
        const v = (n as Record<string, unknown>)[k];
        if (!Array.isArray(v)) continue;
        const m = measure(v as MathNode[], depth);
        chars += m.chars;
        levels = Math.max(levels, m.levels);
      }
    }
  }
  return { chars, levels };
}

/** Rough size of an equation, for its frame before the reader lays it out (LibreOffice resizes it). */
export function mathExtent(nodes: MathNode[], size: number): { width: number; height: number; depth: number } {
  const { chars, levels } = measure(nodes, 0);
  const height = size * (1.25 + levels * 0.9);
  return { width: Math.max(size * 0.6, chars * size * 0.55), height, depth: size * 0.3 + levels * size * 0.45 };
}
