import { transformContours, type Contour, type Transform } from "./outline.ts";

/** What the converter needs from a TrueType/OpenType font. */
export interface SfntFont {
  unitsPerEm: number;
  numGlyphs: number;
  /** Outline of a glyph in font units (composites flattened), or null for a bad index. */
  glyph(gid: number): Contour[] | null;
  /** Legacy (Windows) family and style names: the four-style model Word uses. */
  family: string | null;
  subfamily: string | null;
  postscriptName: string | null;
  /** OS/2 embedding permissions, when the font has an OS/2 table. */
  fsType: number | null;
  weightClass: number | null;
  ascent: number | null;
  descent: number | null;
  italicAngle: number;
  fixedPitch: boolean;
  underlinePosition: number | null;
  underlineThickness: number | null;
  /** The CFF table of a PostScript-flavoured OpenType font. */
  cff: Uint8Array | null;
}

const tag = (v: DataView, o: number) =>
  String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));

export function parseSfnt(data: Uint8Array): SfntFont {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const version = v.getUint32(0);
  if (version !== 0x00010000 && version !== 0x74727565 && version !== 0x4f54544f) throw new Error("not an sfnt font");
  const numTables = v.getUint16(4);
  const tables = new Map<string, { offset: number; length: number }>();
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    const offset = v.getUint32(rec + 8);
    const length = v.getUint32(rec + 12);
    if (offset + length <= data.length) tables.set(tag(v, rec), { offset, length });
  }
  const table = (t: string) => tables.get(t) ?? null;

  const head = table("head");
  const unitsPerEm = head ? v.getUint16(head.offset + 18) : 1000;
  const longLoca = head ? v.getInt16(head.offset + 50) === 1 : false;
  const maxp = table("maxp");
  const loca = table("loca");
  const glyf = table("glyf");
  const numGlyphs = maxp ? v.getUint16(maxp.offset + 4) : loca ? loca.length / (longLoca ? 4 : 2) - 1 : 0;

  const glyphRange = (gid: number): [number, number] | null => {
    if (!loca || !glyf || gid < 0 || gid >= numGlyphs) return null;
    const at = (i: number) => (longLoca ? v.getUint32(loca.offset + i * 4) : v.getUint16(loca.offset + i * 2) * 2);
    if ((gid + 1) * (longLoca ? 4 : 2) + (longLoca ? 4 : 2) > loca.length) return null;
    const start = at(gid);
    const end = at(gid + 1);
    if (end < start || glyf.offset + end > glyf.offset + glyf.length) return null;
    return [glyf.offset + start, glyf.offset + end];
  };

  const glyph = (gid: number, depth = 0): Contour[] | null => {
    const range = glyphRange(gid);
    if (!range) return null;
    const [start, end] = range;
    if (end === start) return [];
    const n = v.getInt16(start);
    if (n >= 0) return simpleGlyph(v, start, end, n);
    if (depth > 8) return [];
    // Composite: components placed by offsets or by matching points.
    const out: Contour[] = [];
    let p = start + 10;
    for (;;) {
      if (p + 4 > end) break;
      const flags = v.getUint16(p);
      const child = v.getUint16(p + 2);
      p += 4;
      let a1: number;
      let a2: number;
      if (flags & 0x0001) {
        a1 = flags & 0x0002 ? v.getInt16(p) : v.getUint16(p);
        a2 = flags & 0x0002 ? v.getInt16(p + 2) : v.getUint16(p + 2);
        p += 4;
      } else {
        a1 = flags & 0x0002 ? v.getInt8(p) : v.getUint8(p);
        a2 = flags & 0x0002 ? v.getInt8(p + 1) : v.getUint8(p + 1);
        p += 2;
      }
      const f2 = (o: number) => v.getInt16(o) / 16384;
      let m: Transform = [1, 0, 0, 1, 0, 0];
      if (flags & 0x0008) {
        const s = f2(p);
        m = [s, 0, 0, s, 0, 0];
        p += 2;
      } else if (flags & 0x0040) {
        m = [f2(p), 0, 0, f2(p + 2), 0, 0];
        p += 4;
      } else if (flags & 0x0080) {
        m = [f2(p), f2(p + 2), f2(p + 4), f2(p + 6), 0, 0];
        p += 8;
      }
      const parts = glyph(child, depth + 1) ?? [];
      let placed = transformContours(parts, m);
      if (flags & 0x0002) {
        placed = transformContours(placed, [1, 0, 0, 1, a1, a2]);
      } else {
        // Point matching: child point a2 lands on parent point a1.
        const parent = out.flat();
        const pp = parent[a1];
        const cp = placed.flat()[a2];
        if (pp && cp) placed = transformContours(placed, [1, 0, 0, 1, pp.x - cp.x, pp.y - cp.y]);
      }
      out.push(...placed);
      if (!(flags & 0x0020)) break;
    }
    return out;
  };

  // name: prefer Windows Unicode English, then any Windows, then Mac Roman.
  const names = new Map<number, string>();
  const name = table("name");
  if (name && name.length >= 6) {
    const count = v.getUint16(name.offset + 2);
    const strings = name.offset + v.getUint16(name.offset + 4);
    const rank = (platform: number, enc: number, lang: number) =>
      platform === 3 && (enc === 1 || enc === 10) && lang === 0x409 ? 4 : platform === 3 && (enc === 1 || enc === 10 || enc === 0) ? 3 : platform === 0 ? 2 : platform === 1 && enc === 0 ? 1 : 0;
    const best = new Map<number, number>();
    for (let i = 0; i < count; i++) {
      const r = name.offset + 6 + i * 12;
      if (r + 12 > name.offset + name.length) break;
      const platform = v.getUint16(r);
      const enc = v.getUint16(r + 2);
      const lang = v.getUint16(r + 4);
      const id = v.getUint16(r + 6);
      const len = v.getUint16(r + 8);
      const off = strings + v.getUint16(r + 10);
      const score = rank(platform, enc, lang);
      if (score === 0 || (best.get(id) ?? 0) >= score || off + len > data.length) continue;
      let s = "";
      if (platform === 1) for (let k = 0; k < len; k++) s += String.fromCharCode(data[off + k]!);
      else for (let k = 0; k + 1 < len; k += 2) s += String.fromCharCode(v.getUint16(off + k));
      s = s.replace(/\0/g, "").trim();
      if (!s) continue;
      names.set(id, s);
      best.set(id, score);
    }
  }

  const os2 = table("OS/2");
  const hhea = table("hhea");
  const post = table("post");
  const os2At = (o: number, len: number) => (os2 && os2.length >= o + len ? os2.offset + o : -1);
  let ascent: number | null = null;
  let descent: number | null = null;
  if (os2At(74, 4) >= 0) {
    ascent = v.getUint16(os2!.offset + 74);
    descent = v.getUint16(os2!.offset + 76);
  }
  if ((!ascent || !descent) && hhea) {
    ascent = v.getInt16(hhea.offset + 4);
    descent = -v.getInt16(hhea.offset + 6);
  }
  const cff = table("CFF ");
  return {
    unitsPerEm: unitsPerEm >= 16 && unitsPerEm <= 16384 ? unitsPerEm : 1000,
    numGlyphs,
    glyph: (gid) => glyph(gid),
    family: names.get(1) ?? null,
    subfamily: names.get(2) ?? null,
    postscriptName: names.get(6) ?? null,
    fsType: os2At(8, 2) >= 0 ? v.getUint16(os2!.offset + 8) : null,
    weightClass: os2At(4, 2) >= 0 ? v.getUint16(os2!.offset + 4) : null,
    ascent,
    descent,
    italicAngle: post && post.length >= 8 ? v.getInt32(post.offset + 4) / 65536 : 0,
    fixedPitch: post && post.length >= 16 ? v.getUint32(post.offset + 12) !== 0 : false,
    underlinePosition: post && post.length >= 12 ? v.getInt16(post.offset + 8) : null,
    underlineThickness: post && post.length >= 12 ? v.getInt16(post.offset + 10) : null,
    cff: cff ? data.subarray(cff.offset, cff.offset + cff.length) : null,
  };
}

