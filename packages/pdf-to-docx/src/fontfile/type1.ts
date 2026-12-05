import { STANDARD_NAMES } from "./encoding.ts";
import { CubicPen, type Contour, type Transform } from "./outline.ts";

/** A parsed Type 1 font program (PFA/PFB, as PDFs embed it in FontFile). */
export interface Type1Font {
  /** Glyph names in FreeType's glyph-index order (the order mupdf's glyph ids follow). */
  names: string[];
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

function decrypt(data: Uint8Array, key: number, skip: number): Uint8Array {
  const out = new Uint8Array(Math.max(0, data.length - skip));
  let r = key;
  for (let i = 0; i < data.length; i++) {
    const c = data[i]!;
    const p = c ^ (r >> 8);
    r = ((c + r) * 52845 + 22719) & 0xffff;
    if (i >= skip) out[i - skip] = p;
  }
  return out;
}

const latin1 = (d: Uint8Array) => {
  let s = "";
  for (let i = 0; i < d.length; i += 8192) s += String.fromCharCode(...d.subarray(i, i + 8192));
  return s;
};

const isHex = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);

/** Splits the program into its clear-text and (still encrypted) eexec parts. */
function sections(data: Uint8Array): [Uint8Array, Uint8Array] {
  if (data[0] === 0x80) {
    // PFB: segments of [0x80, type, length(LE32)].
    const parts: Uint8Array[][] = [[], []];
    let p = 0;
    while (p + 6 <= data.length && data[p] === 0x80) {
      const type = data[p + 1]!;
      const len = data[p + 2]! | (data[p + 3]! << 8) | (data[p + 4]! << 16) | (data[p + 5]! << 24);
      if (type === 3) break;
      parts[type === 2 ? 1 : 0]!.push(data.subarray(p + 6, p + 6 + len));
      p += 6 + len;
    }
    const join = (list: Uint8Array[]) => {
      const out = new Uint8Array(list.reduce((n, a) => n + a.length, 0));
      let o = 0;
      for (const a of list) {
        out.set(a, o);
        o += a.length;
      }
      return out;
    };
    return [join(parts[0]!), join(parts[1]!)];
  }
  const text = latin1(data.subarray(0, Math.min(data.length, 65536)));
  const at = text.indexOf("eexec");
  if (at < 0) throw new Error("Type 1 font without eexec section");
  let p = at + 5;
  while (p < data.length && (data[p] === 13 || data[p] === 10 || data[p] === 32 || data[p] === 9)) p++;
  return [data.subarray(0, at), data.subarray(p)];
}

