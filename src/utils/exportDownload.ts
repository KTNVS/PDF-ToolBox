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

/** Converts a PDF in a worker, so the page stays responsive. */
export async function buildExport(request: ExportRequest): Promise<ExportFile> {
  const pdf = await request.file.arrayBuffer();
  request.signal?.throwIfAborted();
  const worker = new Worker(new URL("../workers/exportWorker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<ExportFile>((resolve, reject) => {
      const abort = () => reject(new DOMException("Export cancelled", "AbortError"));
      request.signal?.addEventListener("abort", abort, { once: true });
      worker.onmessage = (event: MessageEvent<ExportWorkerMessage>) => {
        const msg = event.data;
        if (msg.type === "progress") request.onProgress?.(msg.done, msg.total);
        else if (msg.type === "done") resolve({ blob: new Blob([msg.data], { type: msg.mime }), extension: msg.extension });
        else reject(new Error(msg.message));
      };
      worker.onerror = (event) => reject(new Error(event.message || "Export failed"));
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
      worker.postMessage(message, [pdf]);
    });
  } finally {
    worker.terminate();
  }
}
