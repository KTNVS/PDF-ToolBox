import type { MathNode } from "../doc.ts";
import { esc, fontHalfPt } from "./xml.ts";

/** Office Math (OMML) for an equation. Element order follows ECMA-376 Part 1, §22.1. */

interface MathRunStyle {
  size: number;
  color: string;
  /** Document default colour: no w:color needed. */
  defaultColor: string;
}

function runXml(n: Extract<MathNode, { k: "r" }>, s: MathRunStyle): string {
  let mrpr = "";
  if (n.nor) mrpr = "<m:nor/>";
  else {
    if (n.scr) mrpr += `<m:scr m:val="${n.scr}"/>`;
    if (n.sty) mrpr += `<m:sty m:val="${n.sty}"/>`;
  }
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
  }
}

export function oMathXml(nodes: MathNode[], s: MathRunStyle): string {
  return `<m:oMath>${mathNodesXml(nodes, s)}</m:oMath>`;
}

export function oMathParaXml(nodes: MathNode[], s: MathRunStyle, jc: "left" | "center" | "right"): string {
  return `<m:oMathPara><m:oMathParaPr><m:jc m:val="${jc === "center" ? "centerGroup" : jc}"/></m:oMathParaPr>${oMathXml(nodes, s)}</m:oMathPara>`;
}
