import { PDFDocument } from "@cantoo/pdf-lib";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { LoadedPdf } from "../types/pdf";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d];
const THUMBNAIL_WIDTH = 400;

export async function isPdfFile(file: File): Promise<boolean> {
  const hasPdfTypeOrExtension =
    file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");

  if (!hasPdfTypeOrExtension) {
    return false;
  }

  if (file.size < PDF_SIGNATURE.length) {
    return false;
  }

  const header = new Uint8Array(
    await file.slice(0, PDF_SIGNATURE.length).arrayBuffer()
  );

  return PDF_SIGNATURE.every((byte, index) => header[index] === byte);
}

export async function loadPdfDocument(
  file: File
): Promise<pdfjsLib.PDFDocumentLoadingTask> {
  const data = new Uint8Array(await file.arrayBuffer());
  return pdfjsLib.getDocument({ data });
}

export async function createEmptyPdfFile(name: string): Promise<File> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.addPage([612, 792]);
  const bytes = await pdfDoc.save();

  return new File([new Uint8Array(bytes)], name, {
    type: "application/pdf",
  });
}

export async function appendBlankPageToPdf(
  file: File,
  width: number,
  height: number
): Promise<File> {
  const pdfDoc = await PDFDocument.load(await file.arrayBuffer());
  pdfDoc.addPage([width, height]);
  const bytes = await pdfDoc.save();

  return new File([new Uint8Array(bytes)], file.name, {
    type: "application/pdf",
  });
}

/**
 * Removes one page (1-based). A PDF can't have zero pages, so deleting the
 * last remaining page replaces it with a blank page of the same size.
 */
export async function deletePageFromPdf(
  file: File,
  pageNumber: number
): Promise<{ file: File; pageCount: number }> {
  const pdfDoc = await PDFDocument.load(await file.arrayBuffer());
  const index = pageNumber - 1;
  if (index < 0 || index >= pdfDoc.getPageCount()) {
    throw new Error(`Page ${pageNumber} doesn't exist`);
  }

  const { width, height } = pdfDoc.getPage(index).getSize();
  pdfDoc.removePage(index);
  if (pdfDoc.getPageCount() === 0) {
    pdfDoc.addPage([width, height]);
  }

  const bytes = await pdfDoc.save();
  return {
    file: new File([new Uint8Array(bytes)], file.name, {
      type: "application/pdf",
    }),
    pageCount: pdfDoc.getPageCount(),
  };
}

export async function createLoadedPdf(
  file: File,
  options?: { id?: string; name?: string }
): Promise<LoadedPdf> {
  const loadingTask = await loadPdfDocument(file);

  try {
    const pdf = await loadingTask.promise;
    const page = await pdf.getPage(1);
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = THUMBNAIL_WIDTH / baseViewport.width;
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));

    const canvasContext = canvas.getContext("2d");
    if (!canvasContext) {
      throw new Error("Could not create canvas 2D context");
    }

    await page.render({ canvasContext, viewport, canvas }).promise;

    return {
      id: options?.id ?? crypto.randomUUID(),
      file,
      name: options?.name ?? file.name,
      pageCount: pdf.numPages,
      thumbnailUrl: canvas.toDataURL("image/png"),
    };
  } finally {
    await loadingTask.destroy();
  }
}
