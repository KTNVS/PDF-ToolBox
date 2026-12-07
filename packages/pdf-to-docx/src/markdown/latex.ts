import type { MathNode } from "../doc.ts";

/**
 * Equations (the layout's MathNode trees) as LaTeX, for Markdown renderers with KaTeX or MathJax
 * (GitHub, VS Code, Obsidian). Unicode symbols become their commands, Unicode maths alphabets
 * (𝔸, 𝒜, 𝔄, 𝐀) the matching \mathbb, \mathcal, \mathfrak, \mathbf.
 */

/** Unicode characters → LaTeX maths commands (letters followed by a letter need a space). */
const SYMBOLS: Record<string, string> = {
  // Greek
  α: "\\alpha", β: "\\beta", γ: "\\gamma", δ: "\\delta", ϵ: "\\epsilon", ε: "\\varepsilon", ζ: "\\zeta", η: "\\eta",
  θ: "\\theta", ϑ: "\\vartheta", ι: "\\iota", κ: "\\kappa", λ: "\\lambda", μ: "\\mu", ν: "\\nu", ξ: "\\xi", ο: "o",
  π: "\\pi", ϖ: "\\varpi", ρ: "\\rho", ϱ: "\\varrho", σ: "\\sigma", ς: "\\varsigma", τ: "\\tau", υ: "\\upsilon",
  ϕ: "\\phi", φ: "\\varphi", χ: "\\chi", ψ: "\\psi", ω: "\\omega",
  Γ: "\\Gamma", Δ: "\\Delta", Θ: "\\Theta", Λ: "\\Lambda", Ξ: "\\Xi", Π: "\\Pi", Σ: "\\Sigma", Υ: "\\Upsilon",
  Φ: "\\Phi", Ψ: "\\Psi", Ω: "\\Omega",
  Α: "A", Β: "B", Ε: "E", Ζ: "Z", Η: "H", Ι: "I", Κ: "K", Μ: "M", Ν: "N", Ο: "O", Ρ: "P", Τ: "T", Χ: "X",
  // Binary operators
  "±": "\\pm", "∓": "\\mp", "×": "\\times", "÷": "\\div", "·": "\\cdot", "⋅": "\\cdot", "∗": "\\ast", "⋆": "\\star",
  "∘": "\\circ", "∙": "\\bullet", "⊕": "\\oplus", "⊖": "\\ominus", "⊗": "\\otimes", "⊘": "\\oslash", "⊙": "\\odot",
  "∪": "\\cup", "∩": "\\cap", "⊎": "\\uplus", "∧": "\\wedge", "∨": "\\vee", "⊔": "\\sqcup", "⊓": "\\sqcap",
  "∖": "\\setminus", "≀": "\\wr", "†": "\\dagger", "‡": "\\ddagger", "⨿": "\\amalg", "−": "-", "◯": "\\bigcirc",
  "⋄": "\\diamond", "△": "\\triangle", "▽": "\\triangledown",
  // Relations
  "≤": "\\le", "≥": "\\ge", "≠": "\\neq", "≡": "\\equiv", "≈": "\\approx", "∼": "\\sim", "≃": "\\simeq",
  "≅": "\\cong", "∝": "\\propto", "≪": "\\ll", "≫": "\\gg", "≺": "\\prec", "≻": "\\succ", "⪯": "\\preceq",
  "⪰": "\\succeq", "⊂": "\\subset", "⊃": "\\supset", "⊆": "\\subseteq", "⊇": "\\supseteq", "⊄": "\\not\\subset",
  "⊅": "\\not\\supset", "⊈": "\\nsubseteq", "⊉": "\\nsupseteq", "⊑": "\\sqsubseteq", "⊒": "\\sqsupseteq",
  "∈": "\\in", "∉": "\\notin", "∋": "\\ni", "≍": "\\asymp", "∣": "\\mid", "∥": "\\parallel", "⊥": "\\perp",
  "≐": "\\doteq", "≮": "\\not\\lt", "≯": "\\not\\gt", "≰": "\\not\\le", "≱": "\\not\\ge", "≢": "\\not\\equiv",
  "≁": "\\not\\sim", "≉": "\\not\\approx", "⊨": "\\models", "⋈": "\\bowtie", "⊢": "\\vdash", "⊣": "\\dashv",
  "⊤": "\\top", "<": "\\lt", ">": "\\gt", "≔": "\\coloneqq", "≜": "\\triangleq",
  // Arrows
  "←": "\\leftarrow", "→": "\\to", "↑": "\\uparrow", "↓": "\\downarrow", "↔": "\\leftrightarrow",
  "↕": "\\updownarrow", "⇐": "\\Leftarrow", "⇒": "\\Rightarrow", "⇑": "\\Uparrow", "⇓": "\\Downarrow",
  "⇔": "\\Leftrightarrow", "⇕": "\\Updownarrow", "↦": "\\mapsto", "↪": "\\hookrightarrow", "↩": "\\hookleftarrow",
  "↗": "\\nearrow", "↘": "\\searrow", "↖": "\\nwarrow", "↙": "\\swarrow", "⟶": "\\longrightarrow",
  "⟵": "\\longleftarrow", "⟷": "\\longleftrightarrow", "⟹": "\\Longrightarrow", "⟸": "\\Longleftarrow",
  "⟺": "\\Longleftrightarrow", "⟼": "\\longmapsto", "↼": "\\leftharpoonup", "↽": "\\leftharpoondown",
  "⇀": "\\rightharpoonup", "⇁": "\\rightharpoondown", "⇌": "\\rightleftharpoons",
  // Other symbols
  "∇": "\\nabla", "∂": "\\partial", "∞": "\\infty", "ℵ": "\\aleph", "∅": "\\emptyset", "∀": "\\forall",
  "∃": "\\exists", "∄": "\\nexists", "¬": "\\neg", "ℓ": "\\ell", "ℏ": "\\hbar", "ı": "\\imath", "ȷ": "\\jmath",
  "℘": "\\wp", "ℜ": "\\Re", "ℑ": "\\Im", "′": "'", "″": "''", "‴": "'''", "…": "\\ldots", "⋯": "\\cdots",
  "⋮": "\\vdots", "⋱": "\\ddots", "∠": "\\angle", "♭": "\\flat", "♮": "\\natural", "♯": "\\sharp",
  "⌣": "\\smile", "⌢": "\\frown", "√": "\\surd", "°": "^\\circ", "♣": "\\clubsuit", "♢": "\\diamondsuit",
  "♡": "\\heartsuit", "♠": "\\spadesuit", "§": "\\S", "¶": "\\P", "∫": "\\int", "∑": "\\sum", "∏": "\\prod",
  "∮": "\\oint", "⋃": "\\bigcup", "⋂": "\\bigcap",
  // Delimiters and characters special to LaTeX
  "{": "\\{", "}": "\\}", "⟨": "\\langle", "⟩": "\\rangle", "⌊": "\\lfloor", "⌋": "\\rfloor", "⌈": "\\lceil",
  "⌉": "\\rceil", "‖": "\\|", "\\": "\\backslash", "#": "\\#", $: "\\$", "%": "\\%", "&": "\\&", _: "\\_",
  "^": "\\wedge", "~": "\\sim", " ": "\\,", " ": "\\enspace", " ": "\\quad", " ": "~", "\u2004": "\\;",
};

