import type { ColorSpace } from "mupdf";

const hex2 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0");

/** RGB components in 0..1 to "RRGGBB". */
export function rgbHex(rgb: number[]): string {
  const [r = 0, g = 0, b = 0] = rgb;
  return (hex2(r) + hex2(g) + hex2(b)).toUpperCase();
}

/** Converts a device colour to "RRGGBB". Lab and ICC spaces are approximated by component count. */
export function colorHex(colorspace: ColorSpace | null, color: number[]): string {
  const n = color.length;
  if (!colorspace || n === 0) return "000000";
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
