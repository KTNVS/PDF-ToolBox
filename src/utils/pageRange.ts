export type PageRangeResult =
  | { ok: true; pages: number[] }
  | { ok: false; error: string };

/**
 * Parses a 1-based page spec such as "1-3, 5, 8-" against a page count.
 * Open-ended ranges ("8-", "-3") run to the last / from the first page.
 * Pages keep the order they're written in; duplicates are dropped.
 */
export function parsePageRange(spec: string, pageCount: number): PageRangeResult {
  const parts = spec
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    return { ok: false, error: "Enter at least one page" };
  }

  const seen = new Set<number>();
  const pages: number[] = [];

  for (const part of parts) {
    const match = /^(\d*)\s*(?:-\s*(\d*))?$/.exec(part);
    if (!match || (match[1] === "" && match[2] === undefined)) {
      return { ok: false, error: `"${part}" isn't a page or range` };
    }

    const isRange = match[2] !== undefined;
    const start = match[1] === "" ? 1 : Number(match[1]);
    const end = isRange ? (match[2] === "" ? pageCount : Number(match[2])) : start;

    if (start < 1 || end < 1 || start > pageCount || end > pageCount) {
      return { ok: false, error: `This PDF has ${pageCount} pages` };
    }
    if (start > end) {
      return { ok: false, error: `"${part}" runs backwards` };
    }

    for (let page = start; page <= end; page += 1) {
      if (!seen.has(page)) {
        seen.add(page);
        pages.push(page);
      }
    }
  }

  return { ok: true, pages };
}

/** Compact label for a page list, e.g. [1,2,3,5] -> "1-3, 5". */
export function formatPageList(pages: number[]): string {
  const parts: string[] = [];
  let i = 0;
  while (i < pages.length) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) {
      j += 1;
    }
    parts.push(i === j ? `${pages[i]}` : `${pages[i]}-${pages[j]}`);
    i = j + 1;
  }
  return parts.join(", ");
}
