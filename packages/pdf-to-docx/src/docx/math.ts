import type { MathNode } from "../doc.ts";
import { esc, fontHalfPt } from "./xml.ts";

/** Office Math (OMML) for an equation. Element order follows ECMA-376 Part 1, §22.1. */

interface MathRunStyle {
  size: number;
  color: string;
  /** Document default colour: no w:color needed. */
  defaultColor: string;
}

/** `aln`: the run starts at an alignment point of an equation array (m:aln, after the style in m:rPr). */
function runXml(n: Extract<MathNode, { k: "r" }>, s: MathRunStyle, aln = false): string {
  let mrpr = "";
  if (n.nor) mrpr = "<m:nor/>";
  else {
    if (n.scr) mrpr += `<m:scr m:val="${n.scr}"/>`;
    if (n.sty) mrpr += `<m:sty m:val="${n.sty}"/>`;
  }
  if (aln) mrpr += "<m:aln/>";
  const sz = fontHalfPt(s.size);
  const wrpr =
    '<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/>' +
    (s.color !== s.defaultColor ? `<w:color w:val="${s.color}"/>` : "") +
    `<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr>`;
  return `<m:r>${mrpr ? `<m:rPr>${mrpr}</m:rPr>` : ""}${wrpr}<m:t xml:space="preserve">${esc(n.text)}</m:t></m:r>`;
}

const chr = (tag: string, v: string) => `<m:${tag} m:val="${esc(v)}"/>`;

export function mathNodesXml(nodes: MathNode[], s: MathRunStyle): string {
  return nodes.map((n) => nodeXml(n, s)).join("");
}

function arg(tag: string, nodes: MathNode[] | null, s: MathRunStyle): string {
  return `<m:${tag}>${nodes ? mathNodesXml(nodes, s) : ""}</m:${tag}>`;
}

function nodeXml(n: MathNode, s: MathRunStyle): string {
  switch (n.k) {
    case "r":
      return runXml(n, s);
    case "f":
      return `<m:f>${arg("num", n.num, s)}${arg("den", n.den, s)}</m:f>`;
    case "rad":
      return n.deg && n.deg.length
        ? `<m:rad>${arg("deg", n.deg, s)}${arg("e", n.e, s)}</m:rad>`
        : `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>${arg("e", n.e, s)}</m:rad>`;
    case "sup":
      return `<m:sSup>${arg("e", n.e, s)}${arg("sup", n.sup, s)}</m:sSup>`;
    case "sub":
      return `<m:sSub>${arg("e", n.e, s)}${arg("sub", n.sub, s)}</m:sSub>`;
    case "subsup":
      return `<m:sSubSup>${arg("e", n.e, s)}${arg("sub", n.sub, s)}${arg("sup", n.sup, s)}</m:sSubSup>`;
    case "acc":
      return `<m:acc><m:accPr>${chr("chr", n.chr)}</m:accPr>${arg("e", n.e, s)}</m:acc>`;
    case "nary": {
      const pr =
        chr("chr", n.chr) +
        chr("limLoc", n.limits) +
        (n.sub ? "" : '<m:subHide m:val="1"/>') +
        (n.sup ? "" : '<m:supHide m:val="1"/>');
      return `<m:nary><m:naryPr>${pr}</m:naryPr>${arg("sub", n.sub, s)}${arg("sup", n.sup, s)}${arg("e", n.e, s)}</m:nary>`;
    }
    case "d":
      return `<m:d><m:dPr>${chr("begChr", n.beg)}${chr("endChr", n.end)}</m:dPr>${arg("e", n.e, s)}</m:d>`;
    case "bar":
      return `<m:bar><m:barPr>${chr("pos", n.top ? "top" : "bot")}</m:barPr>${arg("e", n.e, s)}</m:bar>`;
    case "m": {
      const cols = Math.max(1, ...n.rows.map((r) => r.length));
      const mcs = `<m:mcs><m:mc><m:mcPr><m:count m:val="${cols}"/><m:mcJc m:val="${n.jc}"/></m:mcPr></m:mc></m:mcs>`;
      const rows = n.rows.map((r) => `<m:mr>${Array.from({ length: cols }, (_, k) => arg("e", cell(r[k]), s)).join("")}</m:mr>`);
      return `<m:m><m:mPr>${mcs}</m:mPr>${rows.join("")}</m:m>`;
    }
    case "eqArr":
      return `<m:eqArr>${n.rows.map((r) => `<m:e>${r.map((piece, k) => alignedXml(piece, s, k > 0)).join("")}</m:e>`).join("")}</m:eqArr>`;
    case "phant":
      return `<m:phant><m:phantPr><m:show m:val="0"/><m:zeroWid m:val="1"/></m:phantPr>${arg("e", n.e, s)}</m:phant>`;
  }
}

/** An empty matrix cell holds a space: LibreOffice marks an empty one as an error. */
function cell(nodes: MathNode[] | undefined): MathNode[] {
  return nodes && nodes.length ? nodes : [{ k: "r", text: " ", sty: null, scr: null, nor: false }];
}

/** A piece of an equation array's row; after the first, it starts at an alignment point (a run marked m:aln). */
function alignedXml(nodes: MathNode[], s: MathRunStyle, aln: boolean): string {
  if (!aln) return mathNodesXml(nodes, s);
  const [first, ...rest] = nodes;
  if (first?.k === "r") return runXml(first, s, true) + mathNodesXml(rest, s);
  return runXml({ k: "r", text: "", sty: null, scr: null, nor: false }, s, true) + mathNodesXml(nodes, s);
}

export function oMathXml(nodes: MathNode[], s: MathRunStyle): string {
  return `<m:oMath>${mathNodesXml(nodes, s)}</m:oMath>`;
}

export function oMathParaXml(nodes: MathNode[], s: MathRunStyle, jc: "left" | "center" | "right"): string {
  return `<m:oMathPara><m:oMathParaPr><m:jc m:val="${jc === "center" ? "centerGroup" : jc}"/></m:oMathParaPr>${oMathXml(nodes, s)}</m:oMathPara>`;
}
