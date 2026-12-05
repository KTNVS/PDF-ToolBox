import { STANDARD_SIDS } from "./encoding.ts";
import { concat, CubicPen, type Contour, type Transform } from "./outline.ts";

/** A parsed CFF font program (bare, as PDFs embed it, or the CFF table of an OpenType font). */
export interface CffFont {
  numGlyphs: number;
  /** CID-keyed fonts address glyphs by CID; `gidForCid` translates. */
  cidKeyed: boolean;
  gidForCid(cid: number): number | undefined;
  /** Outline of a glyph, in units of 1/1000 em. */
  glyph(gid: number): Contour[] | null;
  fontName: string | null;
  familyName: string | null;
  fullName: string | null;
  weight: string | null;
  italicAngle: number;
  fixedPitch: boolean;
  underlinePosition: number | null;
  underlineThickness: number | null;
}

type Range = [number, number];

function readIndex(d: Uint8Array, pos: number): { items: Range[]; end: number } {
  const count = (d[pos]! << 8) | d[pos + 1]!;
  if (count === 0) return { items: [], end: pos + 2 };
  const offSize = d[pos + 2]!;
  const offAt = (i: number) => {
    let v = 0;
    for (let k = 0; k < offSize; k++) v = v * 256 + d[pos + 3 + i * offSize + k]!;
    return v;
  };
  const base = pos + 3 + (count + 1) * offSize - 1;
  const items: Range[] = [];
  for (let i = 0; i < count; i++) items.push([base + offAt(i), base + offAt(i + 1)]);
  return { items, end: base + offAt(count) };
}

/** Operator keys: one-byte operators as is, two-byte ones (12 x) as 1200 + x. */
function readDict(d: Uint8Array, start: number, end: number): Map<number, number[]> {
  const out = new Map<number, number[]>();
  let ops: number[] = [];
  let p = start;
  while (p < end) {
    const b = d[p]!;
    if (b <= 21) {
      let key = b;
      p++;
      if (b === 12) key = 1200 + d[p++]!;
      out.set(key, ops);
      ops = [];
    } else if (b === 28) {
      ops.push(((d[p + 1]! << 24) | (d[p + 2]! << 16)) >> 16);
      p += 3;
    } else if (b === 29) {
      ops.push((d[p + 1]! << 24) | (d[p + 2]! << 16) | (d[p + 3]! << 8) | d[p + 4]!);
      p += 5;
    } else if (b === 30) {
      let s = "";
      p++;
      for (let done = false; !done && p < end; p++) {
        for (const nib of [d[p]! >> 4, d[p]! & 15]) {
          if (nib <= 9) s += nib;
          else if (nib === 0xa) s += ".";
          else if (nib === 0xb) s += "E";
          else if (nib === 0xc) s += "E-";
          else if (nib === 0xe) s += "-";
          else if (nib === 0xf) {
            done = true;
            break;
          }
        }
      }
      ops.push(Number(s) || 0);
    } else if (b >= 32 && b <= 246) {
      ops.push(b - 139);
      p++;
    } else if (b >= 247 && b <= 250) {
      ops.push((b - 247) * 256 + d[p + 1]! + 108);
      p += 2;
    } else if (b >= 251 && b <= 254) {
      ops.push(-(b - 251) * 256 - d[p + 1]! - 108);
      p += 2;
    } else p++;
  }
  return out;
}

const STD_STRINGS: Record<number, string> = { 383: "Black", 384: "Bold", 385: "Book", 386: "Light", 387: "Medium", 388: "Regular", 389: "Roman", 390: "Semibold" };

const bias = (n: number) => (n < 1240 ? 107 : n < 33900 ? 1131 : 32768);

