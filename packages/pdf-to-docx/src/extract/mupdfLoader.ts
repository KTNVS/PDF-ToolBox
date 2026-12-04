import type * as MuPdfNamespace from "mupdf";

export type MuPdf = typeof MuPdfNamespace;

let mupdfPromise: Promise<MuPdf> | null = null;

/** Lazy-loads the mupdf WASM module once per process / worker. */
export function loadMuPdf(): Promise<MuPdf> {
  mupdfPromise ??= import("mupdf");
  return mupdfPromise;
}