/** Upright multi-letter names that have their own operator command. */
const FUNCTIONS = new Set([
  "sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "coth",
  "log", "ln", "lg", "exp", "lim", "liminf", "limsup", "max", "min", "sup", "inf", "det", "dim", "ker",
  "deg", "gcd", "hom", "arg", "Pr",
]);

const ACCENTS: Record<string, [string, string]> = {
  "̂": ["\\hat", "\\widehat"], "^": ["\\hat", "\\widehat"], "ˆ": ["\\hat", "\\widehat"],
  "̃": ["\\tilde", "\\widetilde"], "~": ["\\tilde", "\\widetilde"], "˜": ["\\tilde", "\\widetilde"],
  "̄": ["\\bar", "\\overline"], "¯": ["\\bar", "\\overline"], "̅": ["\\bar", "\\overline"],
  "⃗": ["\\vec", "\\overrightarrow"], "→": ["\\vec", "\\overrightarrow"],
  "̇": ["\\dot", "\\dot"], "˙": ["\\dot", "\\dot"], "̈": ["\\ddot", "\\ddot"], "¨": ["\\ddot", "\\ddot"],
  "̌": ["\\check", "\\check"], "ˇ": ["\\check", "\\check"], "̆": ["\\breve", "\\breve"], "˘": ["\\breve", "\\breve"],
  "́": ["\\acute", "\\acute"], "´": ["\\acute", "\\acute"], "̀": ["\\grave", "\\grave"], "`": ["\\grave", "\\grave"],
  "̊": ["\\mathring", "\\mathring"], "˚": ["\\mathring", "\\mathring"],
};

