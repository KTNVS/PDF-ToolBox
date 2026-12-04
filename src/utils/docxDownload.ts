import { DOCX_MIME } from "pdf-to-docx/mime";
import type { DocxWorkerMessage, DocxWorkerRequest } from "../workers/docxWorker";

export interface DocxRequest {
  file: File;
  /** 1-based page numbers, in output order. */
  pages: number[];
  includeMetadata: boolean;
  /** Fraction done, 0-1. */
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

/** Converts a PDF to Word in a worker, so the page stays responsive. */
export async function buildDocxDownload(request: DocxRequest): Promise<Blob> {
  const pdf = await request.file.arrayBuffer();
  request.signal?.throwIfAborted();
  const worker = new Worker(new URL("../workers/docxWorker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<Blob>((resolve, reject) => {
      const abort = () => reject(new DOMException("Download cancelled", "AbortError"));
      request.signal?.addEventListener("abort", abort, { once: true });
      worker.onmessage = (event: MessageEvent<DocxWorkerMessage>) => {
        const msg = event.data;
        if (msg.type === "progress") request.onProgress?.(msg.total > 0 ? msg.done / msg.total : 0);
        else if (msg.type === "done") resolve(new Blob([msg.docx], { type: DOCX_MIME }));
        else reject(new Error(msg.message));
      };
      worker.onerror = (event) => reject(new Error(event.message || "Conversion failed"));
      const message: DocxWorkerRequest = {
        pdf,
        pages: request.pages.map((p) => p - 1),
        includeMetadata: request.includeMetadata,
      };
      worker.postMessage(message, [pdf]);
    });
  } finally {
    worker.terminate();
  }
}
