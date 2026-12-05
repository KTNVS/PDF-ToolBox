import type { Contour } from "./outline.ts";

export interface TtfGlyph {
  contours: Contour[];
  /** Advance width in font units. */
  advance: number;
}

export interface TtfSpec {
  /** Windows family name (the four-style model: family plus Regular/Bold/Italic/Bold Italic). */
  family: string;
  bold: boolean;
  italic: boolean;
  unitsPerEm: number;
  /** Glyph 0 is .notdef. */
  glyphs: TtfGlyph[];
  /** Unicode code point to glyph index. */
  cmap: Map<number, number>;
  /** Line metrics in font units, positive above and below the baseline. */
  ascent: number;
  descent: number;
  weightClass: number;
  italicAngle: number;
  fixedPitch: boolean;
  underlinePosition: number;
  underlineThickness: number;
  /** OS/2 embedding permissions. */
  fsType: number;
}

class Writer {
  private buf = new Uint8Array(256);
  private view = new DataView(this.buf.buffer);
  length = 0;

  private ensure(n: number) {
    if (this.length + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.length + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }
  u8(v: number) {
    this.ensure(1);
    this.view.setUint8(this.length++, v & 0xff);
  }
  i8(v: number) {
    this.ensure(1);
    this.view.setInt8(this.length++, v);
  }
  u16(v: number) {
    this.ensure(2);
    this.view.setUint16(this.length, v & 0xffff);
    this.length += 2;
  }
  i16(v: number) {
    this.ensure(2);
    this.view.setInt16(this.length, Math.max(-32768, Math.min(32767, Math.round(v))));
    this.length += 2;
  }
  u32(v: number) {
    this.ensure(4);
    this.view.setUint32(this.length, v >>> 0);
    this.length += 4;
  }
  bytes(b: Uint8Array) {
    this.ensure(b.length);
    this.buf.set(b, this.length);
    this.length += b.length;
  }
  tag(t: string) {
    for (let i = 0; i < 4; i++) this.u8(t.charCodeAt(i));
  }
  pad4() {
    while (this.length % 4) this.u8(0);
  }
  done(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

const checksum = (b: Uint8Array) => {
  let sum = 0;
  const n = Math.ceil(b.length / 4) * 4;
  for (let i = 0; i < n; i += 4) sum = (sum + (((b[i] ?? 0) << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0))) >>> 0;
  return sum;
};

interface Encoded {
  data: Uint8Array;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
  points: number;
  contours: number;
}

function encodeGlyph(contours: Contour[]): Encoded {
  const pts = contours.map((c) => c.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y), on: p.on })));
  const all = pts.flat();
  if (all.length === 0) return { data: new Uint8Array(0), xMin: 0, yMin: 0, xMax: 0, yMax: 0, points: 0, contours: 0 };
  let xMin = Infinity;
  let yMin = Infinity;
  let xMax = -Infinity;
  let yMax = -Infinity;
  for (const p of all) {
    xMin = Math.min(xMin, p.x);
    yMin = Math.min(yMin, p.y);
    xMax = Math.max(xMax, p.x);
    yMax = Math.max(yMax, p.y);
  }
  const w = new Writer();
  w.i16(pts.length);
  w.i16(xMin);
  w.i16(yMin);
  w.i16(xMax);
  w.i16(yMax);
  let end = -1;
  for (const c of pts) {
    end += c.length;
    w.u16(end);
  }
  w.u16(0); // no instructions
  const flags: number[] = [];
  const xs = new Writer();
  const ys = new Writer();
  let px = 0;
  let py = 0;
  for (const p of all) {
    let f = p.on ? 0x01 : 0;
    const dx = p.x - px;
    const dy = p.y - py;
    if (dx === 0) f |= 0x10;
    else if (Math.abs(dx) < 256) {
      f |= 0x02 | (dx > 0 ? 0x10 : 0);
      xs.u8(Math.abs(dx));
    } else xs.i16(dx);
    if (dy === 0) f |= 0x20;
    else if (Math.abs(dy) < 256) {
      f |= 0x04 | (dy > 0 ? 0x20 : 0);
      ys.u8(Math.abs(dy));
    } else ys.i16(dy);
    flags.push(f);
    px = p.x;
    py = p.y;
  }
  // Run-length encode repeated flags.
  for (let i = 0; i < flags.length; ) {
    let n = 1;
    while (i + n < flags.length && flags[i + n] === flags[i] && n < 256) n++;
    if (n > 1) {
      w.u8(flags[i]! | 0x08);
      w.u8(n - 1);
    } else w.u8(flags[i]!);
    i += n;
  }
  w.bytes(xs.done());
  w.bytes(ys.done());
  return { data: w.done(), xMin, yMin, xMax, yMax, points: all.length, contours: pts.length };
}

