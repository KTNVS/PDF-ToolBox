import { strToU8, zipSync } from "fflate";
import type { WordDocument } from "./doc.ts";
import { writeDocx } from "./docx/writer.ts";
import { documentJson } from "./json/writer.ts";
import { printSlideDeck, printWordDocument, renderPageImages } from "./export/print.ts";
import { PdfSource } from "./extract/document.ts";
import { loadMuPdf } from "./extract/mupdfLoader.ts";
import { layoutDocument } from "./layout/document.ts";
import { writeMarkdown } from "./markdown/writer.ts";
import { EXPORT_MIME } from "./mime.ts";
import { writeOdt } from "./odt/writer.ts";
import { buildSlideDeck } from "./slides/build.ts";
import { writeOdp } from "./slides/odp.ts";
import { writePptx } from "./slides/pptx.ts";
import { writeText } from "./text/writer.ts";

export interface ConvertOptions {
  /** 0-based page indices to convert, in output order. Defaults to all pages. */
  pages?: number[];
  /** Called as work progresses; `done` reaches `total` when layout is finished. */
  onProgress?: (done: number, total: number) => void;
  /** An AbortSignal (typed structurally so the package needs no DOM types). */
  signal?: { throwIfAborted(): void };
  /** Copy the PDF's title, author, subject and keywords into the DOCX. Default true. */
  includeMetadata?: boolean;
  /**
   * Embed the PDF's own fonts (rebuilt as TrueType subsets) where Word has no such font, so text
   * looks as in the PDF. Fonts whose licence forbids editable embedding are left out. Default true.
   */
  embedFonts?: boolean;
  /**
   * Take headings, lists, paragraphs and figure text from the PDF's structure tags where it has
   * them (Tagged PDF), instead of inferring them from the layout. Default true.
   */
  tags?: boolean;
}

export interface ConvertResult {
  /** The .docx file bytes. */
  docx: Uint8Array;
  pageCount: number;
}

export { DOCX_MIME, EXPORT_MIME } from "./mime.ts";

function pageIndices(src: PdfSource, pages: number[] | undefined): number[] {
  const total = src.pageCount;
  const indices = pages ?? Array.from({ length: total }, (_, i) => i);
  for (const i of indices) {
    if (!Number.isInteger(i) || i < 0 || i >= total) throw new RangeError(`Page index ${i} is out of range (0-${total - 1})`);
  }
  return indices;
}

const NO_PROPERTIES: WordDocument["properties"] = { title: null, author: null, subject: null, keywords: null };

/**
 * Converts a PDF to an editable DOCX.
 * Runs in browsers, workers and Node: it uses no DOM APIs.
 */
export async function convertPdfToDocx(pdf: Uint8Array | ArrayBuffer, options: ConvertOptions = {}): Promise<ConvertResult> {
  const mupdf = await loadMuPdf();
  const src = new PdfSource(mupdf, pdf instanceof Uint8Array ? pdf : new Uint8Array(pdf), { embedFonts: options.embedFonts, tags: options.tags });
  try {
    const indices = pageIndices(src, options.pages);
    const doc = layoutDocument(mupdf, src, indices, options);
    if (options.includeMetadata === false) doc.properties = NO_PROPERTIES;
    return { docx: writeDocx(doc), pageCount: indices.length };
  } finally {
    src.close();
  }
}

export type ExportFormat = "docx" | "odt" | "md" | "pptx" | "odp" | "txt" | "json" | "images";

export type ImageFormat = "png" | "jpeg" | "webp" | "svg";

export interface ExportOptions extends ConvertOptions {
  format: ExportFormat;
  /**
   * "editable": text, tables and drawings rebuilt as the format's own content (an approximation).
   * "print": every page as an image, exactly as it looks, but not editable.
   */
  mode?: "editable" | "print";
  /** Resolution of page images (print mode and the images export). Default 150. */
  dpi?: number;
  /**
   * The images export: one file per page, in a zip. `quality` (1-100, default 90) applies to JPEG
   * and WebP; `dpi` to every type but SVG, which is vector (its text drawn as shapes). mupdf writes
   * PNG, JPEG and SVG; WebP needs `encode`, which turns a PNG into the type at a quality (a browser
   * canvas can).
   */
  image?: {
    format: ImageFormat;
    quality?: number;
    encode?: (png: Uint8Array, mime: string, quality: number) => Promise<Uint8Array>;
  };
}

