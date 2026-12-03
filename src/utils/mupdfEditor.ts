import { PDFDocument, StandardFonts, rgb, type PDFFont } from "@cantoo/pdf-lib";
import type * as MuPdfNamespace from "mupdf";
import type {
  EditableImageItem,
  EditableItem,
  EditableTextItem,
  ParsedPageData,
  RectTuple,
} from "../types/editor";

type MuPdfModule = typeof MuPdfNamespace;

let mupdfPromise: Promise<MuPdfModule> | null = null;

export function getMuPdf(): Promise<MuPdfModule> {
  if (!mupdfPromise) {
    mupdfPromise = import("mupdf");
  }
  return mupdfPromise;
}

export function rectsEqual(a: RectTuple, b: RectTuple): boolean {
  return (
    Math.abs(a[0] - b[0]) < 0.01 &&
    Math.abs(a[1] - b[1]) < 0.01 &&
    Math.abs(a[2] - b[2]) < 0.01 &&
    Math.abs(a[3] - b[3]) < 0.01
  );
}

export function isItemModified(item: EditableItem): boolean {
  if (item.deleted) {
    return true;
  }
  if (!rectsEqual(item.rect, item.originalRect)) {
    return true;
  }
  if (item.kind === "text" && item.text !== item.originalText) {
    return true;
  }
  return false;
}

function toRgbColor(
  color: [number] | [number, number, number] | [number, number, number, number]
): [number, number, number] {
  if (color.length === 1) {
    return [color[0], color[0], color[0]];
  }
  return [color[0], color[1], color[2]];
}

function sanitizeWinAnsiText(text: string, font: PDFFont): string {
  const mapped = text
    .replaceAll("ğ", "g")
    .replaceAll("Ğ", "G")
    .replaceAll("ı", "i")
    .replaceAll("İ", "I")
    .replaceAll("ş", "s")
    .replaceAll("Ş", "S");

  try {
    font.encodeText(mapped);
    return mapped;
  } catch {
    let result = "";
    for (const ch of mapped) {
      try {
        font.encodeText(ch);
        result += ch;
      } catch {
        result += "?";
      }
    }
    return result;
  }
}

export async function parsePageElements(
  file: File,
  pageNumber: number
): Promise<ParsedPageData> {
  const mupdf = await getMuPdf();
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = mupdf.Document.openDocument(data, "application/pdf");

  let page: MuPdfNamespace.Page | null = null;
  let stext: MuPdfNamespace.StructuredText | null = null;

  try {
    page = doc.loadPage(pageNumber - 1);
    const bounds = page.getBounds() as RectTuple;
    stext = page.toStructuredText("preserve-images,preserve-whitespace");

    const items: EditableItem[] = [];
    let currentChars: string[] = [];
    let currentLineBbox: RectTuple | null = null;
    let currentSizes: number[] = [];
    let currentOriginsY: number[] = [];
    let currentColor: [number, number, number] = [0, 0, 0];
    let hasLineColor = false;

    stext.walk({
      beginLine(bbox) {
        currentChars = [];
        currentLineBbox = [bbox[0], bbox[1], bbox[2], bbox[3]];
        currentSizes = [];
        currentOriginsY = [];
        currentColor = [0, 0, 0];
        hasLineColor = false;
      },
      onChar(c, origin, _font, size, _quad, color) {
        currentChars.push(c);
        if (size > 0) {
          currentSizes.push(size);
        }
        currentOriginsY.push(origin[1]);
        if (!hasLineColor && c.trim().length > 0) {
          currentColor = toRgbColor(color);
          hasLineColor = true;
        }
      },
      endLine() {
        if (!currentLineBbox) {
          return;
        }
        const text = currentChars.join("").trimEnd();
        if (text.trim().length === 0) {
          currentLineBbox = null;
          return;
        }

        const avgSize =
          currentSizes.length > 0
            ? currentSizes.reduce((sum, s) => sum + s, 0) / currentSizes.length
            : Math.max(8, (currentLineBbox[3] - currentLineBbox[1]) * 0.8);
        const originY =
          currentOriginsY.length > 0
            ? currentOriginsY[0]
            : currentLineBbox[1] + avgSize;

        const rect: RectTuple = [
          currentLineBbox[0],
          currentLineBbox[1],
          Math.max(currentLineBbox[2], currentLineBbox[0] + 6),
          Math.max(currentLineBbox[3], currentLineBbox[1] + 6),
        ];

        const textItem: EditableTextItem = {
          id: crypto.randomUUID(),
          kind: "text",
          pageNumber,
          originalRect: [...rect],
          rect: [...rect],
          originalText: text,
          text,
          fontSize: avgSize,
          color: currentColor,
          baselineOffset: Math.max(0, originY - rect[1]),
          deleted: false,
        };
        items.push(textItem);
        currentLineBbox = null;
      },
      onImageBlock(bbox, _transform, image) {
        let rawPixmap: MuPdfNamespace.Pixmap | null = null;
        let rgbPixmap: MuPdfNamespace.Pixmap | null = null;

        try {
          rawPixmap = image.toPixmap();
          const colorspace = rawPixmap.getColorSpace();
          const targetPixmap =
            colorspace && colorspace.isRGB()
              ? rawPixmap
              : (rgbPixmap = rawPixmap.convertToColorSpace(
                  mupdf.ColorSpace.DeviceRGB,
                  Boolean(rawPixmap.getAlpha())
                ));

          const pngBytes = new Uint8Array(targetPixmap.asPNG());
          const previewUrl = URL.createObjectURL(
            new Blob([pngBytes], { type: "image/png" })
          );

          const rect: RectTuple = [
            bbox[0],
            bbox[1],
            Math.max(bbox[2], bbox[0] + 4),
            Math.max(bbox[3], bbox[1] + 4),
          ];

          const imageItem: EditableImageItem = {
            id: crypto.randomUUID(),
            kind: "image",
            pageNumber,
            originalRect: [...rect],
            rect: [...rect],
            pngBytes,
            previewUrl,
            deleted: false,
          };
          items.push(imageItem);
        } finally {
          rgbPixmap?.destroy();
          rawPixmap?.destroy();
        }
      },
    });

    return { bounds, items };
  } finally {
    stext?.destroy();
    page?.destroy();
    doc.destroy();
  }
}