const NARY: Record<string, string> = {
  "∑": "\\sum", "∏": "\\prod", "∐": "\\coprod", "∫": "\\int", "∬": "\\iint", "∭": "\\iiint", "∮": "\\oint",
  "⋃": "\\bigcup", "⋂": "\\bigcap", "⨄": "\\biguplus", "⋁": "\\bigvee", "⋀": "\\bigwedge", "⨁": "\\bigoplus",
  "⨂": "\\bigotimes", "⨀": "\\bigodot", "⊔": "\\bigsqcup", "⊕": "\\bigoplus", "⊗": "\\bigotimes", "⊙": "\\bigodot",
  "∪": "\\bigcup", "∩": "\\bigcap", "∨": "\\bigvee", "∧": "\\bigwedge",
};
/** Operators that take their limits above and below in display maths by default. */
const LIMITS_DEFAULT = new Set(["\\sum", "\\prod", "\\coprod", "\\bigcup", "\\bigcap", "\\biguplus", "\\bigvee", "\\bigwedge", "\\bigoplus", "\\bigotimes", "\\bigodot", "\\bigsqcup"]);

const DELIMS: Record<string, string> = {
  "(": "(", ")": ")", "[": "[", "]": "]", "{": "\\{", "}": "\\}", "⟨": "\\langle", "⟩": "\\rangle", "<": "\\langle",
  ">": "\\rangle", "|": "|", "‖": "\\|", "⌊": "\\lfloor", "⌋": "\\rfloor", "⌈": "\\lceil", "⌉": "\\rceil",
  "/": "/", "\\": "\\backslash", "↑": "\\uparrow", "↓": "\\downarrow",
};

/** Letter-like symbols that sit in the holes of the Unicode maths alphabets. */
const LETTERLIKE: Record<string, [string, string]> = {
  ℂ: ["mathbb", "C"], ℍ: ["mathbb", "H"], ℕ: ["mathbb", "N"], ℙ: ["mathbb", "P"], ℚ: ["mathbb", "Q"], ℝ: ["mathbb", "R"], ℤ: ["mathbb", "Z"],
  ℬ: ["mathcal", "B"], ℰ: ["mathcal", "E"], ℱ: ["mathcal", "F"], ℋ: ["mathcal", "H"], ℐ: ["mathcal", "I"], ℒ: ["mathcal", "L"], ℳ: ["mathcal", "M"], ℛ: ["mathcal", "R"],
  ℭ: ["mathfrak", "C"], ℌ: ["mathfrak", "H"], ℨ: ["mathfrak", "Z"], ℎ: ["", "h"], ℯ: ["mathcal", "e"], ℊ: ["mathcal", "g"], ℴ: ["mathcal", "o"],
};

/** Unicode maths alphanumeric blocks (U+1D400…): [first code point, command]. Each holds A-Z then a-z. */
const ALPHABETS: [number, string][] = [
  [0x1d400, "mathbf"], [0x1d434, ""], [0x1d468, "boldsymbol"], [0x1d49c, "mathcal"], [0x1d4d0, "mathcal"],
  [0x1d504, "mathfrak"], [0x1d538, "mathbb"], [0x1d56c, "mathfrak"], [0x1d5a0, "mathsf"], [0x1d5d4, "mathsf"],
  [0x1d608, "mathsf"], [0x1d63c, "mathsf"], [0x1d670, "mathtt"],
];

