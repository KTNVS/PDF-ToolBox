import type { MathNode } from "../doc.ts";
import { esc } from "../docx/xml.ts";

/** Presentation MathML for equations, embedded in ODF as formula objects. */

const OPERATOR = /[+\-−*/=<>≤≥≠≈≡∼≃≅∝±∓×÷·∘∙∗⋅,;:!|‖()[\]{}⟨⟩⌊⌋⌈⌉→←↔⇒⇐⇔↦∈∉∋⊂⊃⊆⊇∪∩∧∨¬∀∃∄∂∇∑∏∫∮′″…⋯⋮⋱]/u;

const VARIANT: Record<string, string> = {
  "double-struck": "double-struck",
  fraktur: "fraktur",
  script: "script",
};

/** Splits a run's text into MathML tokens: numbers, operators and identifiers. */
function runTokens(n: Extract<MathNode, { k: "r" }>): string {
  if (n.nor) return `<mtext>${esc(n.text)}</mtext>`;
  let variant = n.scr ? VARIANT[n.scr] ?? "" : "";
  if (!variant) variant = n.sty === "p" ? "normal" : n.sty === "b" ? "bold" : n.sty === "bi" ? "bold-italic" : "";
  const mv = (tag: string) => (variant && !(tag === "mi" && variant === "italic") ? ` mathvariant="${variant}"` : "");
  let out = "";
  const chars = [...n.text];
  for (let i = 0; i < chars.length; ) {
    const c = chars[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < chars.length && /[0-9.]/.test(chars[j]!)) j++;
      out += `<mn${mv("mn")}>${esc(chars.slice(i, j).join(""))}</mn>`;
      i = j;
    } else if (OPERATOR.test(c)) {
      out += `<mo>${esc(c)}</mo>`;
      i++;
    } else if (n.sty === "p" && /\p{L}/u.test(c)) {
      // Upright words (function names) stay one identifier: "sin", "log".
      let j = i;
      while (j < chars.length && /\p{L}/u.test(chars[j]!)) j++;
      out += `<mi${mv("mi")}>${esc(chars.slice(i, j).join(""))}</mi>`;
      i = j;
    } else {
      out += `<mi${mv("mi")}>${esc(c)}</mi>`;
      i++;
    }
  }
  return out;
}

/** Several nodes as one MathML argument. */
function row(nodes: MathNode[] | null): string {
  const inner = (nodes ?? []).map(node).join("");
  return `<mrow>${inner}</mrow>`;
}

function node(n: MathNode): string {
  switch (n.k) {
    case "r":
      return runTokens(n);
    case "f":
      return `<mfrac>${row(n.num)}${row(n.den)}</mfrac>`;
    case "rad":
      return n.deg && n.deg.length ? `<mroot>${row(n.e)}${row(n.deg)}</mroot>` : `<msqrt>${row(n.e)}</msqrt>`;
    case "sup":
      return `<msup>${row(n.e)}${row(n.sup)}</msup>`;
    case "sub":
      return `<msub>${row(n.e)}${row(n.sub)}</msub>`;
    case "subsup":
      return `<msubsup>${row(n.e)}${row(n.sub)}${row(n.sup)}</msubsup>`;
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
      const fence = (c: string) => (c ? `<mo fence="true" stretchy="true">${esc(c)}</mo>` : "");
      return `<mrow>${fence(n.beg)}${row(n.e)}${fence(n.end)}</mrow>`;
    }
    case "bar":
      return n.top ? `<mover accent="true">${row(n.e)}<mo>¯</mo></mover>` : `<munder accentunder="true">${row(n.e)}<mo>_</mo></munder>`;
  }
}

/** A formula object's content.xml. */
export function mathDocument(nodes: MathNode[], display: boolean, colorHex: string | null): string {
  const body = nodes.map(node).join("");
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

/** Rough size of an equation, for its frame before the reader lays it out (LibreOffice resizes it). */
export function mathExtent(nodes: MathNode[], size: number): { width: number; height: number; depth: number } {
  let chars = 0;
  let levels = 0;
  const walk = (ns: MathNode[] | null, depth: number) => {
    for (const n of ns ?? []) {
      if (n.k === "r") chars += [...n.text].length;
      else if (n.k === "f") {
        levels = Math.max(levels, depth + 1);
        walk(n.num, depth + 1);
        walk(n.den, depth + 1);
      } else {
        chars += 1;
        for (const k of ["e", "sub", "sup", "deg", "num", "den"] as const) {
          const v = (n as Record<string, unknown>)[k];
          if (Array.isArray(v)) walk(v as MathNode[], depth);
        }
      }
    }
  };
  walk(nodes, 0);
  const height = size * (1.25 + levels * 0.9);
  return { width: Math.max(size * 0.6, chars * size * 0.55), height, depth: size * 0.3 + levels * size * 0.45 };
}
