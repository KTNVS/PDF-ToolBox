import { PDFDocument } from "@cantoo/pdf-lib";
import type * as MuPdfNamespace from "mupdf";
import { getMuPdf } from "./mupdfEditor";
import { formatPageList } from "./pageRange";

export interface DownloadOptions {
  /** Re-save through mupdf to drop duplicate objects and compress streams. */
  optimise: boolean;
  /** Clear title, author, subject, keywords, creator and producer. */
  removeMetadata: boolean;
  /** Render every page to a JPEG and rebuild the PDF from the images. */
  flatten: boolean;
  /** Resolution for flattened pages. */
  dpi: 150 | 300;
}

export const DEFAULT_DOWNLOAD_OPTIONS: DownloadOptions = {
  optimise: true,
  removeMetadata: false,
  flatten: false,
  dpi: 150,
};

export interface DownloadProgress {
  done: number;
  total: number;
}

export interface DownloadRequest {
  file: File;
  name: string;
  pageCount: number;
  /** 1-based page numbers, in output order. */
  pages: number[];
  options: DownloadOptions;
  onProgress?: (progress: DownloadProgress) => void;
  signal?: AbortSignal;
}

const JPEG_QUALITY = 85;

function isAllPages(pages: number[], pageCount: number): boolean {
  return pages.length === pageCount && pages.every((page, i) => page === i + 1);
}

export function downloadFilename(
  name: string,
  pages: number[],
  pageCount: number,
  extension = "pdf"
): string {
  const base = name.replace(/\.pdf$/i, "").replace(/[\\/:*?"<>|]/g, "_");
  const suffix = isAllPages(pages, pageCount)
    ? ""
    : ` (p. ${formatPageList(pages)})`;
  return `${base}${suffix}.${extension}`;
}

async function checkpoint(request: DownloadRequest, done: number) {
  if (request.signal?.aborted) {
    throw new DOMException("Download cancelled", "AbortError");
  }
  request.onProgress?.({ done, total: request.pages.length });
  // Let React paint progress before the next blocking step.
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** True when the request would only reproduce the original file. */
export function isPlainDownload(request: DownloadRequest): boolean {
  const { optimise, removeMetadata, flatten } = request.options;
  return (
    !optimise &&
    !removeMetadata &&
    !flatten &&
    isAllPages(request.pages, request.pageCount)
  );
}

export async function buildPdfDownload(request: DownloadRequest): Promise<Blob> {
  if (request.pages.length === 0) {
    throw new Error("No pages selected");
  }
  if (isPlainDownload(request)) {
    return request.file;
  }

  const { optimise, removeMetadata, flatten, dpi } = request.options;
  const source = await PDFDocument.load(await request.file.arrayBuffer());
  const output = await PDFDocument.create({ updateMetadata: !removeMetadata });

  if (flatten) {
    const mupdf = await getMuPdf();
    const doc = mupdf.Document.openDocument(
      new Uint8Array(await request.file.arrayBuffer()),
      "application/pdf"
    );
    try {
      for (const [i, pageNumber] of request.pages.entries()) {
        await checkpoint(request, i);
        const page = doc.loadPage(pageNumber - 1);
        let pixmap: MuPdfNamespace.Pixmap | null = null;
        try {
          const [x0, y0, x1, y1] = page.getBounds();
          const scale = dpi / 72;
          pixmap = page.toPixmap(
            mupdf.Matrix.scale(scale, scale),
            mupdf.ColorSpace.DeviceRGB,
            false
          );
          const image = await output.embedJpg(
            new Uint8Array(pixmap.asJPEG(JPEG_QUALITY))
          );
          const width = x1 - x0;
          const height = y1 - y0;
          output
            .addPage([width, height])
            .drawImage(image, { x: 0, y: 0, width, height });
        } finally {
          pixmap?.destroy();
          page.destroy();
        }
      }
    } finally {
      doc.destroy();
    }
  } else {
    await checkpoint(request, 0);
    const copied = await output.copyPages(
      source,
      request.pages.map((page) => page - 1)
    );
    copied.forEach((page) => output.addPage(page));
  }

  if (removeMetadata) {
    output.setTitle("");
    output.setAuthor("");
    output.setSubject("");
    output.setKeywords([]);
    output.setCreator("");
    output.setProducer("");
  } else {
    const title = source.getTitle();
    const author = source.getAuthor();
    const subject = source.getSubject();
    const keywords = source.getKeywords();
    if (title) output.setTitle(title);
    if (author) output.setAuthor(author);
    if (subject) output.setSubject(subject);
    if (keywords) {
      output.setKeywords(keywords.split(/\s*[,;]\s*|\s+/).filter(Boolean));
    }
  }

  await checkpoint(request, request.pages.length);
  let bytes: Uint8Array = await output.save();

  if (optimise) {
    const mupdf = await getMuPdf();
    const doc = mupdf.Document.openDocument(bytes, "application/pdf");
    const pdfDoc = doc.asPDF();
    if (pdfDoc) {
      let buffer: MuPdfNamespace.Buffer | null = null;
      try {
        buffer = pdfDoc.saveToBuffer("garbage=deduplicate,compress");
        const optimised = new Uint8Array(buffer.asUint8Array());
        // Only keep it if it actually helped.
        if (optimised.length < bytes.length) {
          bytes = optimised;
        }
      } finally {
        buffer?.destroy();
        pdfDoc.destroy();
      }
    } else {
      doc.destroy();
    }
  }

  return new Blob([new Uint8Array(bytes)], { type: "application/pdf" });
}