export async function applyPageEditsToPdf(
  file: File,
  pageNumber: number,
  pageBounds: RectTuple,
  items: EditableItem[]
): Promise<File> {
  const changedItems = items.filter(isItemModified);
  if (changedItems.length === 0) {
    return file;
  }

  const mupdf = await getMuPdf();
  const sourceBytes = new Uint8Array(await file.arrayBuffer());
  const doc = mupdf.Document.openDocument(sourceBytes, "application/pdf");
  const pdfDoc = doc.asPDF();

  if (!pdfDoc) {
    doc.destroy();
    throw new Error("Document is not a PDF");
  }

  let pdfPage: MuPdfNamespace.PDFPage | null = null;
  let outBuffer: MuPdfNamespace.Buffer | null = null;
  let redactedBytes: Uint8Array;

  try {
    const loadedPage = pdfDoc.loadPage(
      pageNumber - 1
    ) as MuPdfNamespace.PDFPage;
    pdfPage = loadedPage;

    const changedTexts = changedItems.filter(
      (item): item is EditableTextItem => item.kind === "text"
    );
    const changedImages = changedItems.filter(
      (item): item is EditableImageItem => item.kind === "image"
    );

    if (changedTexts.length > 0) {
      for (const item of changedTexts) {
        const annot = loadedPage.createAnnotation("Redact");
        annot.setRect(item.originalRect);
      }
      loadedPage.applyRedactions(
        false,
        mupdf.PDFPage.REDACT_IMAGE_NONE,
        mupdf.PDFPage.REDACT_LINE_ART_NONE,
        mupdf.PDFPage.REDACT_TEXT_REMOVE
      );
    }

    if (changedImages.length > 0) {
      for (const item of changedImages) {
        const annot = loadedPage.createAnnotation("Redact");
        annot.setRect(item.originalRect);
      }
      loadedPage.applyRedactions(
        false,
        mupdf.PDFPage.REDACT_IMAGE_REMOVE,
        mupdf.PDFPage.REDACT_LINE_ART_NONE,
        mupdf.PDFPage.REDACT_TEXT_NONE
      );
    }

    outBuffer = pdfDoc.saveToBuffer("");
    redactedBytes = new Uint8Array(outBuffer.asUint8Array());
  } finally {
    outBuffer?.destroy();
    pdfPage?.destroy();
    pdfDoc.destroy();
  }

  const libDoc = await PDFDocument.load(redactedBytes);
  const targetPage = libDoc.getPage(pageNumber - 1);
  const mediaBox = targetPage.getMediaBox();
  const pageHeight = pageBounds[3] - pageBounds[1];
  const helvetica = await libDoc.embedFont(StandardFonts.Helvetica);

  for (const item of changedItems) {
    if (item.deleted) {
      continue;
    }

    if (item.kind === "image") {
      const embeddedImage = await libDoc.embedPng(item.pngBytes);
      const width = item.rect[2] - item.rect[0];
      const height = item.rect[3] - item.rect[1];
      const x = mediaBox.x + (item.rect[0] - pageBounds[0]);
      const y = mediaBox.y + (pageHeight - (item.rect[3] - pageBounds[1]));
      targetPage.drawImage(embeddedImage, { x, y, width, height });
    } else if (item.text.trim().length > 0) {
      const safeText = sanitizeWinAnsiText(item.text, helvetica);
      const x = mediaBox.x + (item.rect[0] - pageBounds[0]);
      const y =
        mediaBox.y +
        (pageHeight - (item.rect[1] + item.baselineOffset - pageBounds[1]));
      targetPage.drawText(safeText, {
        x,
        y,
        size: item.fontSize,
        font: helvetica,
        color: rgb(item.color[0], item.color[1], item.color[2]),
      });
    }
  }

  const finalBytes = await libDoc.save();
  return new File([new Uint8Array(finalBytes)], file.name, {
    type: "application/pdf",
  });
}
