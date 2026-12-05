/// <reference lib="webworker" />
import type * as MuPdf from "mupdf";

export type PdfWorkerRequest = {
  pdf: ArrayBuffer;
  /** 0-based page indices, in output order. */
  pages: number[];
  optimise: boolean;
  removeMetadata: boolean;
  /** Rebuild every page as a JPEG image. */
  flatten: boolean;
  dpi: number;
};
export type PdfWorkerMessage =
  | { type: "progress"; done: number; total: number }
  | { type: "done"; data: ArrayBuffer; mime: string; extension: string }
  | { type: "error"; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const JPEG_QUALITY = 85;
const INFO_KEYS = ["Title", "Author", "Subject", "Keywords"];

function flattened(mupdf: typeof MuPdf, src: MuPdf.PDFDocument, request: PdfWorkerRequest): MuPdf.PDFDocument {
  const out = new mupdf.PDFDocument();
  const scale = request.dpi / 72;
  for (const [k, index] of request.pages.entries()) {
    scope.postMessage({ type: "progress", done: k, total: request.pages.length } satisfies PdfWorkerMessage);
    const page = src.loadPage(index);
    try {
      const [x0, y0, x1, y1] = page.getBounds();
      const pix = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
      const image = new mupdf.Image(pix.asJPEG(JPEG_QUALITY, false));
      pix.destroy();
      const w = x1 - x0;
      const h = y1 - y0;
      const resources = out.addObject({ XObject: { I: out.addImage(image) } });
      out.insertPage(-1, out.addPage([0, 0, w, h], 0, resources, `q ${w} 0 0 ${h} 0 0 cm /I Do Q`));
      image.destroy();
    } finally {
      page.destroy();
    }
  }
  if (!request.removeMetadata) {
    for (const key of INFO_KEYS) {
      const value = src.getMetaData(`info:${key}`);
      if (value) out.setMetaData(`info:${key}`, value);
    }
  }
  return out;
}

function save(doc: MuPdf.PDFDocument, options: string): Uint8Array {
  const buffer = doc.saveToBuffer(options);
  try {
    return buffer.asUint8Array().slice();
  } finally {
    buffer.destroy();
  }
}

scope.onmessage = async (event: MessageEvent<PdfWorkerRequest>) => {
  const request = event.data;
  let src: MuPdf.PDFDocument | null = null;
  let out: MuPdf.PDFDocument | null = null;
  try {
    const mupdf = await import("mupdf");
    src = mupdf.Document.openDocument(new Uint8Array(request.pdf), "application/pdf").asPDF();
    if (!src) throw new Error("Not a PDF");
    if (request.flatten) {
      out = flattened(mupdf, src, request);
    } else {
      out = src;
      const count = src.countPages();
      if (request.pages.length !== count || request.pages.some((p, i) => p !== i)) src.rearrangePages(request.pages);
      if (request.removeMetadata) {
        src.getTrailer().delete("Info");
        src.getTrailer().get("Root").delete("Metadata");
      }
    }
    scope.postMessage({ type: "progress", done: request.pages.length, total: request.pages.length } satisfies PdfWorkerMessage);
    let bytes = save(out, "garbage,objstms");
    if (request.optimise) {
      const smaller = save(out, "garbage=deduplicate,compress,objstms");
      if (smaller.length < bytes.length) bytes = smaller;
    }
    const data = bytes.buffer as ArrayBuffer;
    scope.postMessage({ type: "done", data, mime: "application/pdf", extension: "pdf" } satisfies PdfWorkerMessage, [data]);
  } catch (err) {
    scope.postMessage({ type: "error", message: err instanceof Error ? err.message : "Export failed" } satisfies PdfWorkerMessage);
  } finally {
    if (out && out !== src) out.destroy();
    src?.destroy();
  }
};
