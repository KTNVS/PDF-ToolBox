import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { ImageFormat } from "pdf-to-docx";
import type { LoadedPdf } from "../types/pdf";
import { downloadBlob } from "../utils/download";
import { buildExport } from "../utils/exportDownload";
import { parsePageRange } from "../utils/pageRange";
import { buildPdfDownload, downloadFilename } from "../utils/pdfDownload";
import { Icon, type IconName } from "./Icon";

/** The format row: five small cards, exactly the large card's width. */
type Kind = "document" | "slides" | "pdf" | "text" | "images";
type Mode = "editable" | "print";
type TextFormat = "txt" | "md" | "json";
type Dpi = 150 | 300;
type Quality = 50 | 75 | 90 | 100;

interface Options {
  kind: Kind;
  /** Documents, slides and PDF: rebuilt content, or every page as an image. */
  mode: Mode;
  document: "docx" | "odt";
  slides: "pptx" | "odp";
  text: TextFormat;
  image: ImageFormat;
  /** Resolution of page images: print mode and the ZIP of images. */
  dpi: Dpi;
  /** The ZIP of images: JPG and WebP quality. */
  quality: Quality;
  optimise: boolean;
  stripMetadata: boolean;
}

const DEFAULTS: Options = {
  kind: "document",
  mode: "editable",
  document: "docx",
  slides: "pptx",
  text: "md",
  image: "png",
  dpi: 150,
  quality: 90,
  optimise: true,
  stripMetadata: false,
};

const KINDS: { value: Kind; icon: IconName; label: string; title: string }[] = [
  { value: "document", icon: "file-text", label: "Document", title: "Word (DOCX) or OpenDocument text (ODT)" },
  { value: "slides", icon: "presentation", label: "Slides", title: "PowerPoint (PPTX) or OpenDocument presentation (ODP), one slide per page" },
  { value: "pdf", icon: "file", label: "PDF", title: "PDF document" },
  { value: "text", icon: "type", label: "Text", title: "Plain text, Markdown or JSON" },
  { value: "images", icon: "images", label: "ZIP", title: "Every page as an image, in a .zip" },
];

/** What each choice in the panel means, shown beside its cards. */
const NOTES = {
  editable: "An approximation. PDFs can't be converted to other editable formats reliably.",
  print: "Pages are images and can't be edited.",
  pdfEditable: "The pages as they are, with text you can select and search.",
  pdfPrint: "Pages become images. Text can't be selected or searched.",
  txt: "Plain text in reading order.",
  md: "Headings, lists, tables and LaTeX maths. A .zip when it has images.",
  json: "Every page broken into its elements, with positions and styles.",
  jpeg: "Smallest files, but fine detail softens a little.",
  png: "Lossless and sharp, but larger files.",
  webp: "Highly efficient, but may not be supported by older apps.",
  svg: "Sharp at any zoom, but large for detailed pages.",
};

const STORAGE_KEY = "pdf-toolbox:export";

function loadOptions(): Options {
  try {
    const p = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}") as Partial<Options> & { printDpi?: number };
    const pick = <T,>(value: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(value as T) ? (value as T) : fallback);
    return {
      kind: pick(p.kind, ["document", "slides", "pdf", "text", "images"] as const, DEFAULTS.kind),
      mode: pick(p.mode, ["editable", "print"] as const, DEFAULTS.mode),
      document: pick(p.document, ["docx", "odt"] as const, DEFAULTS.document),
      slides: pick(p.slides, ["pptx", "odp"] as const, DEFAULTS.slides),
      text: pick(p.text, ["txt", "md", "json"] as const, DEFAULTS.text),
      image: pick(p.image, ["jpeg", "png", "webp", "svg"] as const, DEFAULTS.image),
      dpi: (p.dpi ?? p.printDpi) === 300 ? 300 : 150,
      quality: pick(p.quality, [50, 75, 90, 100] as const, DEFAULTS.quality),
      optimise: typeof p.optimise === "boolean" ? p.optimise : DEFAULTS.optimise,
      stripMetadata: typeof p.stripMetadata === "boolean" ? p.stripMetadata : DEFAULTS.stripMetadata,
    };
  } catch {
    return DEFAULTS;
  }
}

