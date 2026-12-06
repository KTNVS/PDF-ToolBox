import type { ListDef, ListLevelDef, Paragraph } from "../doc.ts";
import type { ListMarker, ParagraphMeta } from "./paragraphs.ts";
import { styleOf, SYMBOL_PUA } from "./runs.ts";

type Format = ListLevelDef["format"];

interface ParsedMarker {
  format: Format;
  /** Level text with %1 for the number, e.g. "%1." */
  pattern: string;
  value: number;
}

export function romanValue(s: string): number | null {
  const map: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
  let total = 0;
  const t = s.toLowerCase();
  for (let i = 0; i < t.length; i++) {
    const v = map[t[i]!];
    const next = map[t[i + 1] ?? ""] ?? 0;
    if (!v) return null;
    total += v < next ? -v : v;
  }
  return total > 0 && total < 40 ? total : null;
}

/** Parses an enumerator; `letterContext` prefers letters over roman numerals for i/v/x. */
function parseEnum(text: string, letterContext: boolean): ParsedMarker | null {
  const m = /^(\()?([0-9]{1,3}|[a-zA-Z]{1,6})([.)])?$/.exec(text.replace(/\)$/, (s) => s)) ?? null;
  if (!m) return null;
  const open = m[1] === "(";
  const body = m[2]!;
  const close = m[3] ?? "";
  if (open && close !== ")") return null;
  if (!open && !close) return null;
  const pattern = `${open ? "(" : ""}%1${close}`;
  if (/^\d+$/.test(body)) return { format: "decimal", pattern, value: Number(body) };
  const roman = /^[ivxlcdm]+$/i.test(body) ? romanValue(body) : null;
  if (body.length === 1 && !(roman !== null && !letterContext && /[ivx]/i.test(body))) {
    const lower = body === body.toLowerCase();
    return { format: lower ? "lowerLetter" : "upperLetter", pattern, value: body.toLowerCase().charCodeAt(0) - 96 };
  }
  if (roman !== null) return { format: body === body.toLowerCase() ? "lowerRoman" : "upperRoman", pattern, value: roman };
  return null;
}

/** A compound number such as "1.2.1" or "1.2.1.": the numbers of the levels above, then the item's. */
function parseCompound(text: string): { parts: number[]; trail: string } | null {
  const m = /^(\d{1,3}(?:\.\d{1,3})+)(\.?)$/.exec(text);
  return m ? { parts: m[1]!.split(".").map(Number), trail: m[2]! } : null;
}

/**
 * Level text for a compound number at `level`: an earlier part is live ("%1") when it is the
 * current number of the decimal level it stands for, and literal text otherwise ("2.%1").
 */
function compoundText(c: { parts: number[]; trail: string }, level: number, def: ListDef | null, expected: (number | null)[]): string {
  const n = c.parts.length;
  const parts = c.parts.slice(0, -1).map((v, i) => {
    const k = level - (n - 1) + i;
    const live = k >= 0 && def?.levels[k]?.format === "decimal" && expected[k] === v + 1;
    return live ? `%${k + 1}` : String(v);
  });
  return [...parts, `%${level + 1}`].join(".") + c.trail;
}

const DEFAULT_BULLETS = ["•", "◦", "▪"];

/**
 * Turns runs of consecutive list paragraphs into Word lists. Paragraph indents stay exact
 * (they override the level's), so the look is unchanged while numbering becomes live.
 */
export function assignLists(paragraphs: Paragraph[], meta: Map<Paragraph, ParagraphMeta>, lists: ListDef[], fallbackFont: string): void {
  let i = 0;
  while (i < paragraphs.length) {
    const first = meta.get(paragraphs[i]!);
    if (!first?.list) {
      i++;
      continue;
    }
    // A tagged item's later paragraphs (no marker of their own) don't end the list.
    let j = i;
    while (j < paragraphs.length && (meta.get(paragraphs[j]!)?.list || meta.get(paragraphs[j]!)?.tag?.item != null)) j++;
    convertGroup(paragraphs.slice(i, j).filter((p) => meta.get(p)!.list), meta, lists, fallbackFont);
    i = j;
  }
}

