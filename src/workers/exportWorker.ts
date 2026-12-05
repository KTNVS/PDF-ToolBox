/// <reference lib="webworker" />
import { exportPdf, type ExportFormat, type ImageFormat } from "pdf-to-docx";

export type ExportWorkerRequest = {
  pdf: ArrayBuffer;
  pages: number[];
  format: ExportFormat;
  mode: "editable" | "print";
  includeMetadata: boolean;
  /** Resolution of page images (print mode and the images export). */
  dpi?: number;
  /** The images export's file type and quality (JPEG and WebP, 1-100). */
  imageFormat?: ImageFormat;
  imageQuality?: number;
};
export type ExportWorkerMessage =
  | { type: "progress"; done: number; total: number }
  | { type: "done"; data: ArrayBuffer; mime: string; extension: string }
  | { type: "error"; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;

/** Re-encodes a PNG with the browser's own encoder (WebP, which mupdf can't write). */
async function encode(png: Uint8Array, mime: string, quality: number): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(new Blob([png as Uint8Array<ArrayBuffer>], { type: "image/png" }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
  bitmap.close();
  const blob = await canvas.convertToBlob({ type: mime, quality: quality / 100 });
  // Browsers that can't write the type fall back to PNG silently.
  if (blob.type !== mime) throw new Error("This browser can't save WebP images");
  const data = new Uint8Array(await blob.arrayBuffer());
  // At 100 the export promises lossless WebP (a VP8L chunk). Chromium writes it; a browser that
  // writes lossy WebP instead fails here rather than mislabelling the file.
  if (mime === "image/webp" && quality >= 100 && !hasChunk(data, "VP8L")) throw new Error("This browser can't save lossless WebP. Choose 90 or below.");
  return data;
}

/** Whether a RIFF file (WebP) holds a chunk of this type. */
function hasChunk(data: Uint8Array, type: string): boolean {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let i = 12; i + 8 <= data.length; ) {
    if (String.fromCharCode(data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!) === type) return true;
    const size = view.getUint32(i + 4, true);
    i += 8 + size + (size & 1);
  }
  return false;
}

scope.onmessage = async (event: MessageEvent<ExportWorkerRequest>) => {
  const { pdf, pages, format, mode, includeMetadata, dpi, imageFormat, imageQuality } = event.data;
  try {
    const result = await exportPdf(pdf, {
      format,
      mode,
      pages,
      includeMetadata,
      dpi,
      image: imageFormat ? { format: imageFormat, quality: imageQuality, encode } : undefined,
      onProgress: (done, total) => scope.postMessage({ type: "progress", done, total } satisfies ExportWorkerMessage),
    });
    const data = result.data.buffer.slice(result.data.byteOffset, result.data.byteOffset + result.data.byteLength) as ArrayBuffer;
    scope.postMessage({ type: "done", data, mime: result.mime, extension: result.extension } satisfies ExportWorkerMessage, [data]);
  } catch (err) {
    scope.postMessage({ type: "error", message: err instanceof Error ? err.message : "Export failed" } satisfies ExportWorkerMessage);
  }
};
