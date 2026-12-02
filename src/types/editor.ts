export type RectTuple = [number, number, number, number];

export interface EditableTextItem {
  id: string;
  kind: "text";
  pageNumber: number;
  originalRect: RectTuple;
  rect: RectTuple;
  originalText: string;
  text: string;
  fontSize: number;
  color: [number, number, number];
  baselineOffset: number;
  deleted: boolean;
}

export interface EditableImageItem {
  id: string;
  kind: "image";
  pageNumber: number;
  originalRect: RectTuple;
  rect: RectTuple;
  pngBytes: Uint8Array;
  previewUrl: string;
  deleted: boolean;
}

export type EditableItem = EditableTextItem | EditableImageItem;

export interface ParsedPageData {
  bounds: RectTuple;
  items: EditableItem[];
}
