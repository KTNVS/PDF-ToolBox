import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useConfirm } from "./components/ConfirmDialog";
import { DropOverlay } from "./components/DropOverlay";
import { InfoModal } from "./components/InfoModal";
import { PdfSidebar } from "./components/PdfSidebar";
import { PdfViewer } from "./components/PdfViewer";
import { ToolSidebar } from "./components/ToolSidebar";
import type { LoadedPdf } from "./types/pdf";
import {
  appendBlankPageToPdf,
  createEmptyPdfFile,
  createLoadedPdf,
  deletePageFromPdf,
  isPdfFile,
} from "./utils/pdf";
import {
  deleteStoredPdf,
  loadAllStoredPdfs,
  saveStoredPdf,
  updateStoredPdf,
} from "./utils/pdfStorage";
import "./App.css";

const MIN_SIDEBAR_WIDTH = 110;
const MAX_SIDEBAR_WIDTH = 420;
const DEFAULT_SIDEBAR_WIDTH = 200;

const STORAGE_SEEN_INFO_KEY = "pdf-toolbox:seen-info";
const STORAGE_SIDEBAR_WIDTH_KEY = "pdf-toolbox:sidebar-width";
const STORAGE_SELECTED_PDF_KEY = "pdf-toolbox:selected-pdf-id";

const INFO_NOTICE_VERSION = 1;
const INFO_RESURFACE_MS = 180 * 24 * 60 * 60 * 1000;

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null) {
  try {
    if (value === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value);
    }
  } catch {
    return;
  }
}

function writeSeenInfo() {
  writeStorage(
    STORAGE_SEEN_INFO_KEY,
    JSON.stringify({
      version: INFO_NOTICE_VERSION,
      lastActiveAt: Date.now(),
    })
  );
}

function shouldShowInfoModal(): boolean {
  const raw = readStorage(STORAGE_SEEN_INFO_KEY);
  if (!raw) {
    return true;
  }

  try {
    const parsed = JSON.parse(raw) as {
      version?: unknown;
      lastActiveAt?: unknown;
    };
    if (
      typeof parsed.version !== "number" ||
      typeof parsed.lastActiveAt !== "number"
    ) {
      return true;
    }
    if (parsed.version !== INFO_NOTICE_VERSION) {
      return true;
    }
    return Date.now() - parsed.lastActiveAt >= INFO_RESURFACE_MS;
  } catch {
    return true;
  }
}

function getInitialSidebarWidth(): number {
  const raw = readStorage(STORAGE_SIDEBAR_WIDTH_KEY);
  const parsed = raw ? Number(raw) : Number.NaN;
  if (Number.isFinite(parsed)) {
    return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, parsed));
  }
  return DEFAULT_SIDEBAR_WIDTH;
}

/** Shortens long names in the middle so the start and extension stay visible. */
function middleTruncate(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  const keep = max - 1;
  const head = Math.ceil(keep * 0.55);
  return `${text.slice(0, head)}…${text.slice(text.length - (keep - head))}`;
}

function hasFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}

function getNextUntitledName(existing: LoadedPdf[]): string {
  const usedNames = new Set(existing.map((pdf) => pdf.name));
  if (!usedNames.has("Untitled.pdf")) {
    return "Untitled.pdf";
  }

  let index = 2;
  while (usedNames.has(`Untitled ${index}.pdf`)) {
    index += 1;
  }
  return `Untitled ${index}.pdf`;
}

