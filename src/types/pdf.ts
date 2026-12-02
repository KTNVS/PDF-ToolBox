export interface LoadedPdf {
  id: string;
  file: File;
  name: string;
  pageCount: number;
  thumbnailUrl: string;
  initialFit?: "page";
}
