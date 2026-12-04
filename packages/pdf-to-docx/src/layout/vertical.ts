import { mapFont } from "./fonts.ts";
import type { Line } from "./lines.ts";

/**
 * Vertical placement model for exact line spacing.
 * Word and LibreOffice put the baseline of an exactly spaced line `descent` above the bottom
 * of the line box, so a line box of height L whose baseline is at b spans [b - L + d, b + d].
 */
export function lineDescent(line: Line): number {
  const counts = new Map<number, number>();
  for (const c of line.chars) {
    if (!c.c.trim() || Math.abs(c.size - line.size) > 0.2) continue;
    const d = mapFont(c.font).descent;
    counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  let best = 0.22;
  let n = -1;
  for (const [d, k] of counts) if (k > n) [best, n] = [d, k];
  return best * line.size;
}

export function boxTop(line: Line, lineHeight: number): number {
  return line.baseline - lineHeight + lineDescent(line);
}

export function boxBottom(line: Line): number {
  return line.baseline + lineDescent(line);
}
