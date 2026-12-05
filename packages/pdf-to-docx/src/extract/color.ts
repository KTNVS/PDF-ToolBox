import type { Color, ColorSpace } from "mupdf";
import type { MuPdf } from "./mupdfLoader.ts";

const hex2 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0");

/** RGB components in 0..1 to "RRGGBB". */
export function rgbHex(rgb: number[]): string {
  const [r = 0, g = 0, b = 0] = rgb;
  return (hex2(r) + hex2(g) + hex2(b)).toUpperCase();
}

/**
 * Converts a device colour to "RRGGBB". Spot (Separation, DeviceN) and indexed colours go through
 * mupdf when it is given; Lab and ICC spaces are approximated by component count.
 */
export function colorHex(colorspace: ColorSpace | null, color: number[], mupdf?: MuPdf): string {
  const n = color.length;
  if (!colorspace || n === 0) return "000000";
  if (mupdf) {
    const type = colorspace.getType();
    if (type === "Separation" || type === "Indexed") {
      const hex = painted(mupdf, colorspace, color);
      if (hex) return hex;
    }
  }
  if (n === 1) {
    const v = colorspace.isSubtractive() ? 1 - color[0]! : color[0]!;
    return rgbHex([v, v, v]);
  }
  if (n === 4 || colorspace.isCMYK()) {
    const [c = 0, m = 0, y = 0, k = 0] = color;
    return rgbHex([(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)]);
  }
  if (colorspace.isLab() && n === 3) {
    return labToHex(color[0]!, color[1]!, color[2]!);
  }
  if (n >= 3) return rgbHex(color);
  // Two-component DeviceN: treat as tint of black.
  const v = 1 - Math.min(1, color[0]! + color[1]!);
  return rgbHex([v, v, v]);
}

const paintedCache = new Map<string, string>();

/** The colour mupdf paints (through the space's alternate or base), or null when it paints nothing. */
function painted(mupdf: MuPdf, cs: ColorSpace, color: number[]): string | null {
  const key = `${cs.pointer}|${cs.getName()}|${color.join(",")}`;
  let hex = paintedCache.get(key);
  // The binding passes 1, 3 or 4 components; mupdf reads as many as the space has.
  const passed = color.length === 2 ? [...color, 0] : color;
  if (hex === undefined && passed.length > 4) hex = "";
  if (hex === undefined) {
    hex = "";
    const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 1, 1], true);
    const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
    const path = new mupdf.Path();
    try {
      pix.clear();
      path.moveTo(-1, -1);
      path.lineTo(2, -1);
      path.lineTo(2, 2);
      path.lineTo(-1, 2);
      path.closePath();
      dev.fillPath(path, false, mupdf.Matrix.identity, cs, passed as Color, 1);
      dev.close();
      const [r = 0, g = 0, b = 0, a = 0] = pix.getPixels();
      if (a > 0) hex = rgbHex([r / a, g / a, b / a]);
    } catch {
      hex = "";
    } finally {
      dev.destroy();
      path.destroy();
      pix.destroy();
    }
    if (paintedCache.size > 4096) paintedCache.clear();
    paintedCache.set(key, hex);
  }
  return hex || null;
}

function labToHex(l: number, a: number, b: number): string {
  let y = (l + 16) / 116;
  let x = a / 500 + y;
  let z = y - b / 200;
  const f = (t: number) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  x = 0.95047 * f(x);
  y = f(y);
  z = 1.08883 * f(z);
  const lin = [x * 3.2406 + y * -1.5372 + z * -0.4986, x * -0.9689 + y * 1.8758 + z * 0.0415, x * 0.0557 + y * -0.204 + z * 1.057];
  return rgbHex(lin.map((c) => (c > 0.0031308 ? 1.055 * c ** (1 / 2.4) - 0.055 : 12.92 * c)));
}
