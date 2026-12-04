/// <reference lib="webworker" />
import { convertPdfToDocx } from "pdf-to-docx";

export type DocxWorkerRequest = { pdf: ArrayBuffer; pages: number[]; includeMetadata: boolean };
export type DocxWorkerMessage =
  | { type: "progress"; done: number; total: number }
  | { type: "done"; docx: ArrayBuffer }
  | { type: "error"; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async (event: MessageEvent<DocxWorkerRequest>) => {
  const { pdf, pages, includeMetadata } = event.data;
  try {
    const result = await convertPdfToDocx(pdf, {
      pages,
      includeMetadata,
      onProgress: (done, total) => scope.postMessage({ type: "progress", done, total } satisfies DocxWorkerMessage),
    });
    const docx = result.docx.buffer.slice(result.docx.byteOffset, result.docx.byteOffset + result.docx.byteLength) as ArrayBuffer;
    scope.postMessage({ type: "done", docx } satisfies DocxWorkerMessage, [docx]);
  } catch (err) {
    scope.postMessage({ type: "error", message: err instanceof Error ? err.message : "Conversion failed" } satisfies DocxWorkerMessage);
  }
};
