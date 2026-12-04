import type { GraphicItem, LinkItem, PathItem } from "../model.ts";
import type { Box, Rule } from "./graphics.ts";
import { height, overlap1, width } from "./geom.ts";
import type { Line } from "./lines.ts";

/**
 * Turns horizontal rules that sit under or through text into underline / strike-through,
 * and small filled boxes behind text into run shading. Returns the graphics it used.
 */
export function applyDecorations(lines: Line[], rules: Rule[], boxes: Box[]): Set<PathItem> {
  const used = new Set<PathItem>();
  for (const rule of rules) {
    if (rule.orient !== "h") continue;
    for (const line of lines) {
      const size = line.size;
      if (rule.thickness > Math.max(1.6, size * 0.12)) continue;
      const dy = rule.pos - line.baseline;
      const under = dy >= -0.06 * size && dy <= 0.42 * size;
      const through = dy <= -0.15 * size && dy >= -0.5 * size;
      if (!under && !through) continue;
      // The rule must lie within the text's horizontal extent (not a long separator).
      const covered = line.chars.filter((c) => c.c.trim() && (c.x0 + c.x1) / 2 >= rule.from - 0.5 && (c.x0 + c.x1) / 2 <= rule.to + 0.5);
      if (covered.length === 0) continue;
      const textFrom = Math.min(...covered.map((c) => c.x0));
      const textTo = Math.max(...covered.map((c) => c.x1));
      if (rule.from < textFrom - size * 0.8 || rule.to > textTo + size * 0.8) continue;
      // Underlines run under continuous text, not across the wide gaps between table cells.
      const ink = covered.sort((a, b) => a.x0 - b.x0);
      let gapped = false;
      for (let k = 1; k < ink.length; k++) if (ink[k]!.x0 - ink[k - 1]!.x1 > size * 1.2) gapped = true;
      if (gapped) continue;
      for (const c of line.chars) {
        const mid = (c.x0 + c.x1) / 2;
        if (mid >= rule.from - 0.5 && mid <= rule.to + 0.5) {
          if (under) c.underline = true;
          else c.strike = true;
        }
      }
      for (const s of rule.sources) used.add(s);
    }
  }
  for (const box of boxes) {
    if (box.stroke || box.alpha < 0.5 || box.color === "FFFFFF") continue;
    for (const line of lines) {
      const size = line.size;
      const h = height(box.rect);
      if (h < size * 0.6 || h > size * 2.2) continue;
      if (overlap1(box.rect[1], box.rect[3], line.bbox[1], line.bbox[3]) < 0.6 * (line.bbox[3] - line.bbox[1])) continue;
      const inside = line.chars.filter((c) => (c.x0 + c.x1) / 2 >= box.rect[0] && (c.x0 + c.x1) / 2 <= box.rect[2]);
      if (inside.length === 0) continue;
      const textW = Math.max(...inside.map((c) => c.x1)) - Math.min(...inside.map((c) => c.x0));
      if (width(box.rect) > textW + size * 2) continue;
      for (const c of inside) c.shading = box.color;
      used.add(box.source);
    }
  }
  return used;
}

export function applyLinks(lines: Line[], links: LinkItem[]): void {
  for (const link of links) {
    for (const line of lines) {
      if (overlap1(link.bbox[1], link.bbox[3], line.bbox[1], line.bbox[3]) < 0.4 * (line.bbox[3] - line.bbox[1])) continue;
      for (const c of line.chars) {
        const mx = (c.x0 + c.x1) / 2;
        if (mx >= link.bbox[0] && mx <= link.bbox[2]) c.link = link;
      }
    }
  }
}

/**
 * Small discs and squares drawn just left of a line (how browsers and some typesetters draw list
 * bullets) become bullet characters at the start of that line. Returns the paths used.
 */
export function vectorBullets(lines: Line[], graphics: GraphicItem[]): Set<PathItem> {
  const used = new Set<PathItem>();
  for (const g of graphics) {
    if (g.kind !== "path" || g.complex) continue;
    const w = g.bbox[2] - g.bbox[0];
    const h = g.bbox[3] - g.bbox[1];
    if (w < 1 || h < 1 || Math.abs(w - h) > Math.max(w, h) * 0.35) continue;
    for (const line of lines) {
      const first = line.chars.find((c) => c.c.trim());
      if (!first) continue;
      const size = first.size;
      if (w > size * 0.6 || w < size * 0.15) continue;
      const gap = first.x0 - g.bbox[2];
      if (gap < 0.5 || gap > size * 3) continue;
      // Centred on the x-height of the line.
      const midY = (g.bbox[1] + g.bbox[3]) / 2;
      if (midY < line.baseline - size * 0.75 || midY > line.baseline) continue;
      // Nothing else to its left on this line.
      if (line.chars.some((c) => c.c.trim() && c.x1 <= g.bbox[0] + 0.5)) continue;
      const curved = g.segs.some((s) => s.op === "C");
      const filled = !!g.fill;
      const c = curved ? (filled ? "•" : "◦") : filled ? "▪" : "▫";
      const color = g.fill?.color ?? g.stroke?.color ?? first.color;
      line.chars.unshift({ ...first, c, x0: g.bbox[0], x1: g.bbox[2], ox: g.bbox[0], oy: line.baseline, color, underline: false, strike: false, shading: null, link: null }, { ...first, c: " ", x0: g.bbox[2], x1: first.x0, ox: g.bbox[2], oy: line.baseline, underline: false, strike: false, shading: null, link: null });
      line.bbox = [Math.min(line.bbox[0], g.bbox[0]), line.bbox[1], line.bbox[2], line.bbox[3]];
      used.add(g);
      break;
    }
  }
  return used;
}
