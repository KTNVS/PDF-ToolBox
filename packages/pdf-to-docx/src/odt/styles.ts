/** Units and automatic-style bookkeeping for the ODF writer. */

const fin = (v: number): number => (Number.isFinite(v) ? v : 0);

/** A length in points, as ODF wants it ("12.5pt"). */
export const pt = (v: number): string => `${Math.round(fin(v) * 1000) / 1000}pt`;

/** A colour attribute value ("#1a2b3c"). */
export const color = (hex: string): string => `#${hex.toLowerCase()}`;

/** A percentage ("58%"). */
export const pct = (v: number): string => `${Math.round(fin(v) * 10) / 10}%`;

/**
 * Automatic styles of one part (content.xml or styles.xml). Identical styles are written once;
 * each part has its own name prefix so names never clash between the two.
 */
export class StyleSet {
  private readonly byKey = new Map<string, string>();
  private readonly counters = new Map<string, number>();
  private readonly items: string[] = [];
  private readonly prefix: string;

  constructor(prefix: string) {
    this.prefix = prefix;
  }

  private name(letter: string): string {
    const n = (this.counters.get(letter) ?? 0) + 1;
    this.counters.set(letter, n);
    return `${this.prefix}${letter}${n}`;
  }

  /** A style:style of `family`; `attrs` are extra attributes, `body` its property elements. */
  style(family: string, letter: string, attrs: string, body: string): string {
    const key = `${family}|${attrs}|${body}`;
    let name = this.byKey.get(key);
    if (!name) {
      name = this.name(letter);
      this.byKey.set(key, name);
      this.items.push(`<style:style style:name="${name}" style:family="${family}"${attrs}>${body}</style:style>`);
    }
    return name;
  }

  /** Any other automatic style element (list styles), built from its name. */
  raw(key: string, letter: string, build: (name: string) => string): string {
    const k = `raw|${key}`;
    let name = this.byKey.get(k);
    if (!name) {
      name = this.name(letter);
      this.byKey.set(k, name);
      this.items.push(build(name));
    }
    return name;
  }

  xml(): string {
    return this.items.join("");
  }
}
