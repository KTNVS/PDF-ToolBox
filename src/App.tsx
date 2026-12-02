import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { DropOverlay } from "./components/DropOverlay";
import { PdfSidebar } from "./components/PdfSidebar";
import { PdfViewer } from "./components/PdfViewer";
import { ToolSidebar } from "./components/ToolSidebar";
import type { LoadedPdf } from "./types/pdf";
import {
  appendBlankPageToPdf,
  createEmptyPdfFile,
  createLoadedPdf,
  isPdfFile,
} from "./utils/pdf";
import "./App.css";

const MIN_SIDEBAR_WIDTH = 110;
const MAX_SIDEBAR_WIDTH = 420;
const DEFAULT_SIDEBAR_WIDTH = 200;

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
  const [pdfs, setPdfs] = useState<LoadedPdf[]>([]);
  const [selectedPdfId, setSelectedPdfId] = useState<string | null>(null);
  const [rejectedFiles, setRejectedFiles] = useState<string[]>([]);
  const [loadingCount, setLoadingCount] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
  const [isResizing, setIsResizing] = useState(false);
  const dragDepthRef = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const printCleanupRef = useRef<(() => void) | null>(null);
  const pdfsRef = useRef<LoadedPdf[]>(pdfs);

  useEffect(() => {
    pdfsRef.current = pdfs;
  }, [pdfs]);

  useEffect(() => {
    return () => {
      printCleanupRef.current?.();
    };
  }, []);

  const handleFiles = useCallback(async (files: File[]) => {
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
      }

      if (failedNames.length > 0) {
        setRejectedFiles((prev) => [...prev, ...failedNames]);
      }
    } finally {
      setLoadingCount((count) => Math.max(0, count - validFiles.length));
    }
  }, []);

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

  const handleCreateEmpty = useCallback(async () => {
    const file = await createEmptyPdfFile(getNextUntitledName(pdfsRef.current));
    setLoadingCount((count) => count + 1);
    try {
      const loaded = await createLoadedPdf(file);
      setPdfs((prev) => [...prev, { ...loaded, initialFit: "page" }]);
      setSelectedPdfId(loaded.id);
    } finally {
      setLoadingCount((count) => Math.max(0, count - 1));
    }
  }, []);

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

      setPdfs((prev) =>
        prev.map((item) =>
          item.id === pdfId
            ? {
                ...item,
                file: updatedFile,
                pageCount: item.pageCount + 1,
              }
            : item
        )
      );
    },
    []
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
    },
    []
  );

  const handleRenamePdf = useCallback((pdfId: string, rawName: string) => {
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
  }, []);

  const handleRemove = useCallback((id: string) => {
    setPdfs((prev) => prev.filter((pdf) => pdf.id !== id));
    setSelectedPdfId((prev) => (prev === id ? null : prev));
  }, []);

  const handleDismissError = useCallback(() => {
    setRejectedFiles([]);
  }, []);

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files ? Array.from(event.target.files) : [];
    if (selected.length > 0) {
      void handleFiles(selected);
    }
    event.target.value = "";
  };

  const selectedPdf = pdfs.find((pdf) => pdf.id === selectedPdfId) ?? null;

  const handleDownloadPdf = useCallback(() => {
    if (!selectedPdf) {
      return;
    }

    const url = URL.createObjectURL(selectedPdf.file);
    const link = document.createElement("a");
    link.href = url;
    link.download = selectedPdf.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  }, [selectedPdf]);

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

        {selectedPdf && (
          <PdfViewer
            pdf={selectedPdf}
            onAppendPage={(width, height) =>
              handleAppendPage(selectedPdf.id, width, height)
            }
            onReplacePdfFile={(updatedFile, editedPageNumber) =>
              handleReplacePdfFile(selectedPdf.id, updatedFile, editedPageNumber)
            }
            onRename={(nextName) => handleRenamePdf(selectedPdf.id, nextName)}
          />
        )}
      </main>

      <ToolSidebar
        disabled={!selectedPdf}
        onDownload={handleDownloadPdf}
        onPrint={handlePrintPdf}
      />

      <DropOverlay visible={isDragging} />
    </div>
  );
}

export default App;