export interface ExportResult {
  data: Uint8Array;
  mime: string;
  /** File extension without the dot: the format's own, or "zip" for Markdown with images. */
  extension: string;
  pageCount: number;
}

/**
 * Converts a PDF to Word, OpenDocument text, Markdown, PowerPoint or OpenDocument presentation,
 * either editable or as page images. Runs in browsers, workers and Node.
 */
export async function exportPdf(pdf: Uint8Array | ArrayBuffer, options: ExportOptions): Promise<ExportResult> {
  const mupdf = await loadMuPdf();
  // Text, JSON and images have no print mode.
  const print = options.mode === "print" && ["docx", "odt", "pptx", "odp"].includes(options.format);
  // Page images need no font programs.
  // Font programs only matter where text keeps its look.
  const fontless = print || ["md", "txt", "json", "images"].includes(options.format);
  const src = new PdfSource(mupdf, pdf instanceof Uint8Array ? pdf : new Uint8Array(pdf), { embedFonts: fontless ? false : options.embedFonts, tags: options.tags });
  try {
    const indices = pageIndices(src, options.pages);
    const meta = src.meta();
    const properties = options.includeMetadata === false ? NO_PROPERTIES : { title: meta.title, author: meta.author, subject: meta.subject, keywords: meta.keywords };
    const slides = options.format === "pptx" || options.format === "odp";
    const result = (data: Uint8Array, extension: string): ExportResult => ({ data, mime: EXPORT_MIME[extension]!, extension, pageCount: indices.length });

    if (options.format === "images") {
      const format = options.image?.format ?? "png";
      const ext = format === "jpeg" ? "jpg" : format;
      const digits = String(Math.max(...indices) + 1).length;
      const files: Record<string, Uint8Array> = {};
      for (const [k, i] of indices.entries()) {
        options.signal?.throwIfAborted();
        const quality = options.image?.quality ?? 90;
        let data: Uint8Array;
        if (format === "svg") data = src.renderPageSvg(i);
        else if (format === "webp") {
          if (!options.image?.encode) throw new Error("WebP export needs an image encoder");
          data = await options.image.encode(src.renderPageImage(i, options.dpi ?? 150, "png"), EXPORT_MIME.webp!, quality);
        } else data = src.renderPageImage(i, options.dpi ?? 150, format, quality);
        files[`page-${String(i + 1).padStart(digits, "0")}.${ext}`] = data;
        options.onProgress?.(k + 1, indices.length);
      }
      // Always a zip, even for one page. PNG, JPEG and WebP are compressed already; SVG is text.
      return result(zipSync(files, { level: format === "svg" ? 6 : 0 }), "zip");
    }
    if (options.format === "json") return result(strToU8(documentJson(mupdf, src, indices, options, properties)), "json");

    if (slides) {
      let deck;
      if (print) {
        const images = renderPageImages(src, indices, options.dpi ?? 150, (done) => options.onProgress?.(done, indices.length), options.signal);
        deck = printSlideDeck(images, properties);
      } else {
        deck = buildSlideDeck(mupdf, src, indices, options);
        deck.properties = properties;
      }
      return options.format === "pptx" ? result(writePptx(deck), "pptx") : result(writeOdp(deck), "odp");
    }

    let doc: WordDocument;
    if (print) {
      const images = renderPageImages(src, indices, options.dpi ?? 150, (done) => options.onProgress?.(done, indices.length), options.signal);
      doc = printWordDocument(images, properties);
    } else {
      doc = layoutDocument(mupdf, src, indices, options);
      doc.properties = properties;
    }
    if (options.format === "docx") return result(writeDocx(doc), "docx");
    if (options.format === "odt") return result(writeOdt(doc), "odt");
    if (options.format === "txt") return result(strToU8(writeText(doc)), "txt");
    // Markdown: a plain .md, or a zip with its images.
    const md = writeMarkdown(doc);
    if (md.files.size === 0) return result(strToU8(md.markdown), "md");
    const files: Record<string, Uint8Array> = { "document.md": strToU8(md.markdown) };
    for (const [path, data] of md.files) files[path] = data;
    return result(zipSync(files, { level: 6 }), "zip");
  } finally {
    src.close();
  }
}

export type { WordDocument } from "./doc.ts";