/** A small card that is itself a radio option: icon and one word. */
function Tile({ name, icon, label, title, checked, onPick }: { name: string; icon: IconName; label: string; title?: string; checked: boolean; onPick: () => void }) {
  return (
    <label className="card card-sm export-tile" title={title}>
      <input type="radio" className="visually-hidden" name={name} checked={checked} onChange={onPick} />
      <Icon name={icon} className="export-tile-icon" />
      <span className="export-tile-label">{label}</span>
    </label>
  );
}

/** Short-code options in one segmented box. */
function Choices<T extends string | number>({ label, items, value, onPick }: { label: string; items: { value: T; label: string; title?: string }[]; value: T; onPick: (v: T) => void }) {
  const name = useId();
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {items.map((it) => (
        <label key={String(it.value)} className="segmented-option" title={it.title}>
          <input type="radio" className="visually-hidden" name={name} checked={value === it.value} onChange={() => onPick(it.value)} />
          {it.label}
        </label>
      ))}
    </div>
  );
}

function Row({ label, title, children }: { label: string; title?: string; children: ReactNode }) {
  return (
    <div className="download-row">
      <span className="setting-label" title={title}>
        {label}
      </span>
      {children}
    </div>
  );
}

function SwitchRow({ label, title, checked, onChange }: { label: string; title: string; checked: boolean; onChange: (v: boolean) => void }) {
  const id = useId();
  return (
    <div className="download-row">
      <label className="setting-label" htmlFor={id} title={title}>
        {label}
      </label>
      <span className="switch">
        <input id={id} type="checkbox" role="switch" className="switch-input" checked={checked} onChange={(event) => onChange(event.target.checked)} />
        <span className="switch-track" aria-hidden="true">
          <span className="switch-thumb" />
        </span>
      </span>
    </div>
  );
}

interface ExportCardProps {
  pdf: LoadedPdf;
  onClose: () => void;
}

/**
 * Centred export dialog. A row of five format cards, then one wide panel that never changes size:
 * the format's own choice as small cards with a note, and its settings in fixed slots.
 */
