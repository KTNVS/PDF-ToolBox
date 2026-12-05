/** Content type of a .docx file. Importable on its own as "pdf-to-docx/mime" without loading the converter. */
export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** Content types of every export, by file extension. */
export const EXPORT_MIME: Record<string, string> = {
  docx: DOCX_MIME,
  odt: "application/vnd.oasis.opendocument.text",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odp: "application/vnd.oasis.opendocument.presentation",
  md: "text/markdown",
  txt: "text/plain",
  json: "application/json",
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  svg: "image/svg+xml",
  zip: "application/zip",
  pdf: "application/pdf",
};
