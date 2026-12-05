import type { PdfWorkerRequest } from "../workers/pdfWorker";
import { runWorker } from "./exportDownload";
import { formatPageList } from "./pageRange";

export interface DownloadOptions {
  /** Re-save with duplicate objects merged and streams compressed. */
  optimise: boolean;
  /** Remove the document information and XMP metadata. */
  removeMetadata: boolean;
  /** Render every page to a JPEG and rebuild the PDF from the images. */
  flatten: boolean;
  /** Resolution for flattened pages. */
  dpi: 150 | 300;
}

export interface DownloadRequest {
  file: File;
  name: string;
  pageCount: number;
  /** 1-based page numbers, in output order. */
  pages: number[];
  options: DownloadOptions;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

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

/**
 * Edits the PDF itself with mupdf, in a worker, so bookmarks, links and form fields on the
 * pages kept survive.
 */
export async function buildPdfDownload(request: DownloadRequest): Promise<Blob> {
  if (request.pages.length === 0) {
    throw new Error("No pages selected");
  }
  if (isPlainDownload(request)) {
    return request.file;
  }
  const pdf = await request.file.arrayBuffer();
  request.signal?.throwIfAborted();
  const { optimise, removeMetadata, flatten, dpi } = request.options;
  const message: PdfWorkerRequest = {
    pdf,
    pages: request.pages.map((page) => page - 1),
    optimise,
    removeMetadata,
    flatten,
    dpi,
  };
  const worker = new Worker(new URL("../workers/pdfWorker.ts", import.meta.url), { type: "module" });
  const result = await runWorker(worker, message, [pdf], request.onProgress, request.signal);
  return result.blob;
}