export function parseCff(d: Uint8Array): CffFont {
  const hdrSize = d[2]!;
  const nameIndex = readIndex(d, hdrSize);
  const topIndex = readIndex(d, nameIndex.end);
  const stringIndex = readIndex(d, topIndex.end);
  const gsubrIndex = readIndex(d, stringIndex.end);
  const top = topIndex.items[0];
  if (!top) throw new Error("CFF without a Top DICT");
  const td = readDict(d, top[0], top[1]);
  const latin1 = (r: Range) => {
    let s = "";
    for (let i = r[0]; i < r[1]; i++) s += String.fromCharCode(d[i]!);
    return s;
  };
  const sid = (n: number | undefined) => {
    if (n === undefined) return null;
    if (n >= 391) {
      const r = stringIndex.items[n - 391];
      return r ? latin1(r) : null;
    }
    return STD_STRINGS[n] ?? null;
  };
  const one = (key: number) => td.get(key)?.[0];

  const csOffset = one(17);
  if (csOffset === undefined) throw new Error("CFF without CharStrings");
  const charStrings = readIndex(d, csOffset).items;
  const numGlyphs = charStrings.length;
  const cidKeyed = td.has(1230);

  // charset: GID to SID (or CID).
  const charset = new Array<number>(numGlyphs).fill(0);
  const csetOff = one(15) ?? 0;
  if (csetOff > 2) {
    const fmt = d[csetOff]!;
    let p = csetOff + 1;
    let gid = 1;
    if (fmt === 0) {
      for (; gid < numGlyphs; gid++, p += 2) charset[gid] = (d[p]! << 8) | d[p + 1]!;
    } else {
      while (gid < numGlyphs) {
        const first = (d[p]! << 8) | d[p + 1]!;
        const left = fmt === 1 ? d[p + 2]! : (d[p + 2]! << 8) | d[p + 3]!;
        p += fmt === 1 ? 3 : 4;
        for (let k = 0; k <= left && gid < numGlyphs; k++) charset[gid++] = first + k;
      }
    }
  } else {
    // ISOAdobe (and the expert sets, which only matter for seac): GID i is SID i.
    for (let i = 0; i < numGlyphs; i++) charset[i] = i;
  }

  const topMatrix = td.get(1207) as Transform | undefined;
  interface Sub {
    subrs: Range[];
    matrix: Transform;
  }
  const privateSubrs = (dict: Map<number, number[]>): Range[] => {
    const priv = dict.get(18);
    if (!priv || priv.length < 2) return [];
    const [size, off] = priv as [number, number];
    const pd = readDict(d, off, off + size);
    const subrsOff = pd.get(19)?.[0];
    return subrsOff !== undefined ? readIndex(d, off + subrsOff).items : [];
  };
  const scale = (m: Transform): Transform => [m[0] * 1000, m[1] * 1000, m[2] * 1000, m[3] * 1000, m[4] * 1000, m[5] * 1000];
  const subs: Sub[] = [];
  let fdSelect: Uint8Array | null = null;
  if (cidKeyed) {
    const fdArrayOff = one(1236);
    const fds = fdArrayOff !== undefined ? readIndex(d, fdArrayOff).items : [];
    for (const r of fds) {
      const fd = readDict(d, r[0], r[1]);
      const fdm = fd.get(1207) as Transform | undefined;
      // A font DICT's matrix combines with the top one (which defaults to 1/1000 when absent).
      const m = fdm && topMatrix ? concat(fdm, topMatrix) : fdm ?? topMatrix ?? [0.001, 0, 0, 0.001, 0, 0];
      subs.push({ subrs: privateSubrs(fd), matrix: scale(m) });
    }
    const selOff = one(1237);
    fdSelect = new Uint8Array(numGlyphs);
    if (selOff !== undefined) {
      const fmt = d[selOff]!;
      if (fmt === 0) {
        fdSelect.set(d.subarray(selOff + 1, selOff + 1 + numGlyphs));
      } else if (fmt === 3) {
        const n = (d[selOff + 1]! << 8) | d[selOff + 2]!;
        for (let i = 0; i < n; i++) {
          const r = selOff + 3 + i * 3;
          const first = (d[r]! << 8) | d[r + 1]!;
          const fd = d[r + 2]!;
          const next = (d[r + 3]! << 8) | d[r + 4]!;
          for (let g = first; g < next && g < numGlyphs; g++) fdSelect[g] = fd;
        }
      }
    }
  }
  if (subs.length === 0) subs.push({ subrs: privateSubrs(td), matrix: scale(topMatrix ?? [0.001, 0, 0, 0.001, 0, 0]) });

  const cidToGid = new Map<number, number>();
  if (cidKeyed) charset.forEach((cid, gid) => cidToGid.set(cid, gid));
  const sidToGid = new Map<number, number>();
  if (!cidKeyed) charset.forEach((s, gid) => sidToGid.set(s, gid));

  const gsubrs = gsubrIndex.items;

  const draw = (gid: number, pen: CubicPen, dx: number, dy: number, depth: number): void => {
    const cs = charStrings[gid];
    if (!cs) return;
    const sub = subs[fdSelect ? (fdSelect[gid] ?? 0) : 0] ?? subs[0]!;
    const lsubrs = sub.subrs;
    const stack: number[] = [];
    const transient: number[] = [];
    let nStems = 0;
    let haveWidth = false;
    let x = dx;
    let y = dy;
    const width = (args: number) => {
      if (!haveWidth) {
        haveWidth = true;
        if (stack.length > args) stack.shift();
      }
    };
    const stems = () => {
      if (!haveWidth) {
        haveWidth = true;
        if (stack.length % 2 === 1) stack.shift();
      }
      nStems += stack.length >> 1;
      stack.length = 0;
    };
    const curve = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) => {
      pen.curveTo(x1, y1, x2, y2, x3, y3);
      x = x3;
      y = y3;
    };
    const exec = (start: number, end: number, level: number): boolean => {
      if (level > 10) return true;
      let p = start;
      while (p < end) {
        const b = d[p++]!;
        if (b >= 32 || b === 28) {
          if (b === 28) {
            stack.push(((d[p]! << 24) | (d[p + 1]! << 16)) >> 16);
            p += 2;
          } else if (b <= 246) stack.push(b - 139);
          else if (b <= 250) stack.push((b - 247) * 256 + d[p++]! + 108);
          else if (b <= 254) stack.push(-(b - 251) * 256 - d[p++]! - 108);
          else {
            stack.push(((d[p]! << 24) | (d[p + 1]! << 16) | (d[p + 2]! << 8) | d[p + 3]!) / 65536);
            p += 4;
          }
          continue;
        }
        const s = stack;
        switch (b) {
          case 1:
          case 3:
          case 18:
          case 23:
            stems();
            break;
          case 19:
          case 20:
            stems();
            p += (nStems + 7) >> 3;
            break;
          case 21:
            width(2);
            x += s[0] ?? 0;
            y += s[1] ?? 0;
            pen.moveTo(x, y);
            s.length = 0;
            break;
          case 22:
            width(1);
            x += s[0] ?? 0;
            pen.moveTo(x, y);
            s.length = 0;
            break;
          case 4:
            width(1);
            y += s[0] ?? 0;
            pen.moveTo(x, y);
            s.length = 0;
            break;
          case 5:
            for (let i = 0; i + 1 < s.length; i += 2) {
              x += s[i]!;
              y += s[i + 1]!;
              pen.lineTo(x, y);
            }
            s.length = 0;
            break;
          case 6:
          case 7: {
            let horiz = b === 6;
            for (const v of s) {
              if (horiz) x += v;
              else y += v;
              pen.lineTo(x, y);
              horiz = !horiz;
            }
            s.length = 0;
            break;
          }
          case 8:
          case 24: {
            let i = 0;
            const curvesEnd = b === 24 ? s.length - 2 : s.length;
            for (; i + 6 <= curvesEnd; i += 6) {
              const x1 = x + s[i]!;
              const y1 = y + s[i + 1]!;
              const x2 = x1 + s[i + 2]!;
              const y2 = y1 + s[i + 3]!;
              curve(x1, y1, x2, y2, x2 + s[i + 4]!, y2 + s[i + 5]!);
            }
            if (b === 24 && i + 2 <= s.length) {
              x += s[i]!;
              y += s[i + 1]!;
              pen.lineTo(x, y);
            }
            s.length = 0;
            break;
          }
          case 25: {
            let i = 0;
            for (; i + 2 <= s.length - 6; i += 2) {
              x += s[i]!;
              y += s[i + 1]!;
              pen.lineTo(x, y);
            }
            if (i + 6 <= s.length) {
              const x1 = x + s[i]!;
              const y1 = y + s[i + 1]!;
              const x2 = x1 + s[i + 2]!;
              const y2 = y1 + s[i + 3]!;
              curve(x1, y1, x2, y2, x2 + s[i + 4]!, y2 + s[i + 5]!);
            }
            s.length = 0;
            break;
          }
          case 26: {
            let i = 0;
            let d1 = 0;
            if (s.length % 2 === 1) d1 = s[i++]!;
            for (; i + 4 <= s.length; i += 4) {
              const x1 = x + d1;
              const y1 = y + s[i]!;
              const x2 = x1 + s[i + 1]!;
              const y2 = y1 + s[i + 2]!;
              curve(x1, y1, x2, y2, x2, y2 + s[i + 3]!);
              d1 = 0;
            }
            s.length = 0;
            break;
          }
          case 27: {
            let i = 0;
            let d1 = 0;
            if (s.length % 2 === 1) d1 = s[i++]!;
            for (; i + 4 <= s.length; i += 4) {
              const x1 = x + s[i]!;
              const y1 = y + d1;
              const x2 = x1 + s[i + 1]!;
              const y2 = y1 + s[i + 2]!;
              curve(x1, y1, x2, y2, x2 + s[i + 3]!, y2);
              d1 = 0;
            }
            s.length = 0;
            break;
          }
          case 30:
          case 31: {
            let horiz = b === 31;
            let i = 0;
            while (i + 4 <= s.length) {
              const last = s.length - i === 5;
              if (horiz) {
                const x1 = x + s[i]!;
                const y1 = y;
                const x2 = x1 + s[i + 1]!;
                const y2 = y1 + s[i + 2]!;
                curve(x1, y1, x2, y2, x2 + (last ? s[i + 4]! : 0), y2 + s[i + 3]!);
              } else {
                const x1 = x;
                const y1 = y + s[i]!;
                const x2 = x1 + s[i + 1]!;
                const y2 = y1 + s[i + 2]!;
                curve(x1, y1, x2, y2, x2 + s[i + 3]!, y2 + (last ? s[i + 4]! : 0));
              }
              i += last ? 5 : 4;
              horiz = !horiz;
            }
            s.length = 0;
            break;
          }
          case 10:
          case 29: {
            const subrs = b === 10 ? lsubrs : gsubrs;
            const r = subrs[(s.pop() ?? 0) + bias(subrs.length)];
            if (r && exec(r[0], r[1], level + 1)) return true;
            break;
          }
          case 11:
            return false;
          case 14: {
            if (!haveWidth) {
              haveWidth = true;
              if (s.length === 1 || s.length === 5) s.shift();
            }
            pen.close();
            if (s.length >= 4 && depth === 0 && !cidKeyed) {
              // seac: accented character from a base and an accent (StandardEncoding codes).
              const [adx, ady, bchar, achar] = s.slice(-4) as [number, number, number, number];
              const base = sidToGid.get(STANDARD_SIDS.get(bchar) ?? -1);
              const accent = sidToGid.get(STANDARD_SIDS.get(achar) ?? -1);
              if (base !== undefined) draw(base, pen, 0, 0, 1);
              if (accent !== undefined) draw(accent, pen, adx, ady, 1);
            }
            s.length = 0;
            return true;
          }
          case 12: {
            const e = d[p++]!;
            switch (e) {
              case 35: {
                for (let k = 0; k < 2; k++) {
                  const o = k * 6;
                  const x1 = x + (s[o] ?? 0);
                  const y1 = y + (s[o + 1] ?? 0);
                  const x2 = x1 + (s[o + 2] ?? 0);
                  const y2 = y1 + (s[o + 3] ?? 0);
                  curve(x1, y1, x2, y2, x2 + (s[o + 4] ?? 0), y2 + (s[o + 5] ?? 0));
                }
                break;
              }
              case 34: {
                const [a1 = 0, a2 = 0, b2 = 0, a3 = 0, a4 = 0, a5 = 0, a6 = 0] = s;
                const y0 = y;
                const x1 = x + a1;
                const x2 = x1 + a2;
                const y2 = y + b2;
                curve(x1, y, x2, y2, x2 + a3, y2);
                const x4 = x + a4;
                const x5 = x4 + a5;
                curve(x4, y2, x5, y0, x5 + a6, y0);
                break;
              }
              case 36: {
                const [a1 = 0, b1 = 0, a2 = 0, b2 = 0, a3 = 0, a4 = 0, a5 = 0, b5 = 0, a6 = 0] = s;
                const y0 = y;
                const x1 = x + a1;
                const y1 = y + b1;
                const x2 = x1 + a2;
                const y2 = y1 + b2;
                curve(x1, y1, x2, y2, x2 + a3, y2);
                const x4 = x + a4;
                const x5 = x4 + a5;
                const y5 = y2 + b5;
                curve(x4, y2, x5, y5, x5 + a6, y0);
                break;
              }
              case 37: {
                const v = s.slice(0, 11).concat(new Array(11).fill(0)).slice(0, 11);
                const x0 = x;
                const y0 = y;
                let sx = 0;
                let sy = 0;
                for (let k = 0; k < 10; k += 2) {
                  sx += v[k]!;
                  sy += v[k + 1]!;
                }
                const x1 = x + v[0]!;
                const y1 = y + v[1]!;
                const x2 = x1 + v[2]!;
                const y2 = y1 + v[3]!;
                const x3 = x2 + v[4]!;
                const y3 = y2 + v[5]!;
                curve(x1, y1, x2, y2, x3, y3);
                const x4 = x3 + v[6]!;
                const y4 = y3 + v[7]!;
                const x5 = x4 + v[8]!;
                const y5 = y4 + v[9]!;
                if (Math.abs(sx) > Math.abs(sy)) curve(x4, y4, x5, y5, x5 + v[10]!, y0);
                else curve(x4, y4, x5, y5, x0, y5 + v[10]!);
                break;
              }
              case 3: { const a = s.pop()!; const c = s.pop()!; s.push(a && c ? 1 : 0); continue; }
              case 4: { const a = s.pop()!; const c = s.pop()!; s.push(a || c ? 1 : 0); continue; }
              case 5: s.push(s.pop() ? 0 : 1); continue;
              case 9: s.push(Math.abs(s.pop() ?? 0)); continue;
              case 10: s.push((s.pop() ?? 0) + (s.pop() ?? 0)); continue;
              case 11: { const b2 = s.pop() ?? 0; s.push((s.pop() ?? 0) - b2); continue; }
              case 12: { const b2 = s.pop() ?? 1; s.push((s.pop() ?? 0) / (b2 || 1)); continue; }
              case 14: s.push(-(s.pop() ?? 0)); continue;
              case 15: s.push(s.pop() === s.pop() ? 1 : 0); continue;
              case 18: s.pop(); continue;
              case 20: { const i = s.pop() ?? 0; transient[i] = s.pop() ?? 0; continue; }
              case 21: s.push(transient[s.pop() ?? 0] ?? 0); continue;
              case 22: { const v2 = s.pop()!; const v1 = s.pop()!; const s1 = s.pop()!; const s2 = s.pop()!; s.push(v1 <= v2 ? s1 : s2); continue; }
              case 23: s.push(0.5); continue;
              case 24: s.push((s.pop() ?? 0) * (s.pop() ?? 0)); continue;
              case 26: s.push(Math.sqrt(Math.max(0, s.pop() ?? 0))); continue;
              case 27: s.push(s[s.length - 1] ?? 0); continue;
              case 28: { const a = s.pop()!; const c = s.pop()!; s.push(a, c); continue; }
              case 29: { const i = s.pop() ?? 0; s.push(s[s.length - 1 - Math.max(0, i)] ?? 0); continue; }
              case 30: {
                const j = s.pop() ?? 0;
                const n = s.pop() ?? 0;
                if (n > 0 && n <= s.length) {
                  const part = s.splice(s.length - n, n);
                  const k = ((j % n) + n) % n;
                  s.push(...part.slice(n - k), ...part.slice(0, n - k));
                }
                continue;
              }
              default:
                break;
            }
            s.length = 0;
            break;
          }
          default:
            s.length = 0;
        }
      }
      return false;
    };
    exec(cs[0], cs[1], 0);
  };

  return {
    numGlyphs,
    cidKeyed,
    gidForCid: (cid) => (cidKeyed ? cidToGid.get(cid) : cid < numGlyphs ? cid : undefined),
    glyph(gid) {
      if (gid < 0 || gid >= numGlyphs) return null;
      const sub = subs[fdSelect ? (fdSelect[gid] ?? 0) : 0] ?? subs[0]!;
      const pen = new CubicPen(sub.matrix);
      draw(gid, pen, 0, 0, 0);
      return pen.finish();
    },
    fontName: nameIndex.items[0] ? latin1(nameIndex.items[0]) : null,
    familyName: sid(one(3)),
    fullName: sid(one(2)),
    weight: sid(one(4)),
    italicAngle: one(1202) ?? 0,
    fixedPitch: (one(1201) ?? 0) !== 0,
    underlinePosition: one(1203) ?? null,
    underlineThickness: one(1204) ?? null,
  };
}
