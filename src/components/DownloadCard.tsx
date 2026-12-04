import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { LoadedPdf } from "../types/pdf";
import { downloadBlob } from "../utils/download";
import {
  buildPdfDownload,
  DEFAULT_DOWNLOAD_OPTIONS,
  downloadFilename,
  type DownloadOptions,
  type DownloadProgress,
} from "../utils/pdfDownload";
import { parsePageRange } from "../utils/pageRange";
import { buildDocxDownload } from "../utils/docxDownload";

type Format = "pdf" | "docx";

interface CardOptions extends DownloadOptions {
  format: Format;
}

const STORAGE_KEY = "pdf-toolbox:download";
const ANCHOR_GAP = 8;

function loadOptions(): CardOptions {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_DOWNLOAD_OPTIONS, format: "pdf" };
    }
    const parsed = JSON.parse(raw) as Partial<CardOptions>;
    return {
      format: parsed.format === "docx" ? "docx" : "pdf",
      optimise:
        typeof parsed.optimise === "boolean"
          ? parsed.optimise
          : DEFAULT_DOWNLOAD_OPTIONS.optimise,
      removeMetadata:
        typeof parsed.removeMetadata === "boolean"
          ? parsed.removeMetadata
          : DEFAULT_DOWNLOAD_OPTIONS.removeMetadata,
      flatten:
        typeof parsed.flatten === "boolean"
          ? parsed.flatten
          : DEFAULT_DOWNLOAD_OPTIONS.flatten,
      dpi: parsed.dpi === 300 ? 300 : 150,
    };
  } catch {
    return { ...DEFAULT_DOWNLOAD_OPTIONS, format: "pdf" };
  }
}

interface SwitchProps {
  label: string;
  title: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  children?: ReactNode;
}

function SwitchRow({ label, title, checked, onChange, children }: SwitchProps) {
  const id = useId();
  return (
    <div className="download-row">
      <label className="setting-label" htmlFor={id} title={title}>
        {label}
      </label>
      {children}
      <span className="switch">
        <input
          id={id}
          type="checkbox"
          role="switch"
          className="switch-input"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span className="switch-track" aria-hidden="true">
          <span className="switch-thumb" />
        </span>
      </span>
    </div>
  );
}