function simpleGlyph(v: DataView, start: number, end: number, n: number): Contour[] {
  let p = start + 10;
  const ends: number[] = [];
  for (let i = 0; i < n; i++, p += 2) ends.push(v.getUint16(p));
  const count = n > 0 ? ends[n - 1]! + 1 : 0;
  const instr = v.getUint16(p);
  p += 2 + instr;
  const flags: number[] = [];
  while (flags.length < count && p < end) {
    const f = v.getUint8(p++);
    flags.push(f);
    if (f & 0x08) {
      const repeat = v.getUint8(p++);
      for (let k = 0; k < repeat; k++) flags.push(f);
    }
  }
  const xs: number[] = [];
  let x = 0;
  for (const f of flags) {
    if (f & 0x02) {
      const d = v.getUint8(p++);
      x += f & 0x10 ? d : -d;
    } else if (!(f & 0x10)) {
      x += v.getInt16(p);
      p += 2;
    }
    xs.push(x);
  }
  let y = 0;
  const out: Contour[] = [];
  let contour: Contour = [];
  let k = 0;
  flags.forEach((f, i) => {
    if (f & 0x04) {
      const d = v.getUint8(p++);
      y += f & 0x20 ? d : -d;
    } else if (!(f & 0x20)) {
      y += v.getInt16(p);
      p += 2;
    }
    contour.push({ x: xs[i]!, y, on: (f & 0x01) !== 0 });
    if (i === ends[k]) {
      if (contour.length > 0) out.push(contour);
      contour = [];
      k++;
    }
  });
  return out;
}

/** Scales outlines uniformly. */
export const scaleContours = (c: Contour[], s: number): Contour[] => (s === 1 ? c : transformContours(c, [s, 0, 0, s, 0, 0]));
