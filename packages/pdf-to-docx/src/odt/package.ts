import { strToU8, zipSync, type Zippable } from "fflate";
import type { EmbeddedFontFile, Footnote, ImageAsset, ListDef } from "../doc.ts";
import type { Numbering } from "../slides/common.ts";
import type { StyleSet } from "./styles.ts";

export interface Defaults {
  font: string;
  size: number;
  color: string;
}

/** Natural size of an image in points, as readers compute it (pixels at the stored or 96 dpi). */
export function imageSize(image: ImageAsset): { width: number; height: number } | null {
  const b = image.data;
  const u32 = (i: number) => ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0;
  const u16 = (i: number) => (b[i]! << 8) | b[i + 1]!;
  if (image.mime === "image/png" && b.length > 24 && b[1] === 0x50 && b[2] === 0x4e) {
    const w = u32(16);
    const h = u32(20);
    let dpiX = 96;
    let dpiY = 96;
    for (let p = 8; p + 8 <= b.length; ) {
      const len = u32(p);
      const type = String.fromCharCode(b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!);
      if (type === "pHYs" && b[p + 16] === 1) {
        dpiX = u32(p + 8) * 0.0254 || 96;
        dpiY = u32(p + 12) * 0.0254 || 96;
      }
      if (type === "IDAT" || type === "IEND") break;
      p += 12 + len;
    }
    return { width: (w / dpiX) * 72, height: (h / dpiY) * 72 };
  }
  if (image.mime === "image/jpeg" && b[0] === 0xff && b[1] === 0xd8) {
    let dpiX = 96;
    let dpiY = 96;
    for (let p = 2; p + 9 < b.length; ) {
      if (b[p] !== 0xff) return null;
      const marker = b[p + 1]!;
      const len = u16(p + 2);
      if (marker === 0xe0 && b[p + 4] === 0x4a && b[p + 5] === 0x46) {
        const units = b[p + 11];
        const x = u16(p + 12);
        const y = u16(p + 14);
        if (units === 1 && x && y) [dpiX, dpiY] = [x, y];
        else if (units === 2 && x && y) [dpiX, dpiY] = [x * 2.54, y * 2.54];
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const h = u16(p + 5);
        const w = u16(p + 7);
        return { width: (w / dpiX) * 72, height: (h / dpiY) * 72 };
      }
      p += 2 + len;
    }
  }
  return null;
}

/** A dash pattern as an ODF named stroke-dash style. */
export interface Dash {
  /** Lengths: percent of the line width when `relative`, else points. */
  dots1: number;
  dots1Length: number;
  dots2: number;
  dots2Length: number;
  distance: number;
  relative: boolean;
}

/** Resources shared by every part of the package: pictures, formula objects, fonts, dashes. */
export class OdtPackage {
  readonly pictures = new Map<string, { path: string; data: Uint8Array; mime: string }>();
  readonly objects: { dir: string; content: string; settings: string }[] = [];
  /** Font families used, with their generic class and pitch. */
  readonly fonts = new Map<string, { generic: "roman" | "swiss" | "modern" | "system"; fixed: boolean }>();
  readonly dashes = new Map<string, { name: string; dash: Dash }>();
  /** Embedded font programs (Fonts/...). */
  readonly fontFiles: { path: string; data: Uint8Array }[] = [];
  /** The last list written for each numbering definition (to continue its numbering). */
  readonly listIds = new Map<number, string>();
  private counters = new Map<string, number>();

  next(kind: string): number {
    const n = (this.counters.get(kind) ?? 0) + 1;
    this.counters.set(kind, n);
    return n;
  }

  picture(image: ImageAsset): string {
    const found = this.pictures.get(image.key);
    if (found) return found.path;
    const ext = image.mime === "image/jpeg" ? "jpg" : "png";
    const path = `Pictures/image${this.pictures.size + 1}.${ext}`;
    this.pictures.set(image.key, { path, data: image.data, mime: image.mime });
    return path;
  }

  font(family: string): string {
    if (!this.fonts.has(family)) {
      const mono = /courier|consol|mono|typewriter|lucida console/i.test(family);
      const serif = /times|roman|serif|georgia|garamond|cambria|book|palat|century|constantia|minion|caslon|baskerville|sitka/i.test(family) && !/sans/i.test(family);
      this.fonts.set(family, { generic: mono ? "modern" : serif ? "roman" : "swiss", fixed: mono });
    }
    return family;
  }

  dash(dash: Dash): string {
    const key = JSON.stringify(dash);
    let entry = this.dashes.get(key);
    if (!entry) {
      entry = { name: `Dash_${this.dashes.size + 1}`, dash };
      this.dashes.set(key, entry);
    }
    return entry.name;
  }
}

/** Where content is being written: the part's styles and what the content may contain. */
export interface OdtContext {
  pkg: OdtPackage;
  styles: StyleSet;
  d: Defaults;
  lists: Map<number, ListDef>;
  /** Indents of each list level ("numId|level"), from its first paragraph. */
  listIndents: Map<string, { left: number; first: number }>;
  /** Footnotes by id; null where notes can't appear (headers, notes, text in shapes). */
  notes: Map<number, Footnote> | null;
  /** Text inside a drawing shape: no frames, tables or lists can go there. */
  inShape: boolean;
  /**
   * Writing a presentation: its text boxes hold lists, numbered through the deck (Impress restarts
   * them in every box), and links to a page go to its slide.
   */
  slides?: { numbering: Numbering; slideFor: (anchor: string) => string | null };
}

// ---------------------------------------------------------------------------------------------
// Package parts shared by the text and presentation writers

export const ODF_VERSION = "1.3";

