import { writeDocx } from "./docx/writer.ts";
import { PdfSource } from "./extract/document.ts";
import { loadMuPdf } from "./extract/mupdfLoader.ts";
import { layoutDocument } from "./layout/document.ts";

export interface ConvertOptions {
  /** 0-based page indices to convert, in output order. Defaults to all pages. */
  pages?: number[];
  /** Called as work progresses; `done` reaches `total` when layout is finished. */
  onProgress?: (done: number, total: number) => void;
  /** An AbortSignal (typed structurally so the package needs no DOM types). */
  signal?: { throwIfAborted(): void };
  /** Copy the PDF's title, author, subject and keywords into the DOCX. Default true. */
  includeMetadata?: boolean;
}

export interface ConvertResult {
  /** The .docx file bytes. */
  docx: Uint8Array;
  pageCount: number;
}

export { DOCX_MIME } from "./mime.ts";

/**
 * Converts a PDF to an editable DOCX.
 * Runs in browsers, workers and Node: it uses no DOM APIs.
 */
export async function convertPdfToDocx(pdf: Uint8Array | ArrayBuffer, options: ConvertOptions = {}): Promise<ConvertResult> {
  const mupdf = await loadMuPdf();
  const src = new PdfSource(mupdf, pdf instanceof Uint8Array ? pdf : new Uint8Array(pdf));
  try {
    const total = src.pageCount;
    const indices = options.pages ?? Array.from({ length: total }, (_, i) => i);
    for (const i of indices) {
      if (!Number.isInteger(i) || i < 0 || i >= total) throw new RangeError(`Page index ${i} is out of range (0-${total - 1})`);
    }
    const doc = layoutDocument(mupdf, src, indices, options);
    if (options.includeMetadata === false) doc.properties = { title: null, author: null, subject: null, keywords: null };
    return { docx: writeDocx(doc), pageCount: indices.length };
  } finally {
    src.close();
  }
}

export type { WordDocument } from "./doc.ts";