function cmapTable(cmap: Map<number, number>): Uint8Array {
  const codes = [...cmap.keys()].sort((a, b) => a - b);
  const bmp = codes.filter((c) => c <= 0xfffe);
  // Format 4: runs of consecutive codes with a constant glyph offset.
  const segs: { start: number; end: number; delta: number }[] = [];
  for (const c of bmp) {
    const g = cmap.get(c)!;
    const last = segs[segs.length - 1];
    if (last && last.end === c - 1 && (last.delta + c) % 65536 === g) last.end = c;
    else segs.push({ start: c, end: c, delta: (g - c + 65536) % 65536 });
  }
  segs.push({ start: 0xffff, end: 0xffff, delta: 1 });
  const n = segs.length;
  const f4 = new Writer();
  f4.u16(4);
  f4.u16(16 + n * 8);
  f4.u16(0);
  f4.u16(n * 2);
  const entrySelector = Math.floor(Math.log2(n));
  f4.u16(2 * 2 ** entrySelector);
  f4.u16(entrySelector);
  f4.u16(n * 2 - 2 * 2 ** entrySelector);
  for (const s of segs) f4.u16(s.end);
  f4.u16(0);
  for (const s of segs) f4.u16(s.start);
  for (const s of segs) f4.u16(s.delta);
  for (let i = 0; i < n; i++) f4.u16(0);
  const sub4 = f4.done();

  const wide = codes.some((c) => c > 0xffff);
  let sub12: Uint8Array | null = null;
  if (wide) {
    const groups: { start: number; end: number; gid: number }[] = [];
    for (const c of codes) {
      const g = cmap.get(c)!;
      const last = groups[groups.length - 1];
      if (last && last.end === c - 1 && last.gid + (c - last.start) === g) last.end = c;
      else groups.push({ start: c, end: c, gid: g });
    }
    const f12 = new Writer();
    f12.u16(12);
    f12.u16(0);
    f12.u32(16 + groups.length * 12);
    f12.u32(0);
    f12.u32(groups.length);
    for (const g of groups) {
      f12.u32(g.start);
      f12.u32(g.end);
      f12.u32(g.gid);
    }
    sub12 = f12.done();
  }
  const w = new Writer();
  w.u16(0);
  w.u16(sub12 ? 2 : 1);
  const headerLen = 4 + (sub12 ? 2 : 1) * 8;
  w.u16(3);
  w.u16(1);
  w.u32(headerLen);
  if (sub12) {
    w.u16(3);
    w.u16(10);
    w.u32(headerLen + sub4.length);
  }
  w.bytes(sub4);
  if (sub12) w.bytes(sub12);
  return w.done();
}

function nameTable(records: [number, string][]): Uint8Array {
  const strings = new Writer();
  const w = new Writer();
  w.u16(0);
  w.u16(records.length);
  w.u16(6 + records.length * 12);
  for (const [id, text] of records) {
    const offset = strings.length;
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      if (cp > 0xffff) {
        const v = cp - 0x10000;
        strings.u16(0xd800 + (v >> 10));
        strings.u16(0xdc00 + (v & 0x3ff));
      } else strings.u16(cp);
    }
    w.u16(3);
    w.u16(1);
    w.u16(0x409);
    w.u16(id);
    w.u16(strings.length - offset);
    w.u16(offset);
  }
  w.bytes(strings.done());
  return w.done();
}

/** Unicode ranges (OS/2 ulUnicodeRange bits) for the scripts a converted document is likely to use. */
const RANGES: [bit: number, from: number, to: number][] = [
  [0, 0x0000, 0x007f], [1, 0x0080, 0x00ff], [2, 0x0100, 0x017f], [3, 0x0180, 0x024f], [4, 0x0250, 0x02af],
  [5, 0x02b0, 0x02ff], [6, 0x0300, 0x036f], [7, 0x0370, 0x03ff], [9, 0x0400, 0x04ff], [11, 0x0590, 0x05ff],
  [13, 0x0600, 0x06ff], [29, 0x1e00, 0x1eff], [31, 0x2000, 0x206f], [32, 0x2070, 0x209f], [33, 0x20a0, 0x20cf],
  [35, 0x2100, 0x214f], [36, 0x2150, 0x218f], [37, 0x2190, 0x21ff], [38, 0x2200, 0x22ff], [39, 0x2300, 0x23ff],
  [45, 0x2500, 0x257f], [46, 0x2580, 0x259f], [47, 0x25a0, 0x25ff], [48, 0x2600, 0x26ff], [57, 0x10000, 0x10ffff],
  [60, 0xe000, 0xf8ff], [62, 0xfb00, 0xfb4f], [69, 0xfe20, 0xfe2f],
];