function App() {
  const confirm = useConfirm();
  const [pdfs, setPdfs] = useState<LoadedPdf[]>([]);
  const [selectedPdfId, setSelectedPdfId] = useState<string | null>(null);
  const [rejectedFiles, setRejectedFiles] = useState<string[]>([]);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [loadingCount, setLoadingCount] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(getInitialSidebarWidth);
  const [isResizing, setIsResizing] = useState(false);
  const [isInfoOpen, setIsInfoOpen] = useState(shouldShowInfoModal);

  const dragDepthRef = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const printCleanupRef = useRef<(() => void) | null>(null);
  const pdfsRef = useRef<LoadedPdf[]>(pdfs);
  const nextOrderRef = useRef(0);
  const hasHydratedRef = useRef(false);

  useEffect(() => {
    pdfsRef.current = pdfs;
  }, [pdfs]);

  useEffect(() => {
    writeStorage(STORAGE_SIDEBAR_WIDTH_KEY, String(sidebarWidth));
  }, [sidebarWidth]);

  useEffect(() => {
    if (!hasHydratedRef.current) {
      return;
    }
    writeStorage(STORAGE_SELECTED_PDF_KEY, selectedPdfId);
  }, [selectedPdfId]);

  useEffect(() => {
    if (!isInfoOpen) {
      writeSeenInfo();
    }
  }, [isInfoOpen]);

  useEffect(() => {
    return () => {
      printCleanupRef.current?.();
    };
  }, []);

  const persistTask = useCallback(async (operation: Promise<void>) => {
    try {
      await operation;
    } catch (err) {
      setStorageError(
        err instanceof Error
          ? err.message
          : "Could not save PDF to browser storage"
      );
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    const hydrate = async () => {
      try {
        const records = await loadAllStoredPdfs();
        if (cancelled) {
          return;
        }

        const maxOrder = records.reduce(
          (max, record) => Math.max(max, record.order),
          -1
        );
        nextOrderRef.current = maxOrder + 1;

        if (records.length === 0) {
          hasHydratedRef.current = true;
          return;
        }

        setLoadingCount((count) => count + records.length);

        try {
          const results = await Promise.allSettled(
            records.map((record) => {
              const file = new File([record.blob], record.name, {
                type: "application/pdf",
              });
              return createLoadedPdf(file, {
                id: record.id,
                name: record.name,
              });
            })
          );

          if (cancelled) {
            return;
          }

          const restored: LoadedPdf[] = [];
          for (const result of results) {
            if (result.status === "fulfilled") {
              restored.push(result.value);
            }
          }

          setPdfs(restored);

          const savedSelectedId = readStorage(STORAGE_SELECTED_PDF_KEY);
          if (
            savedSelectedId &&
            restored.some((item) => item.id === savedSelectedId)
          ) {
            setSelectedPdfId(savedSelectedId);
          }

          hasHydratedRef.current = true;
        } finally {
          if (!cancelled) {
            setLoadingCount((count) => Math.max(0, count - records.length));
          }
        }
      } catch (err) {
        if (!cancelled) {
          hasHydratedRef.current = true;
          setStorageError(
            err instanceof Error
              ? err.message
              : "Could not restore saved PDFs from browser storage"
          );
        }
      }
    };

    void hydrate();

    return () => {
      cancelled = true;
    };
  }, []);

  const handleFiles = useCallback(
    async (files: File[]) => {
      const validFiles: File[] = [];
      const rejected: string[] = [];

      for (const file of files) {
        if (await isPdfFile(file)) {
          validFiles.push(file);
        } else {
          rejected.push(file.name);
        }
      }

      setRejectedFiles(rejected);

      if (validFiles.length === 0) {
        return;
      }

      setLoadingCount((count) => count + validFiles.length);

      try {
        const results = await Promise.allSettled(
          validFiles.map((file) => createLoadedPdf(file))
        );

        const loaded: LoadedPdf[] = [];
        const failedNames: string[] = [];

        results.forEach((result, index) => {
          if (result.status === "fulfilled") {
            loaded.push(result.value);
          } else {
            failedNames.push(validFiles[index].name);
          }
        });

        if (loaded.length > 0) {
          setPdfs((prev) => [...prev, ...loaded]);
          for (const item of loaded) {
            const order = nextOrderRef.current++;
            void persistTask(
              saveStoredPdf({
                id: item.id,
                name: item.name,
                pageCount: item.pageCount,
                blob: item.file,
                order,
              })
            );
          }
        }

        if (failedNames.length > 0) {
          setRejectedFiles((prev) => [...prev, ...failedNames]);
        }
      } finally {
        setLoadingCount((count) => Math.max(0, count - validFiles.length));
      }
    },
    [persistTask]
  );

  useEffect(() => {
    const handleDragEnter = (event: DragEvent) => {
      if (!hasFiles(event)) {
        return;
      }
      event.preventDefault();
      dragDepthRef.current += 1;
      setIsDragging(true);
    };

    const handleDragOver = (event: DragEvent) => {
      event.preventDefault();
      if (hasFiles(event) && event.dataTransfer) {
        event.dataTransfer.dropEffect = "copy";
      }
    };

    const handleDragLeave = (event: DragEvent) => {
      if (!hasFiles(event)) {
        return;
      }
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setIsDragging(false);
      }
    };

    const handleDrop = (event: DragEvent) => {
      event.preventDefault();
      dragDepthRef.current = 0;
      setIsDragging(false);
      const dropped = Array.from(event.dataTransfer?.files ?? []);
      if (dropped.length > 0) {
        void handleFiles(dropped);
      }
    };

    const resetDrag = () => {
      dragDepthRef.current = 0;
      setIsDragging(false);
    };

    window.addEventListener("dragenter", handleDragEnter);
    window.addEventListener("dragover", handleDragOver);
    window.addEventListener("dragleave", handleDragLeave);
    window.addEventListener("drop", handleDrop);
    window.addEventListener("dragend", resetDrag);
    window.addEventListener("blur", resetDrag);

    return () => {
      window.removeEventListener("dragenter", handleDragEnter);
      window.removeEventListener("dragover", handleDragOver);
      window.removeEventListener("dragleave", handleDragLeave);
      window.removeEventListener("drop", handleDrop);
      window.removeEventListener("dragend", resetDrag);
      window.removeEventListener("blur", resetDrag);
    };
  }, [handleFiles]);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
    };
  }, []);

  const handleResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        return;
      }

      event.preventDefault();
      resizeCleanupRef.current?.();

      const startX = event.clientX;
      const startWidth = sidebarWidth;

      setIsResizing(true);
      document.body.style.userSelect = "none";
      document.body.style.cursor = "col-resize";

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const nextWidth = startWidth + (moveEvent.clientX - startX);
        setSidebarWidth(
          Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, nextWidth))
        );
      };

      const cleanup = () => {
        setIsResizing(false);
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", cleanup);
        window.removeEventListener("pointercancel", cleanup);
        resizeCleanupRef.current = null;
      };

      resizeCleanupRef.current = cleanup;
      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", cleanup);
      window.addEventListener("pointercancel", cleanup);
    },
    [sidebarWidth]
  );

  const handleResizeReset = useCallback(() => {
    setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
  }, []);

  const handleCreateEmpty = useCallback(async () => {
    const file = await createEmptyPdfFile(getNextUntitledName(pdfsRef.current));
    setLoadingCount((count) => count + 1);
    try {
      const loaded = await createLoadedPdf(file);
      const order = nextOrderRef.current++;
      setPdfs((prev) => [...prev, { ...loaded, initialFit: "page" }]);
      setSelectedPdfId(loaded.id);
      void persistTask(
        saveStoredPdf({
          id: loaded.id,
          name: loaded.name,
          pageCount: loaded.pageCount,
          blob: loaded.file,
          order,
        })
      );
    } finally {
      setLoadingCount((count) => Math.max(0, count - 1));
    }
  }, [persistTask]);

  const handleAppendPage = useCallback(
    async (pdfId: string, width: number, height: number) => {
      const target = pdfsRef.current.find((item) => item.id === pdfId);
      if (!target) {
        return;
      }

      const updatedFile = await appendBlankPageToPdf(
        target.file,
        width,
        height
      );
      const nextPageCount = target.pageCount + 1;

      setPdfs((prev) =>
        prev.map((item) =>
          item.id === pdfId
            ? {
                ...item,
                file: updatedFile,
                pageCount: nextPageCount,
              }
            : item
        )
      );

      void persistTask(
        updateStoredPdf(pdfId, {
          blob: updatedFile,
          pageCount: nextPageCount,
        })
      );
    },
    [persistTask]
  );

  const handleDeletePage = useCallback(
    async (pdfId: string, pageNumber: number) => {
      const target = pdfsRef.current.find((item) => item.id === pdfId);
      if (!target) {
        return;
      }

      const result = await deletePageFromPdf(target.file, pageNumber);
      // Page 1 is the thumbnail; any change to it needs a new one.
      const thumbnailUrl =
        pageNumber === 1
          ? (await createLoadedPdf(result.file)).thumbnailUrl
          : target.thumbnailUrl;

      setPdfs((prev) =>
        prev.map((item) =>
          item.id === pdfId
            ? {
                ...item,
                file: result.file,
                pageCount: result.pageCount,
                thumbnailUrl,
              }
            : item
        )
      );

      void persistTask(
        updateStoredPdf(pdfId, {
          blob: result.file,
          pageCount: result.pageCount,
        })
      );
    },
    [persistTask]
  );

  const handleReplacePdfFile = useCallback(
    async (pdfId: string, updatedFile: File, editedPageNumber?: number) => {
      let nextThumbnailUrl: string | null = null;
      if (editedPageNumber === undefined || editedPageNumber === 1) {
        const refreshed = await createLoadedPdf(updatedFile);
        nextThumbnailUrl = refreshed.thumbnailUrl;
      }

      setPdfs((prev) =>
        prev.map((item) =>
          item.id === pdfId
            ? {
                ...item,
                file: updatedFile,
                thumbnailUrl: nextThumbnailUrl ?? item.thumbnailUrl,
              }
            : item
        )
      );

      void persistTask(updateStoredPdf(pdfId, { blob: updatedFile }));
    },
    [persistTask]
  );

  const handleRenamePdf = useCallback(
    (pdfId: string, rawName: string) => {
      const trimmed = rawName.trim().replace(/\.pdf$/i, "").trim();
      if (!trimmed) {
        return;
      }
      const nextName = `${trimmed}.pdf`;
      setPdfs((prev) =>
        prev.map((item) =>
          item.id === pdfId ? { ...item, name: nextName } : item
        )
      );
      void persistTask(updateStoredPdf(pdfId, { name: nextName }));
    },
    [persistTask]
  );

  const handleRemove = useCallback(
    async (id: string, anchor: HTMLElement) => {
      const target = pdfsRef.current.find((pdf) => pdf.id === id);
      if (!target) {
        return;
      }
      const confirmed = await confirm({
        title: `Remove ${middleTruncate(target.name, 24)}?`,
        fullTitle: `Remove ${target.name}?`,
        message: "Your original file isn't affected.",
        confirmLabel: "Remove",
        size: "mini-wide",
        anchor,
      });
      if (!confirmed) {
        return;
      }
      setPdfs((prev) => prev.filter((pdf) => pdf.id !== id));
      setSelectedPdfId((prev) => (prev === id ? null : prev));
      void persistTask(deleteStoredPdf(id));
    },
    [confirm, persistTask]
  );

  const handleDismissError = useCallback(() => {
    setRejectedFiles([]);
  }, []);

  const handleCloseInfo = useCallback(() => {
    writeSeenInfo();
    setIsInfoOpen(false);
  }, []);

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files ? Array.from(event.target.files) : [];
    if (selected.length > 0) {
      void handleFiles(selected);
    }
    event.target.value = "";
  };

  const selectedPdf = pdfs.find((pdf) => pdf.id === selectedPdfId) ?? null;
  const totalBytes = pdfs.reduce((sum, pdf) => sum + pdf.file.size, 0);

  const handlePrintPdf = useCallback(() => {
    if (!selectedPdf) {
      return;
    }

    printCleanupRef.current?.();

    const url = URL.createObjectURL(selectedPdf.file);
    const iframe = document.createElement("iframe");
    iframe.style.position = "fixed";
    iframe.style.right = "0";
    iframe.style.bottom = "0";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      iframe.remove();
      URL.revokeObjectURL(url);
      if (printCleanupRef.current === cleanup) {
        printCleanupRef.current = null;
      }
    };

    printCleanupRef.current = cleanup;

    iframe.onload = () => {
      const frameWindow = iframe.contentWindow;
      if (!frameWindow) {
        cleanup();
        return;
      }

      frameWindow.addEventListener("afterprint", cleanup, { once: true });
      frameWindow.focus();
      frameWindow.print();
    };

    iframe.src = url;
    document.body.appendChild(iframe);
  }, [selectedPdf]);

  return (
    <div className="app-shell">
      <PdfSidebar
        pdfs={pdfs}
        loadingCount={loadingCount}
        selectedId={selectedPdfId}
        width={sidebarWidth}
        isResizing={isResizing}
        onSelect={setSelectedPdfId}
        onImportClick={() => inputRef.current?.click()}
        onCreateEmpty={handleCreateEmpty}
        onRemove={handleRemove}
        onResizeStart={handleResizeStart}
        onResizeReset={handleResizeReset}
      />

      <main className="main-content">
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          multiple
          hidden
          onChange={handleInputChange}
        />

        {rejectedFiles.length > 0 && (
          <div className="error-banner" role="alert">
            <div>
              <strong>Rejected non-PDF or unreadable files:</strong>{" "}
              {rejectedFiles.join(", ")}
            </div>
            <button
              type="button"
              className="error-dismiss"
              onClick={handleDismissError}
            >
              Dismiss
            </button>
          </div>
        )}

        {storageError && (
          <div className="error-banner" role="alert">
            <div>
              <strong>Storage error:</strong> {storageError}
            </div>
            <button
              type="button"
              className="error-dismiss"
              onClick={() => setStorageError(null)}
            >
              Dismiss
            </button>
          </div>
        )}

        {selectedPdf && (
          <PdfViewer
            pdf={selectedPdf}
            onAppendPage={(width, height) =>
              handleAppendPage(selectedPdf.id, width, height)
            }
            onDeletePage={(pageNumber) =>
              handleDeletePage(selectedPdf.id, pageNumber)
            }
            onReplacePdfFile={(updatedFile, editedPageNumber) =>
              handleReplacePdfFile(selectedPdf.id, updatedFile, editedPageNumber)
            }
            onRename={(nextName) => handleRenamePdf(selectedPdf.id, nextName)}
          />
        )}
      </main>

      <ToolSidebar
        pdf={selectedPdf}
        onPrint={handlePrintPdf}
        onOpenInfo={() => setIsInfoOpen(true)}
      />

      <DropOverlay visible={isDragging} />

      <InfoModal
        open={isInfoOpen}
        onClose={handleCloseInfo}
        pdfCount={pdfs.length}
        totalBytes={totalBytes}
      />
    </div>
  );
}

export default App;