interface DownloadCardProps {
  pdf: LoadedPdf;
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

export function DownloadCard({ pdf, anchorRef, onClose }: DownloadCardProps) {
  const [options, setOptions] = useState(loadOptions);
  const [customMode, setCustomMode] = useState(false);
  const [customRange, setCustomRange] = useState("");
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [position, setPosition] = useState<{ top: number; right: number } | null>(
    null
  );
  const cardRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pagesName = useId();
  const dpiName = useId();
  const formatName = useId();
  const isWord = options.format === "docx";

  const isWorking = progress !== null;

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(options));
    } catch {
      // Storage full or disabled: options just won't persist.
    }
  }, [options]);

  // Sits to the left of the anchor, top-aligned, kept inside the viewport.
  useLayoutEffect(() => {
    const place = () => {
      const anchor = anchorRef.current?.getBoundingClientRect();
      const card = cardRef.current?.getBoundingClientRect();
      if (!anchor) {
        return;
      }
      const height = card?.height ?? 0;
      const top = Math.max(
        ANCHOR_GAP,
        Math.min(anchor.top, window.innerHeight - height - ANCHOR_GAP)
      );
      setPosition({ top, right: window.innerWidth - anchor.left + ANCHOR_GAP });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchorRef]);

  const close = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    onClose();
  }, [onClose]);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        cardRef.current?.contains(target) ||
        anchorRef.current?.contains(target)
      ) {
        return;
      }
      close();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        close();
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [anchorRef, close]);

  const selection = useMemo(() => {
    if (!customMode) {
      return {
        ok: true as const,
        pages: Array.from({ length: pdf.pageCount }, (_, i) => i + 1),
      };
    }
    return parsePageRange(customRange, pdf.pageCount);
  }, [customMode, customRange, pdf.pageCount]);

  const rangeError =
    customMode && !selection.ok && customRange.trim() !== ""
      ? selection.error
      : null;

  const setOption = <K extends keyof CardOptions>(
    key: K,
    value: CardOptions[K]
  ) => setOptions((prev) => ({ ...prev, [key]: value }));

  const handleDownload = async () => {
    if (!selection.ok || isWorking) {
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setError(null);
    setProgress({ done: 0, total: selection.pages.length });

    try {
      if (isWord) {
        const blob = await buildDocxDownload({
          file: pdf.file,
          pages: selection.pages,
          includeMetadata: !options.removeMetadata,
          onProgress: (fraction) =>
            setProgress({ done: Math.round(fraction * 100), total: 100 }),
          signal: controller.signal,
        });
        if (controller.signal.aborted) {
          return;
        }
        downloadBlob(
          blob,
          downloadFilename(pdf.name, selection.pages, pdf.pageCount, "docx")
        );
        abortRef.current = null;
        onClose();
        return;
      }
      const blob = await buildPdfDownload({
        file: pdf.file,
        name: pdf.name,
        pageCount: pdf.pageCount,
        pages: selection.pages,
        options: {
          optimise: options.optimise,
          removeMetadata: options.removeMetadata,
          flatten: options.flatten,
          dpi: options.dpi,
        },
        onProgress: setProgress,
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        return;
      }
      downloadBlob(blob, downloadFilename(pdf.name, selection.pages, pdf.pageCount));
      abortRef.current = null;
      onClose();
    } catch (err) {
      if (controller.signal.aborted) {
        return;
      }
      setProgress(null);
      setError(err instanceof Error ? err.message : "Download failed");
    }
  };

  let status = "";
  if (rangeError) {
    status = rangeError;
  } else if (error) {
    status = error;
  } else if (progress && isWord) {
    status = `${progress.done}%`;
  } else if (progress && options.flatten && progress.done < progress.total) {
    status = `${progress.done + 1} / ${progress.total}`;
  }
  const statusIsError = Boolean(rangeError || error);

  return (
    <div
      ref={cardRef}
      className="card card-tall download-card"
      role="dialog"
      aria-label="Download options"
      style={
        position
          ? { top: position.top, right: position.right }
          : { visibility: "hidden" }
      }
    >
      <fieldset className="download-fields" disabled={isWorking}>
        <div className="download-row">
          <div className="segmented" role="radiogroup" aria-label="Format">
            {(
              [
                ["pdf", "PDF", "Portable Document Format"],
                ["docx", "Word", "Editable Word document (.docx)"],
              ] as const
            ).map(([value, label, title]) => (
              <label key={value} className="segmented-option" title={title}>
                <input
                  type="radio"
                  className="visually-hidden"
                  name={formatName}
                  checked={options.format === value}
                  onChange={() => setOption("format", value)}
                />
                {label}
              </label>
            ))}
          </div>
        </div>
        <div className="download-row">
          <div className="segmented" role="radiogroup" aria-label="Pages">
            <label className="segmented-option">
              <input
                type="radio"
                className="visually-hidden"
                name={pagesName}
                checked={!customMode}
                onChange={() => setCustomMode(false)}
              />
              All pages
            </label>
            <label className="segmented-option">
              <input
                type="radio"
                className="visually-hidden"
                name={pagesName}
                checked={customMode}
                onChange={() => setCustomMode(true)}
              />
              Custom
            </label>
          </div>
          {customMode && (
            <input
              type="text"
              className="range-input"
              value={customRange}
              placeholder="1-3, 5"
              title="Pages and ranges, e.g. 1-3, 5, 8-"
              onChange={(event) => setCustomRange(event.target.value)}
              aria-label="Pages to download"
              aria-invalid={rangeError !== null}
              autoFocus
            />
          )}
        </div>

        {!isWord && (
          <SwitchRow
            label="Optimise size"
            title="Removes duplicate data and compresses streams"
            checked={options.optimise}
            onChange={(value) => setOption("optimise", value)}
          />
        )}
        <SwitchRow
          label="Strip metadata"
          title="Clears title, author and other document properties"
          checked={options.removeMetadata}
          onChange={(value) => setOption("removeMetadata", value)}
        />
        {!isWord && (
          <SwitchRow
            label="Flatten pages"
            title="Turns each page into an image. Text can't be selected or searched."
            checked={options.flatten}
            onChange={(value) => setOption("flatten", value)}
          >
            {options.flatten && (
              <div
                className="segmented segmented-compact"
                role="radiogroup"
                aria-label="Resolution (dpi)"
                title="Resolution (dpi)"
              >
                {([150, 300] as const).map((dpi) => (
                  <label key={dpi} className="segmented-option">
                    <input
                      type="radio"
                      className="visually-hidden"
                      name={dpiName}
                      checked={options.dpi === dpi}
                      onChange={() => setOption("dpi", dpi)}
                    />
                    {dpi}
                  </label>
                ))}
              </div>
            )}
          </SwitchRow>
        )}
      </fieldset>

      <div className="download-footer">
        <span
          className={statusIsError ? "download-status field-error" : "download-status"}
          role={statusIsError ? "alert" : undefined}
          title={status}
        >
          {status}
        </span>
        <button
          type="button"
          className="viewer-btn viewer-btn-primary download-submit"
          onClick={() => void handleDownload()}
          disabled={!selection.ok || isWorking}
        >
          {isWorking ? "Preparing…" : "Download"}
        </button>
      </div>
    </div>
  );
}