/** Writes a TrueType font: quadratic outlines without hinting, with the given metrics and names. */
export function buildTrueType(spec: TtfSpec): Uint8Array {
  const glyphs = spec.glyphs.map((g) => ({ ...encodeGlyph(g.contours), advance: Math.max(0, Math.round(g.advance)) }));
  const numGlyphs = glyphs.length;
  const nonEmpty = glyphs.filter((g) => g.points > 0);
  const xMin = nonEmpty.length ? Math.min(...nonEmpty.map((g) => g.xMin)) : 0;
  const yMin = nonEmpty.length ? Math.min(...nonEmpty.map((g) => g.yMin)) : 0;
  const xMax = nonEmpty.length ? Math.max(...nonEmpty.map((g) => g.xMax)) : 0;
  const yMax = nonEmpty.length ? Math.max(...nonEmpty.map((g) => g.yMax)) : 0;
  const ascent = Math.max(spec.ascent, yMax);
  const descent = Math.max(spec.descent, -yMin);
  const style = spec.bold && spec.italic ? "Bold Italic" : spec.bold ? "Bold" : spec.italic ? "Italic" : "Regular";
  const codes = [...spec.cmap.keys()];

  // glyf + loca
  const glyf = new Writer();
  const loca = new Writer();
  for (const g of glyphs) {
    loca.u32(glyf.length);
    glyf.bytes(g.data);
    glyf.pad4();
  }
  loca.u32(glyf.length);

  // hmtx
  const hmtx = new Writer();
  for (const g of glyphs) {
    hmtx.u16(g.advance);
    hmtx.i16(g.points ? g.xMin : 0);
  }

  const head = new Writer();
  head.u32(0x00010000);
  head.u32(0x00010000);
  head.u32(0); // checkSumAdjustment, set below
  head.u32(0x5f0f3cf5);
  head.u16(0x000b);
  head.u16(spec.unitsPerEm);
  for (let i = 0; i < 4; i++) head.u32(0); // created, modified
  head.i16(xMin);
  head.i16(yMin);
  head.i16(xMax);
  head.i16(yMax);
  head.u16((spec.bold ? 1 : 0) | (spec.italic ? 2 : 0));
  head.u16(8);
  head.i16(2);
  head.i16(1); // long loca
  head.i16(0);

  const advances = glyphs.map((g) => g.advance);
  const hhea = new Writer();
  hhea.u32(0x00010000);
  hhea.i16(ascent);
  hhea.i16(-descent);
  hhea.i16(0);
  hhea.u16(Math.max(0, ...advances));
  hhea.i16(nonEmpty.length ? Math.min(...nonEmpty.map((g) => g.xMin)) : 0);
  hhea.i16(nonEmpty.length ? Math.min(...nonEmpty.map((g) => g.advance - g.xMax)) : 0);
  hhea.i16(nonEmpty.length ? Math.max(...nonEmpty.map((g) => g.xMax)) : 0);
  const slope = spec.italic && spec.italicAngle ? Math.tan((-spec.italicAngle * Math.PI) / 180) : 0;
  hhea.i16(slope ? 1000 : 1);
  hhea.i16(slope ? Math.round(slope * 1000) : 0);
  hhea.i16(0);
  for (let i = 0; i < 4; i++) hhea.i16(0);
  hhea.i16(0);
  hhea.u16(numGlyphs);

  const maxp = new Writer();
  maxp.u32(0x00010000);
  maxp.u16(numGlyphs);
  maxp.u16(Math.max(0, ...glyphs.map((g) => g.points)));
  maxp.u16(Math.max(0, ...glyphs.map((g) => g.contours)));
  maxp.u16(0);
  maxp.u16(0);
  maxp.u16(2);
  for (let i = 0; i < 8; i++) maxp.u16(0);

  const em = spec.unitsPerEm;
  const inked = nonEmpty.map((g) => g.advance).filter((a) => a > 0);
  const avg = inked.length ? Math.round(inked.reduce((a, b) => a + b, 0) / inked.length) : Math.round(em / 2);
  const ranges = [0, 0, 0, 0];
  for (const c of codes) {
    for (const [bit, from, to] of RANGES) if (c >= from && c <= to) ranges[bit >> 5]! |= 1 << (bit & 31);
  }
  const bmpCodes = codes.filter((c) => c <= 0xffff);
  const os2 = new Writer();
  os2.u16(4);
  os2.i16(avg);
  os2.u16(spec.weightClass);
  os2.u16(5);
  os2.u16(spec.fsType);
  // Sub/superscript and strikeout placement, in the usual proportions of the em.
  for (const v of [0.65, 0.6, 0, 0.075, 0.65, 0.6, 0, 0.35, 0.05, 0.26]) os2.i16(v * em);
  os2.i16(0);
  for (let i = 0; i < 10; i++) os2.u8(0);
  for (const r of ranges) os2.u32(r);
  os2.tag("NONE");
  os2.u16(spec.bold || spec.italic ? (spec.bold ? 0x20 : 0) | (spec.italic ? 0x01 : 0) : 0x40);
  os2.u16(bmpCodes.length ? Math.min(...bmpCodes) : 0x20);
  os2.u16(bmpCodes.length ? Math.max(...bmpCodes) : 0x20);
  os2.i16(ascent);
  os2.i16(-descent);
  os2.i16(0);
  os2.u16(ascent);
  os2.u16(descent);
  // Code pages: Latin 1 always, plus Latin 2, Cyrillic, Greek, Hebrew and Arabic when covered.
  const has = (from: number, to: number) => codes.some((c) => c >= from && c <= to);
  os2.u32(1 | (has(0x100, 0x17f) ? 2 : 0) | (has(0x400, 0x4ff) ? 4 : 0) | (has(0x370, 0x3ff) ? 8 : 0) | (has(0x590, 0x5ff) ? 32 : 0) | (has(0x600, 0x6ff) ? 64 : 0));
  os2.u32(0);
  os2.i16(0.5 * em);
  os2.i16(0.7 * em);
  os2.u16(0);
  os2.u16(32);
  os2.u16(0);

  const post = new Writer();
  post.u32(0x00030000);
  post.u32(Math.round(spec.italicAngle * 65536));
  post.i16(spec.underlinePosition);
  post.i16(spec.underlineThickness);
  post.u32(spec.fixedPitch ? 1 : 0);
  for (let i = 0; i < 4; i++) post.u32(0);

  const psName = (spec.family.replace(/[^\x21-\x7e]|[[\](){}<>/%]/g, "") + "-" + style.replace(/ /g, "")).slice(0, 63);
  const full = style === "Regular" ? spec.family : `${spec.family} ${style}`;
  const name = nameTable([
    [1, spec.family],
    [2, style],
    [3, `pdf-to-docx: ${full}`],
    [4, full],
    [5, "Version 1.000"],
    [6, psName],
  ]);

  const tables: [string, Uint8Array][] = [
    ["OS/2", os2.done()],
    ["cmap", cmapTable(spec.cmap)],
    ["glyf", glyf.done()],
    ["head", head.done()],
    ["hhea", hhea.done()],
    ["hmtx", hmtx.done()],
    ["loca", loca.done()],
    ["maxp", maxp.done()],
    ["name", name],
    ["post", post.done()],
  ];
  const out = new Writer();
  const n = tables.length;
  const sel = Math.floor(Math.log2(n));
  out.u32(0x00010000);
  out.u16(n);
  out.u16(16 * 2 ** sel);
  out.u16(sel);
  out.u16(n * 16 - 16 * 2 ** sel);
  let offset = 12 + n * 16;
  for (const [t, data] of tables) {
    out.tag(t);
    out.u32(checksum(data));
    out.u32(offset);
    out.u32(data.length);
    offset += Math.ceil(data.length / 4) * 4;
  }
  let headOffset = 0;
  for (const [t, data] of tables) {
    if (t === "head") headOffset = out.length;
    out.bytes(data);
    out.pad4();
  }
  const font = out.done();
  const adjust = (0xb1b0afba - checksum(font)) >>> 0;
  new DataView(font.buffer).setUint32(headOffset + 8, adjust);
  return font;
}