export function ExportCard({ pdf, onClose }: ExportCardProps) {
  const [options, setOptions] = useState(loadOptions);
  const [customMode, setCustomMode] = useState(false);
  const [customRange, setCustomRange] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isWorking, setIsWorking] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const kindName = useId();
  const choiceName = useId();

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(options));
    } catch {
      // Storage full or disabled: options just won't persist.
    }
  }, [options]);

  useEffect(() => {
    submitRef.current?.focus();
  }, []);

  const close = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    onClose();
  }, [onClose]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [close]);

  const selection = useMemo(() => {
    if (!customMode) {
      return { ok: true as const, pages: Array.from({ length: pdf.pageCount }, (_, i) => i + 1) };
    }
    return parsePageRange(customRange, pdf.pageCount);
  }, [customMode, customRange, pdf.pageCount]);

  const rangeError = customMode && !selection.ok && customRange.trim() !== "" ? selection.error : null;
  const set = <K extends keyof Options>(key: K, value: Options[K]) => setOptions((o) => ({ ...o, [key]: value }));
  const { kind, mode } = options;
  const print = mode === "print" && (kind === "document" || kind === "slides" || kind === "pdf");

  const handleExport = async () => {
    if (!selection.ok || isWorking) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setError(null);
    setStatus(null);
    setIsWorking(true);
    const pages = selection.pages;
    const progress = (done: number, total: number) => setStatus(done < total ? `${Math.floor((100 * done) / total)}%` : null);
    try {
      let blob: Blob;
      let extension: string;
      if (kind === "pdf") {
        blob = await buildPdfDownload({
          file: pdf.file,
          name: pdf.name,
          pageCount: pdf.pageCount,
          pages,
          options: { optimise: options.optimise, removeMetadata: options.stripMetadata, flatten: print, dpi: options.dpi },
          onProgress: progress,
          signal: controller.signal,
        });
        extension = "pdf";
      } else {
        const result = await buildExport({
          file: pdf.file,
          pages,
          format: kind === "document" ? options.document : kind === "slides" ? options.slides : kind === "text" ? options.text : "images",
          mode: print ? "print" : "editable",
          includeMetadata: !options.stripMetadata,
          dpi: options.dpi,
          imageFormat: kind === "images" ? options.image : undefined,
          imageQuality: options.quality,
          onProgress: progress,
          signal: controller.signal,
        });
        blob = result.blob;
        extension = result.extension;
      }
      if (controller.signal.aborted) return;
      downloadBlob(blob, downloadFilename(pdf.name, pages, pdf.pageCount, extension));
      abortRef.current = null;
      onClose();
    } catch (err) {
      if (controller.signal.aborted) return;
      setIsWorking(false);
      setStatus(null);
      setError(err instanceof Error ? err.message : "Export failed");
    }
  };

  // The panel's choice: small cards and the note for the selected one.
  let tiles: ReactNode;
  let note: string;
  if (kind === "text") {
    const formats: { value: TextFormat; icon: IconName; label: string }[] = [
      { value: "txt", icon: "align-left", label: "TXT" },
      { value: "md", icon: "hash", label: "MD" },
      { value: "json", icon: "braces", label: "JSON" },
    ];
    tiles = formats.map((f) => <Tile key={f.value} name={choiceName} icon={f.icon} label={f.label} checked={options.text === f.value} onPick={() => set("text", f.value)} />);
    note = NOTES[options.text];
  } else if (kind === "images") {
    const types: { value: ImageFormat; icon: IconName; label: string }[] = [
      { value: "jpeg", icon: "camera", label: "JPG" },
      { value: "png", icon: "gem", label: "PNG" },
      { value: "webp", icon: "feather", label: "WEBP" },
      { value: "svg", icon: "pen-tool", label: "SVG" },
    ];
    tiles = types.map((t) => <Tile key={t.value} name={choiceName} icon={t.icon} label={t.label} checked={options.image === t.value} onPick={() => set("image", t.value)} />);
    note = NOTES[options.image];
  } else {
    tiles = [
      <Tile key="editable" name={choiceName} icon="pencil" label="Editable" checked={mode === "editable"} onPick={() => set("mode", "editable")} />,
      <Tile key="print" name={choiceName} icon="print" label="Print" checked={mode === "print"} onPick={() => set("mode", "print")} />,
    ];
    note = kind === "pdf" ? (print ? NOTES.pdfPrint : NOTES.pdfEditable) : print ? NOTES.print : NOTES.editable;
  }

  // Settings rows in one fixed order; rows a format doesn't have are left out, so the grid fills
  // in order (Pages always first) and never has holes.
  const rows: ReactNode[] = [
    <Row key="pages" label="Pages">
      <Choices
        label="Pages"
        items={[
          { value: "all", label: "All" },
          { value: "custom", label: "Custom" },
        ]}
        value={customMode ? "custom" : "all"}
        onPick={(v) => setCustomMode(v === "custom")}
      />
      {customMode && (
        <input
          type="text"
          className="range-input"
          value={customRange}
          placeholder="1-3, 5"
          title="Pages and ranges, e.g. 1-3, 5, 8-"
          onChange={(event) => setCustomRange(event.target.value)}
          aria-label="Pages to export"
          aria-invalid={rangeError !== null}
          autoFocus
        />
      )}
    </Row>,
  ];
  if (kind === "document" || kind === "slides") {
    const items =
      kind === "document"
        ? [
            { value: "docx", label: "DOCX", title: "Word document" },
            { value: "odt", label: "ODT", title: "OpenDocument text (LibreOffice Writer)" },
          ]
        : [
            { value: "pptx", label: "PPTX", title: "PowerPoint presentation" },
            { value: "odp", label: "ODP", title: "OpenDocument presentation (LibreOffice Impress)" },
          ];
    rows.push(
      <Row key="format" label="Format">
        <Choices
          label="Format"
          items={items}
          value={kind === "document" ? options.document : options.slides}
          onPick={(v) => (kind === "document" ? set("document", v as Options["document"]) : set("slides", v as Options["slides"]))}
        />
      </Row>,
    );
  }
  if (kind === "pdf") {
    rows.push(<SwitchRow key="optimise" label="Optimise size" title="Removes duplicate data and compresses streams" checked={options.optimise} onChange={(v) => set("optimise", v)} />);
  }
  if (kind === "document" || kind === "slides" || kind === "pdf" || (kind === "text" && options.text === "json")) {
    rows.push(
      <SwitchRow key="metadata" label="Strip metadata" title="Leaves out the title, author and other document properties" checked={options.stripMetadata} onChange={(v) => set("stripMetadata", v)} />,
    );
  }
  // Rows that come and go with an option are last, so the rows that stay never move.
  // SVG is vector: no resolution or quality.
  if (print || (kind === "images" && options.image !== "svg")) {
    rows.push(
      <Row key="dpi" label="Resolution" title="Of the page images">
        <Choices
          label="Resolution"
          items={[
            { value: 150 as Dpi, label: "150 dpi", title: "Sharp on screen" },
            { value: 300 as Dpi, label: "300 dpi", title: "For printing: about four times the file size" },
          ]}
          value={options.dpi}
          onPick={(v) => set("dpi", v)}
        />
      </Row>,
    );
  }
  if (kind === "images") {
    // Last, so leaving it out (lossless PNG, vector SVG) moves nothing.
    if (options.image === "jpeg" || options.image === "webp") {
      rows.push(
        <Row key="quality" label="Quality" title="Higher keeps more detail in larger files">
          <Choices
            label="Quality"
            // WebP at 100 is its lossless mode; JPEG at 100 still loses a little, so it stays "100".
            items={([50, 75, 90, 100] as Quality[]).map((q) =>
              q === 100 && options.image === "webp" ? { value: q, label: "Lossless", title: "No loss at all, in much larger files" } : { value: q, label: String(q) },
            )}
            value={options.quality}
            onPick={(v) => set("quality", v)}
          />
        </Row>,
      );
    }
  }

  const line = rangeError ?? error ?? status ?? "";
  const lineIsError = Boolean(rangeError || error);

  return (
    <div
      className="modal-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <div className="export-modal">
        <h2 id={titleId} className="export-title">
          Export
        </h2>

        <fieldset className="export-fields" disabled={isWorking}>
          <div className="card-row" role="radiogroup" aria-label="Format">
            {KINDS.map((k) => (
              <Tile key={k.value} name={kindName} icon={k.icon} label={k.label} title={k.title} checked={kind === k.value} onPick={() => set("kind", k.value)} />
            ))}
          </div>

          <div className="card card-wide export-panel">
            <div className="export-choice">
              <div className="card-row export-cards" role="radiogroup" aria-label="Kind">
                {tiles}
              </div>
              <p className="export-note">{note}</p>
            </div>
            <div className="export-settings">{rows}</div>
          </div>
        </fieldset>

        <div className="download-footer">
          <span className={lineIsError ? "download-status field-error" : "download-status"} role={lineIsError ? "alert" : undefined} title={line}>
            {line}
          </span>
          <button type="button" className="viewer-btn" onClick={close}>
            Cancel
          </button>
          <button
            ref={submitRef}
            type="button"
            className="viewer-btn viewer-btn-primary download-submit"
            onClick={() => void handleExport()}
            disabled={!selection.ok || isWorking}
          >
            {isWorking ? "Preparing…" : "Export"}
          </button>
        </div>
      </div>
    </div>
  );
}
