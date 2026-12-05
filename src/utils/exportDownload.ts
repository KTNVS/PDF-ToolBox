import type { ExportFormat, ImageFormat } from "pdf-to-docx";
import type { ExportWorkerMessage, ExportWorkerRequest } from "../workers/exportWorker";

export interface ExportRequest {
  file: File;
  /** 1-based page numbers, in output order. */
  pages: number[];
  format: ExportFormat;
  mode: "editable" | "print";
  includeMetadata: boolean;
  /** Resolution of page images (print mode and the images export). */
  dpi?: number;
  /** The images export's file type and quality (JPEG and WebP, 1-100). */
  imageFormat?: ImageFormat;
  imageQuality?: number;
  /** Pages done so far, of the total. */
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

export interface ExportFile {
  blob: Blob;
  /** File extension without the dot ("zip" for Markdown with images or several page images). */
  extension: string;
}

/** Runs one job in a worker, so the page stays responsive, and terminates the worker after. */
export async function runWorker(
  worker: Worker,
  message: unknown,
  transfer: Transferable[],
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal
): Promise<ExportFile> {
  try {
    return await new Promise<ExportFile>((resolve, reject) => {
      const abort = () => reject(new DOMException("Export cancelled", "AbortError"));
      signal?.addEventListener("abort", abort, { once: true });
      worker.onmessage = (event: MessageEvent<ExportWorkerMessage>) => {
        const msg = event.data;
        if (msg.type === "progress") onProgress?.(msg.done, msg.total);
        else if (msg.type === "done") resolve({ blob: new Blob([msg.data], { type: msg.mime }), extension: msg.extension });
        else reject(new Error(msg.message));
      };
      worker.onerror = (event) => reject(new Error(event.message || "Export failed"));
      worker.postMessage(message, transfer);
    });
  } finally {
    worker.terminate();
  }
}

/** Converts a PDF in a worker. */
export async function buildExport(request: ExportRequest): Promise<ExportFile> {
  const pdf = await request.file.arrayBuffer();
  request.signal?.throwIfAborted();
  const message: ExportWorkerRequest = {
    pdf,
    pages: request.pages.map((p) => p - 1),
    format: request.format,
    mode: request.mode,
    includeMetadata: request.includeMetadata,
    dpi: request.dpi,
    imageFormat: request.imageFormat,
    imageQuality: request.imageQuality,
  };
  const worker = new Worker(new URL("../workers/exportWorker.ts", import.meta.url), { type: "module" });
  return runWorker(worker, message, [pdf], request.onProgress, request.signal);
}
