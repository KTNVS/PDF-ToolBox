import type { WordDocument } from "../doc.ts";
import { esc, NS, XML_HEADER } from "./xml.ts";

export const FONT_TABLE_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml";
export const OBFUSCATED_FONT_TYPE = "application/vnd.openxmlformats-officedocument.obfuscatedFont";
const FONT_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/font";

/** A deterministic GUID from the font bytes (FNV-1a over four lanes). */
function fontKey(data: Uint8Array, salt: number): string {
  const lanes = [0x811c9dc5 ^ salt, 0x01000193 ^ salt, 0x9e3779b9 ^ salt, 0x85ebca6b ^ salt];
  for (let i = 0; i < data.length; i++) {
    const lane = i & 3;
    lanes[lane] = Math.imul(lanes[lane]! ^ data[i]!, 0x01000193) >>> 0;
  }
  const hex = lanes.map((v) => (v >>> 0).toString(16).padStart(8, "0")).join("").toUpperCase();
  return `{${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}}`;
}

/**
 * Obfuscates an embedded font (ECMA-376 Part 1, 17.8.1): the first 32 bytes are XORed with the
 * key GUID's bytes, taken in reverse order.
 */
function obfuscate(data: Uint8Array, key: string): Uint8Array {
  const hex = key.replace(/[{}-]/g, "");
  const guid = Array.from({ length: 16 }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
  const out = data.slice();
  for (let i = 0; i < 32 && i < out.length; i++) out[i]! ^= guid[15 - (i % 16)]!;
  return out;
}

export interface FontParts {
  /** word/fontTable.xml */
  table: string;
  /** word/_rels/fontTable.xml.rels */
  rels: string;
  /** Paths under word/ to obfuscated font bytes. */
  files: Map<string, Uint8Array>;
}

/** The font table with the document's embedded fonts, grouped by family into Word's four styles. */
export function fontParts(fonts: WordDocument["fonts"]): FontParts | null {
  if (fonts.length === 0) return null;
  const families = new Map<string, WordDocument["fonts"]>();
  for (const f of fonts) {
    const list = families.get(f.family) ?? [];
    if (!list.some((x) => x.bold === f.bold && x.italic === f.italic)) list.push(f);
    families.set(f.family, list);
  }
  const files = new Map<string, Uint8Array>();
  let rels = "";
  let table = "";
  let n = 0;
  for (const [family, styles] of families) {
    let embeds = "";
    // Schema order: regular, bold, italic, bold italic.
    for (const [tag, bold, italic] of [
      ["w:embedRegular", false, false],
      ["w:embedBold", true, false],
      ["w:embedItalic", false, true],
      ["w:embedBoldItalic", true, true],
    ] as const) {
      const f = styles.find((s) => s.bold === bold && s.italic === italic);
      if (!f) continue;
      n++;
      const key = fontKey(f.data, n);
      const path = `fonts/font${n}.odttf`;
      files.set(path, obfuscate(f.data, key));
      rels += `<Relationship Id="rId${n}" Type="${FONT_REL}" Target="${path}"/>`;
      embeds += `<${tag} r:id="rId${n}" w:fontKey="${key}" w:subsetted="1"/>`;
    }
    // Where the embedded font can't be used, viewers substitute the alternate name or a font of the same kind.
    const first = styles[0]!;
    const alt = first.fallback && first.fallback.family !== family ? `<w:altName w:val="${esc(first.fallback.family)}"/>` : "";
    const generic = first.fallback?.generic ?? "auto";
    table +=
      `<w:font w:name="${esc(family)}">${alt}<w:charset w:val="00"/><w:family w:val="${generic}"/>` +
      `<w:pitch w:val="${first.fixedPitch ? "fixed" : "variable"}"/>${embeds}</w:font>`;
  }
  return {
    table: `${XML_HEADER}<w:fonts xmlns:w="${NS.w}" xmlns:r="${NS.r}">${table}</w:fonts>`,
    rels: `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`,
    files,
  };
}