/** A maths alphabet letter as [command, ASCII letter], or null. */
function alphabetLetter(ch: string): [string, string] | null {
  const ll = LETTERLIKE[ch];
  if (ll) return ll;
  const cp = ch.codePointAt(0)!;
  if (cp >= 0x1d7ce && cp <= 0x1d7ff) {
    // Bold, double-struck, sans, sans bold and monospace digits.
    const k = Math.floor((cp - 0x1d7ce) / 10);
    return [["mathbf", "mathbb", "mathsf", "mathsf", "mathtt"][k]!, String((cp - 0x1d7ce) % 10)];
  }
  for (const [start, cmd] of ALPHABETS) {
    if (cp >= start && cp < start + 52) {
      const i = cp - start;
      return [cmd, String.fromCharCode(i < 26 ? 65 + i : 97 + i - 26)];
    }
  }
  return null;
}

/** Escapes text for \text{…}. */
function textMode(s: string): string {
  return s.replace(/[\\{}$&#^_%~]/g, (c) => (c === "\\" ? "\\textbackslash{}" : c === "^" ? "\\^{}" : c === "~" ? "\\~{}" : `\\${c}`));
}

/** One character of maths text. */
function mathChar(ch: string): string {
  const sym = SYMBOLS[ch];
  if (sym !== undefined) return sym;
  const letter = alphabetLetter(ch);
  if (letter) return letter[0] ? `\\${letter[0]}{${letter[1]}}` : letter[1];
  if (/^[A-Za-z0-9.,;:!?'()[\]|/*+=@-]$/.test(ch)) return ch;
  if (/^\s$/.test(ch)) return " ";
  // Accented and other letters read as text; anything else is passed through (KaTeX and MathJax know many).
  if (/\p{L}/u.test(ch)) return `\\text{${ch}}`;
  return ch;
}

/** Joins pieces, putting a space where a command name would run into a following letter. */
function join(parts: string[]): string {
  let out = "";
  for (const p of parts) {
    if (!p) continue;
    if (/\\[A-Za-z]+$/.test(out) && /^[A-Za-z]/.test(p)) out += " ";
    out += p;
  }
  return out;
}

function runText(n: Extract<MathNode, { k: "r" }>): string {
  if (n.nor) return n.text.trim() ? `\\text{${textMode(n.text)}}` : "";
  const word = n.text.trim();
  if (n.sty === "p" && FUNCTIONS.has(word)) return `\\${word}`;
  // The run's alphabet or style applies to its letters (and digits for bold); brackets,
  // operators and the like stay plain.
  const cmd = n.scr ? (n.scr === "double-struck" ? "mathbb" : n.scr === "script" ? "mathcal" : "mathfrak") : n.sty === "p" ? "mathrm" : n.sty === "b" ? "mathbf" : n.sty === "bi" ? "boldsymbol" : null;
  const styled = (ch: string) => (cmd === "mathbf" || cmd === "boldsymbol" ? /^[A-Za-z0-9]$/ : /^[A-Za-z]$/).test(ch);
  const chars = [...n.text.normalize("NFC")];
  const pieces: string[] = [];
  let letters = "";
  const flush = () => {
    if (letters) pieces.push(`\\${cmd}{${letters}}`);
    letters = "";
  };
  for (const ch of chars) {
    // A negation slash combines with the character before it.
    if (ch === "̸") {
      flush();
      const prev = pieces.pop() ?? "";
      pieces.push(`\\not${/^[A-Za-z]/.test(prev) ? " " : ""}${prev}`);
      continue;
    }
    // Wide spaces (between the items of a matrix cell) are kept; other spacing is the reader's.
    if (/\s/.test(ch) && ch !== " " && ch !== " ") continue;
    if (cmd && styled(ch)) {
      letters += ch;
      continue;
    }
    flush();
    pieces.push(mathChar(ch));
  }
  flush();
  return join(pieces);
}

function group(s: string): string {
  return `{${s}}`;
}

/** The base of a script: braced unless it's a single symbol or a structure LaTeX treats as one. */
function scriptBase(e: MathNode[]): string {
  const s = nodes(e);
  if (s === "") return "{}";
  const single = e.length === 1 && (e[0]!.k === "f" || e[0]!.k === "rad" || e[0]!.k === "d" || e[0]!.k === "acc" || e[0]!.k === "bar");
  if (single) return s;
  // One character (a prime is itself a script), one command (\alpha, \mathbb{R}) or one braced group.
  if (/^([A-Za-z0-9)\]|!.]|\\[A-Za-z]+(\{[^{}]*\})?|\\[{}|])$/.test(s)) return s;
  return group(s);
}

function delim(c: string, side: "left" | "right"): string {
  if (!c) return `\\${side}.`;
  return `\\${side}${DELIMS[c] ?? c}`;
}

function node(n: MathNode): string {
  switch (n.k) {
    case "r":
      return runText(n);
    case "f":
      return `\\frac{${nodes(n.num)}}{${nodes(n.den)}}`;
    case "rad":
      return n.deg && nodes(n.deg) ? `\\sqrt[${nodes(n.deg)}]{${nodes(n.e)}}` : `\\sqrt{${nodes(n.e)}}`;
    case "sup":
      return `${scriptBase(n.e)}^{${nodes(n.sup)}}`;
    case "sub":
      return `${scriptBase(n.e)}_{${nodes(n.sub)}}`;
    case "subsup":
      return `${scriptBase(n.e)}_{${nodes(n.sub)}}^{${nodes(n.sup)}}`;
    case "acc": {
      const body = nodes(n.e);
      const [narrow, wide] = ACCENTS[n.chr] ?? [null, null];
      const short = [...body.replace(/\\[A-Za-z]+/g, "x")].length <= 1;
      if (narrow && wide) return `${short ? narrow : wide}{${body}}`;
      return `\\overset{${mathChar(n.chr)}}{${body}}`;
    }
    case "nary": {
      const op = NARY[n.chr] ?? mathChar(n.chr);
      let s = op;
      if (n.limits === "undOvr" && !LIMITS_DEFAULT.has(op)) s += "\\limits";
      if (n.limits === "subSup" && LIMITS_DEFAULT.has(op)) s += "\\nolimits";
      if (n.sub && n.sub.length) s += `_{${nodes(n.sub)}}`;
      if (n.sup && n.sup.length) s += `^{${nodes(n.sup)}}`;
      const body = nodes(n.e);
      return body ? `${s} ${body}` : s;
    }
    case "d": {
      // A grid in brackets is a matrix environment; a left brace alone, cases.
      const grid = n.e.length === 1 && n.e[0]!.k === "m" ? n.e[0]! : null;
      const env = grid ? MATRIX_ENVS[n.beg + n.end] : undefined;
      if (grid && env) return gridLatex(grid, env);
      return `${delim(n.beg, "left")}${nodes(n.e)}${delim(n.end, "right")}`;
    }
    case "bar":
      return n.top ? `\\overline{${nodes(n.e)}}` : `\\underline{${nodes(n.e)}}`;
    case "m":
      return gridLatex(n, "matrix");
    case "eqArr":
      return `\\begin{aligned}${n.rows.map((r) => r.map((piece) => nodes(piece)).join(" & ")).join(" \\\\ ")}\\end{aligned}`;
    case "phant":
      return `\\vphantom{${nodes(n.e)}}`;
  }
}

/** Matrix environments by their delimiters (amsmath); a left brace alone is cases. */
const MATRIX_ENVS: Record<string, string> = { "()": "pmatrix", "[]": "bmatrix", "{}": "Bmatrix", "||": "vmatrix", "‖‖": "Vmatrix", "{": "cases" };

function gridLatex(m: Extract<MathNode, { k: "m" }>, env: string): string {
  const rows = m.rows.map((r) => r.map((c) => nodes(c)).join(" & ")).join(" \\\\ ");
  return `\\begin{${env}}${rows}\\end{${env}}`;
}

function nodes(ns: MathNode[]): string {
  return join(ns.map(node)).trim();
}

/** LaTeX for an equation, without the surrounding $ delimiters. */
export function mathToLatex(ns: MathNode[]): string {
  return nodes(ns).replace(/\s{2,}/g, " ").trim();
}