function convertGroup(group: Paragraph[], meta: Map<Paragraph, ParagraphMeta>, lists: ListDef[], fallbackFont: string): void {
  // Levels by marker position, or by text position for right-aligned numbers ("9." and "10.").
  const levels: ListMarker[][] = [];
  for (const p of group) {
    const m = meta.get(p)!.list!;
    const same = levels.find((ms) => ms.some((o) => Math.abs(o.markerX - m.markerX) < 4 || Math.abs(o.textX - m.textX) < 1));
    if (same) same.push(m);
    else levels.push([m]);
  }
  levels.sort((a, b) => Math.min(...a.map((m) => m.markerX)) - Math.min(...b.map((m) => m.markerX)));
  if (levels.length > 9) return;
  const levelOf = (p: Paragraph) => levels.findIndex((ms) => ms.includes(meta.get(p)!.list!));

  // "5.29  24.9" in a table is two numbers, not clause 5.29: a compound number must head words.
  const wordsAfter = (p: Paragraph) => {
    const i = p.inlines[2];
    return i?.type === "text" && /^\s*[\p{L}"“‘(]/u.test(i.text);
  };
  const compounds = group.filter((p) => {
    const m = meta.get(p)!.list!;
    return m.kind !== "bullet" && parseCompound(m.text) && wordsAfter(p);
  }).length;
  let def: ListDef | null = null;
  const expected: (number | null)[] = Array(9).fill(null);
  const formats: (string | null)[] = Array(9).fill(null);

  for (const p of group) {
    const m = meta.get(p)!;
    const marker = m.list!;
    const level = levelOf(p);
    const style = styleOf(marker.char, m.firstLine.baseline, fallbackFont);
    let lvl: ListLevelDef;
    let value = 1;
    // A lone "3.1" is a numbered heading or clause: its number stays text.
    const compound = marker.kind === "bullet" || compounds < 2 || !wordsAfter(p) ? null : parseCompound(marker.text);
    if (marker.kind === "bullet") {
      const text = style.font === "Symbol" && SYMBOL_PUA[marker.text] ? SYMBOL_PUA[marker.text]! : marker.text;
      lvl = { format: "bullet", text, start: 1, indent: 0, hanging: 0, font: style.font, size: style.size, color: style.color, bold: style.bold };
    } else if (compound) {
      value = compound.parts[compound.parts.length - 1]!;
      lvl = { format: "decimal", text: compoundText(compound, level, def, expected), start: value, indent: 0, hanging: 0, font: style.font, size: style.size, color: style.color, bold: style.bold };
    } else {
      // "i" after "h" is a letter; elsewhere i, v and x are roman numerals.
      const asLetter = parseEnum(marker.text, true);
      const letterNext = !!asLetter && formats[level]?.startsWith(`${asLetter.format}|`) && expected[level] === asLetter.value;
      const parsed = letterNext ? asLetter : parseEnum(marker.text, false);
      if (!parsed) continue; // Not a simple enumerator: keep the literal marker.
      value = parsed.value;
      lvl = { format: parsed.format, text: parsed.pattern.replace("%1", `%${level + 1}`), start: value, indent: 0, hanging: 0, font: style.font, size: style.size, color: style.color, bold: style.bold };
    }
    let key = `${lvl.format}|${lvl.text}|${lvl.font}`;
    // Start a new list when this level's kind changes or a number doesn't follow on.
    const continues =
      def !== null &&
      formats[level] === key &&
      (lvl.format === "bullet" || expected[level] === value || (expected[level] === null && def.levels[level]?.start === value));
    const fresh = def !== null && formats[level] === null && !def.levels[level];
    if (!continues && !fresh) {
      def = { numId: lists.length + 1, levels: [] };
      lists.push(def);
      expected.fill(null);
      formats.fill(null);
      // A new list has no items above: a compound number's earlier parts become text.
      if (compound) key = `${lvl.format}|${(lvl.text = compoundText(compound, level, def, expected))}|${lvl.font}`;
    }
    const d = def!;
    if (!d.levels[level]) d.levels[level] = lvl;
    formats[level] = key;
    expected[level] = value + 1;
    // Deeper levels restart under a new parent item (Word restarts them too).
    for (let k = level + 1; k < 9; k++) expected[k] = null;
    p.numbering = { numId: d.numId, level };
    // Drop the literal marker and its tab; Word draws the label.
    if (p.inlines[0]?.type === "text" && p.inlines[1]?.type === "tab") p.inlines.splice(0, 2);
  }
  // Fill missing levels so Word's indent/outdent commands have something to use.
  for (const d of lists) {
    for (let k = 0; k < 9; k++) {
      if (!d.levels[k]) {
        const prev = d.levels.slice(0, k).reverse().find(Boolean);
        d.levels[k] = {
          format: "bullet",
          text: DEFAULT_BULLETS[k % 3]!,
          start: 1,
          indent: 0,
          hanging: 0,
          font: prev?.format === "bullet" ? prev.font : null,
          size: null,
          color: null,
          bold: false,
        };
      }
    }
  }
  // Level indents: from the paragraphs (Word uses them when an item changes level).
  for (const p of group) {
    if (!p.numbering) continue;
    const d = lists[p.numbering.numId - 1]!;
    const lvl = d.levels[p.numbering.level]!;
    if (lvl.indent === 0) {
      lvl.indent = p.indentLeft;
      lvl.hanging = Math.max(0, -p.firstLine);
    }
  }
  for (const d of lists) {
    d.levels.forEach((lvl, k) => {
      if (lvl.indent === 0) {
        const prev = d.levels[k - 1];
        lvl.indent = (prev?.indent ?? 0) + 18;
        lvl.hanging = 18;
      }
    });
  }
}