/** Namespace declarations for content.xml and styles.xml. */
export const ODF_NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"' +
  ' xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"' +
  ' xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"' +
  ' xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0"' +
  ' xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"' +
  ' xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:math="http://www.w3.org/1998/Math/MathML"' +
  ' xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"';

export const XML_DECL = '<?xml version="1.0" encoding="UTF-8"?>\n';

const escAttr = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    // Lone surrogates are not allowed in XML either.
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");

/** The PDF's own font programs, by family, stored once each under Fonts/. */
export function embedFonts(pkg: OdtPackage, fonts: EmbeddedFontFile[]): Map<string, string[]> {
  const byFamily = new Map<string, string[]>();
  for (const f of fonts) {
    const base = f.family.replace(/[^\w-]+/g, "_") || "font";
    const path = `Fonts/${base}${f.bold ? "-Bold" : ""}${f.italic ? "-Italic" : ""}-${pkg.next("fontfile")}.ttf`;
    pkg.fontFiles.push({ path, data: f.data });
    let list = byFamily.get(f.family);
    if (!list) byFamily.set(f.family, (list = []));
    list.push(path);
  }
  return byFamily;
}

/** office:font-face-decls for every family used; embedded ones point at their files. */
export function fontDeclsXml(pkg: OdtPackage, embedded: Map<string, string[]>): string {
  let x = "<office:font-face-decls>";
  for (const [family, info] of pkg.fonts) {
    const name = escAttr(family);
    const quoted = /[\s,]/.test(family) ? `'${name}'` : name;
    const files = embedded.get(family) ?? [];
    const src = files.length
      ? `<svg:font-face-src>${files.map((p) => `<svg:font-face-uri xlink:href="${escAttr(p)}" xlink:type="simple"><svg:font-face-format svg:string="truetype"/></svg:font-face-uri>`).join("")}</svg:font-face-src>`
      : "";
    const charset = /^(Symbol|Wingdings( 2| 3)?|Webdings|Marlett|MT Extra)$/i.test(family) ? ' style:font-charset="x-symbol"' : "";
    x += `<style:font-face style:name="${name}" svg:font-family="${quoted}" style:font-family-generic="${info.generic}" style:font-pitch="${info.fixed ? "fixed" : "variable"}"${charset}${src ? `>${src}</style:font-face>` : "/>"}`;
  }
  return x + "</office:font-face-decls>";
}

/** meta.xml with the document's properties. */
export function metaXml(props: { title: string | null; author: string | null; subject: string | null; keywords: string | null }): string {
  const now = new Date().toISOString().replace(/\.\d+Z$/, "");
  const el = (tag: string, v: string | null) => (v ? `<${tag}>${escAttr(v)}</${tag}>` : "");
  return (
    XML_DECL +
    `<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" office:version="${ODF_VERSION}"><office:meta>` +
    "<meta:generator>PDF ToolBox</meta:generator>" +
    el("dc:title", props.title) +
    el("dc:subject", props.subject) +
    el("meta:initial-creator", props.author) +
    el("dc:creator", props.author) +
    (props.keywords ?? "")
      .split(/[,;]/)
      .map((k) => k.trim())
      .filter(Boolean)
      .map((k) => el("meta:keyword", k))
      .join("") +
    `<meta:creation-date>${now}</meta:creation-date><dc:date>${now}</dc:date>` +
    "</office:meta></office:document-meta>"
  );
}

/** Zips an OpenDocument package: mimetype first and stored, then the parts, pictures, fonts and objects. */
export function zipOdf(mime: string, pkg: OdtPackage, parts: Record<string, string>): Uint8Array {
  const entries: [string, string][] = [["/", mime]];
  const files: Zippable = { mimetype: [strToU8(mime), { level: 0 }] };
  for (const [path, xml] of Object.entries(parts)) {
    files[path] = strToU8(xml);
    entries.push([path, "text/xml"]);
  }
  for (const p of pkg.pictures.values()) {
    files[p.path] = [p.data, { level: 0 }];
    entries.push([p.path, p.mime]);
  }
  for (const f of pkg.fontFiles) {
    files[f.path] = f.data;
    entries.push([f.path, "application/x-font-ttf"]);
  }
  for (const o of pkg.objects) {
    files[`${o.dir}/content.xml`] = strToU8(o.content);
    files[`${o.dir}/settings.xml`] = strToU8(o.settings);
    entries.push([`${o.dir}/`, "application/vnd.oasis.opendocument.formula"], [`${o.dir}/content.xml`, "text/xml"], [`${o.dir}/settings.xml`, "text/xml"]);
  }
  const manifest =
    XML_DECL +
    `<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="${ODF_VERSION}">` +
    entries
      .map(([path, type]) => `<manifest:file-entry manifest:full-path="${escAttr(path)}"${path === "/" || type.endsWith(".formula") ? ` manifest:version="${ODF_VERSION}"` : ""} manifest:media-type="${type}"/>`)
      .join("") +
    "</manifest:manifest>";
  files["META-INF/manifest.xml"] = strToU8(manifest);
  return zipSync(files, { level: 6 });
}

/** Named dash styles used by shapes (they live in styles.xml's office:styles). */
export function dashesXml(pkg: OdtPackage): string {
  let x = "";
  for (const { name, dash: d } of pkg.dashes.values()) {
    const len = (v: number) => (d.relative ? `${Math.round(v)}%` : `${Math.round(v * 1000) / 1000}pt`);
    x += `<draw:stroke-dash draw:name="${name}" draw:style="rect" draw:dots1="${d.dots1}" draw:dots1-length="${len(d.dots1Length)}"`;
    if (d.dots2 > 0) x += ` draw:dots2="${d.dots2}" draw:dots2-length="${len(d.dots2Length)}"`;
    x += ` draw:distance="${len(d.distance)}"/>`;
  }
  return x;
}
