import type { ImageAsset } from "../doc.ts";
import { esc, REL, XML_HEADER } from "./xml.ts";

interface Relationship {
  id: string;
  type: string;
  target: string;
  external: boolean;
}

/** Collects media shared by all parts; each image is stored once. */
export class MediaStore {
  readonly files = new Map<string, { path: string; data: Uint8Array }>();
  private count = 0;

  /** Returns the file name under word/media/ for an image. */
  add(image: ImageAsset): string {
    const existing = this.files.get(image.key);
    if (existing) return existing.path;
    const ext = image.mime === "image/jpeg" ? "jpeg" : "png";
    const path = `media/image${++this.count}.${ext}`;
    this.files.set(image.key, { path, data: image.data });
    return path;
  }
}

/** One XML part that has its own relationships (document, header or footer). */
export class PartContext {
  private readonly rels: Relationship[] = [];
  private readonly byKey = new Map<string, string>();
  readonly media: MediaStore;
  readonly ids: IdSource;

  constructor(media: MediaStore, ids: IdSource) {
    this.media = media;
    this.ids = ids;
  }

  private add(key: string, type: string, target: string, external: boolean): string {
    const found = this.byKey.get(key);
    if (found) return found;
    const id = `rId${this.rels.length + 1}`;
    this.rels.push({ id, type, target, external });
    this.byKey.set(key, id);
    return id;
  }

  rel(type: string, target: string): string {
    return this.add(`${type}|${target}`, type, target, false);
  }

  image(image: ImageAsset): string {
    return this.add(`img|${image.key}`, REL.image, this.media.add(image), false);
  }

  hyperlink(uri: string): string {
    return this.add(`link|${uri}`, REL.hyperlink, safeUri(uri), true);
  }

  relsXml(): string | null {
    if (this.rels.length === 0) return null;
    return (
      XML_HEADER +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      this.rels
        .map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ""}/>`)
        .join("") +
      "</Relationships>"
    );
  }
}

/** Percent-encodes a link target so package readers accept it (already-encoded parts are kept). */
function safeUri(uri: string): string {
  const trimmed = uri.trim();
  try {
    return encodeURI(decodeURI(trimmed));
  } catch {
    return encodeURI(trimmed).replace(/%25([0-9A-Fa-f]{2})/g, "%$1");
  }
}

/** Document-wide unique ids: drawing object ids and bookmark ids. */
export class IdSource {
  private drawing = 0;
  private bookmark = 0;
  nextDrawing(): number {
    return ++this.drawing;
  }
  nextBookmark(): number {
    return this.bookmark++;
  }
}