export function parseType1(data: Uint8Array): Type1Font {
  const [clearPart, encPart] = sections(data);
  const clear = latin1(clearPart);
  let enc = encPart;
  if (enc.length >= 4 && isHex(enc[0]!) && isHex(enc[1]!) && isHex(enc[2]!) && isHex(enc[3]!)) {
    // Hex form: decode, ignoring whitespace.
    const bytes: number[] = [];
    let hi = -1;
    for (const c of enc) {
      if (!isHex(c)) {
        if (c === 32 || c === 9 || c === 10 || c === 13) continue;
        break;
      }
      const v = c <= 57 ? c - 48 : (c | 32) - 87;
      if (hi < 0) hi = v;
      else {
        bytes.push(hi * 16 + v);
        hi = -1;
      }
    }
    enc = new Uint8Array(bytes);
  }
  const priv = decrypt(enc, 55665, 4);
  const ptext = latin1(priv);

  const str = (key: string) => clear.match(new RegExp(`/${key}\\s*\\(((?:[^()\\\\]|\\\\.)*)\\)`))?.[1] ?? null;
  const num = (key: string) => {
    const m = clear.match(new RegExp(`/${key}\\s+(-?[\\d.]+)`));
    return m ? Number(m[1]) : null;
  };
  const matrixMatch = clear.match(/\/FontMatrix\s*[[{]\s*([-\d.eE\s]+)[\]}]/);
  const fm = matrixMatch ? matrixMatch[1]!.trim().split(/\s+/).map(Number) : [];
  const matrix: Transform = fm.length === 6 && fm.every(Number.isFinite) ? (fm as Transform) : [0.001, 0, 0, 0.001, 0, 0];
  const lenIVMatch = ptext.match(/\/lenIV\s+(-?\d+)/);
  const lenIV = lenIVMatch ? Number(lenIVMatch[1]) : 4;
  const decode = (bytes: Uint8Array) => (lenIV < 0 ? bytes : decrypt(bytes, 4330, lenIV));

  // Binary strings follow "<len> RD " (the RD name varies: RD, -|).
  const readBinary = (from: number): { bytes: Uint8Array; end: number } | null => {
    const m = /\s*(\d+)\s+(\S+)\s/y;
    m.lastIndex = from;
    const r = m.exec(ptext);
    if (!r) return null;
    const len = Number(r[1]);
    const start = m.lastIndex;
    return { bytes: priv.subarray(start, start + len), end: start + len };
  };

  const subrs: Uint8Array[] = [];
  {
    const at = ptext.search(/\/Subrs\s+\d+\s+array/);
    if (at >= 0) {
      const re = /dup\s+(\d+)\s+(\d+)\s+(\S+)\s/y;
      let p = ptext.indexOf("dup", at);
      while (p >= 0) {
        re.lastIndex = p;
        const r = re.exec(ptext);
        if (!r) break;
        const idx = Number(r[1]);
        const len = Number(r[2]);
        const start = re.lastIndex;
        subrs[idx] = decode(priv.subarray(start, start + len));
        const next = ptext.slice(start + len, start + len + 40).search(/dup\s/);
        if (next < 0) break;
        p = start + len + next;
      }
    }
  }

  const names: string[] = [];
  const charstrings: Uint8Array[] = [];
  {
    const at = ptext.search(/\/CharStrings\s+\d+\s+dict/);
    if (at < 0) throw new Error("Type 1 font without CharStrings");
    let p = ptext.indexOf("begin", at);
    if (p < 0) throw new Error("Type 1 font without CharStrings");
    p += 5;
    const nameRe = /\s*\/([^\s/[\]{}()<>%]+)/y;
    for (;;) {
      nameRe.lastIndex = p;
      const r = nameRe.exec(ptext);
      if (!r) break;
      const bin = readBinary(nameRe.lastIndex);
      if (!bin) break;
      names.push(r[1]!);
      charstrings.push(decode(bin.bytes));
      // Skip the definer ("ND", "|-", "noaccess def").
      const after = ptext.slice(bin.end, bin.end + 40).search(/\//);
      if (after < 0) break;
      if (/\bend\b/.test(ptext.slice(bin.end, bin.end + after))) break;
      p = bin.end + after;
    }
  }
  // FreeType puts .notdef at index 0 (swapping it with whatever was there), or adds one.
  const notdef = names.indexOf(".notdef");
  if (notdef > 0) {
    [names[0], names[notdef]] = [names[notdef]!, names[0]!];
    [charstrings[0], charstrings[notdef]] = [charstrings[notdef]!, charstrings[0]!];
  } else if (notdef < 0) {
    names.push(names[0]!);
    charstrings.push(charstrings[0]!);
    names[0] = ".notdef";
    charstrings[0] = new Uint8Array([139, 139, 13, 14]); // 0 0 hsbw endchar
  }
  const byName = new Map<string, number>();
  names.forEach((n, i) => byName.has(n) || byName.set(n, i));

  const scaled: Transform = [matrix[0] * 1000, matrix[1] * 1000, matrix[2] * 1000, matrix[3] * 1000, matrix[4] * 1000, matrix[5] * 1000];

  const draw = (gid: number, pen: CubicPen, ox: number, oy: number, depth: number) => {
    const cs = charstrings[gid];
    if (!cs) return;
    const stack: number[] = [];
    const ps: number[] = [];
    let x = ox;
    let y = oy;
    let flex: [number, number][] | null = null;
    const exec = (d: Uint8Array, level: number): boolean => {
      if (level > 10) return true;
      let p = 0;
      while (p < d.length) {
        const b = d[p++]!;
        if (b >= 32) {
          if (b <= 246) stack.push(b - 139);
          else if (b <= 250) stack.push((b - 247) * 256 + d[p++]! + 108);
          else if (b <= 254) stack.push(-(b - 251) * 256 - d[p++]! - 108);
          else {
            stack.push((d[p]! << 24) | (d[p + 1]! << 16) | (d[p + 2]! << 8) | d[p + 3]!);
            p += 4;
          }
          continue;
        }
        const s = stack;
        switch (b) {
          case 13: // hsbw
            x = ox + (s[0] ?? 0);
            y = oy;
            s.length = 0;
            break;
          case 9:
            pen.close();
            s.length = 0;
            break;
          case 21:
          case 22:
          case 4: {
            const dx = b === 4 ? 0 : (s[0] ?? 0);
            const dy = b === 21 ? (s[1] ?? 0) : b === 4 ? (s[0] ?? 0) : 0;
            x += dx;
            y += dy;
            if (flex) flex.push([x, y]);
            else pen.moveTo(x, y);
            s.length = 0;
            break;
          }
          case 5:
          case 6:
          case 7:
            if (b === 5) {
              x += s[0] ?? 0;
              y += s[1] ?? 0;
            } else if (b === 6) x += s[0] ?? 0;
            else y += s[0] ?? 0;
            pen.lineTo(x, y);
            s.length = 0;
            break;
          case 8:
          case 30:
          case 31: {
            let v: number[];
            if (b === 8) v = s.slice(0, 6);
            else if (b === 30) v = [0, s[0] ?? 0, s[1] ?? 0, s[2] ?? 0, s[3] ?? 0, 0];
            else v = [s[0] ?? 0, 0, s[1] ?? 0, s[2] ?? 0, 0, s[3] ?? 0];
            const x1 = x + v[0]!;
            const y1 = y + v[1]!;
            const x2 = x1 + v[2]!;
            const y2 = y1 + v[3]!;
            x = x2 + v[4]!;
            y = y2 + v[5]!;
            pen.curveTo(x1, y1, x2, y2, x, y);
            s.length = 0;
            break;
          }
          case 10: {
            const sub = subrs[s.pop() ?? -1];
            if (sub && exec(sub, level + 1)) return true;
            break;
          }
          case 11:
            return false;
          case 14:
            pen.close();
            return true;
          case 12: {
            const e = d[p++]!;
            if (e === 7) {
              // sbw
              x = ox + (s[0] ?? 0);
              y = oy + (s[1] ?? 0);
              s.length = 0;
            } else if (e === 6) {
              // seac
              const [asb = 0, adx = 0, ady = 0, bchar = 0, achar = 0] = s;
              s.length = 0;
              pen.close();
              if (depth === 0) {
                const base = byName.get(STANDARD_NAMES.get(bchar) ?? "");
                const accent = byName.get(STANDARD_NAMES.get(achar) ?? "");
                if (base !== undefined) draw(base, pen, 0, 0, 1);
                if (accent !== undefined) draw(accent, pen, adx - asb, ady, 1);
              }
              return true;
            } else if (e === 12) {
              const b2 = s.pop() ?? 1;
              s.push((s.pop() ?? 0) / (b2 || 1));
            } else if (e === 16) {
              // callothersubr: flex (0-2), hint replacement (3), others pass their arguments back.
              const n = s.pop() ?? 0;
              const k = s.pop() ?? 0;
              const args = s.splice(Math.max(0, s.length - k), k);
              if (n === 1) {
                flex = [];
              } else if (n === 0 && flex) {
                const pts = flex;
                flex = null;
                if (pts.length >= 7) {
                  const q = pts.slice(-6);
                  pen.curveTo(q[0]![0], q[0]![1], q[1]![0], q[1]![1], q[2]![0], q[2]![1]);
                  pen.curveTo(q[3]![0], q[3]![1], q[4]![0], q[4]![1], q[5]![0], q[5]![1]);
                  x = q[5]![0];
                  y = q[5]![1];
                }
                ps.push(y - oy, x - ox);
              } else if (n !== 2) {
                // Hint replacement (3) and the rest: hand the arguments back to the following pops.
                for (let i = args.length - 1; i >= 0; i--) ps.push(args[i]!);
              }
            } else if (e === 17) {
              s.push(ps.pop() ?? 0);
            } else if (e === 33) {
              x = ox + (s[0] ?? 0);
              y = oy + (s[1] ?? 0);
              s.length = 0;
            } else {
              s.length = 0;
            }
            break;
          }
          default:
            s.length = 0;
        }
      }
      return false;
    };
    exec(cs, 0);
  };

  return {
    names,
    glyph(gid) {
      if (gid < 0 || gid >= charstrings.length) return null;
      const pen = new CubicPen(scaled);
      draw(gid, pen, 0, 0, 0);
      return pen.finish();
    },
    fontName: clear.match(/\/FontName\s*\/(\S+)/)?.[1] ?? null,
    familyName: str("FamilyName"),
    fullName: str("FullName"),
    weight: str("Weight"),
    italicAngle: num("ItalicAngle") ?? 0,
    fixedPitch: /\/isFixedPitch\s+true/.test(clear),
    underlinePosition: num("UnderlinePosition"),
    underlineThickness: num("UnderlineThickness"),
  };
}
