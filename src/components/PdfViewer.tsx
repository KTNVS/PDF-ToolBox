import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  RenderTask,
} from "pdfjs-dist";
import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import type { LoadedPdf } from "../types/pdf";
import { loadPdfDocument } from "../utils/pdf";

const MIN_SCALE = 0.25;
const MAX_SCALE = 4;

interface PageSize {
  width: number;
  height: number;
}

function clampScale(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
}

interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  fallbackSize: PageSize;
  scrollRootRef: RefObject<HTMLDivElement | null>;
}

function PdfPageCanvas({
  pdfDoc,
  pageNumber,
  scale,
  fallbackSize,
  scrollRootRef,
}: PdfPageCanvasProps) {
  const pageRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const [isNearViewport, setIsNearViewport] = useState(pageNumber <= 2);
  const [pageSize, setPageSize] = useState<PageSize>(fallbackSize);

  useEffect(() => {
    setPageSize(fallbackSize);
  }, [fallbackSize]);

  useEffect(() => {
    const element = pageRef.current;
    if (!element) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setIsNearViewport(entry.isIntersecting);
        }
      },
      {
        root: scrollRootRef.current,
        rootMargin: "800px 0px",
      }
    );

    observer.observe(element);
    return () => observer.disconnect();
  }, [scrollRootRef]);

  useEffect(() => {
    if (!isNearViewport) {
      return;
    }

    let cancelled = false;
    let renderTask: RenderTask | null = null;

    const renderPage = async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) {
          return;
        }

        const baseViewport = page.getViewport({ scale: 1 });
        setPageSize((prev) => {
          if (
            prev.width === baseViewport.width &&
            prev.height === baseViewport.height
          ) {
            return prev;
          }
          return { width: baseViewport.width, height: baseViewport.height };
        });

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const renderViewport = page.getViewport({ scale: scale * dpr });

        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.floor(renderViewport.width));
        canvas.height = Math.max(1, Math.floor(renderViewport.height));
        canvas.style.width = "100%";
        canvas.style.height = "100%";
        canvas.style.display = "block";

        const canvasContext = canvas.getContext("2d");
        if (!canvasContext) {
          return;
        }

        renderTask = page.render({
          canvasContext,
          viewport: renderViewport,
          canvas,
        });

        await renderTask.promise;

        if (!cancelled && canvasHostRef.current) {
          canvasHostRef.current.replaceChildren(canvas);
        }
      } catch (err) {
        if (err instanceof Error && err.name === "RenderingCancelledException") {
          return;
        }
      }
    };

    void renderPage();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdfDoc, pageNumber, scale, isNearViewport]);

  return (
    <div
      ref={pageRef}
      className="viewer-page"
      style={{
        width: Math.round(pageSize.width * scale),
        height: Math.round(pageSize.height * scale),
      }}
    >
      <div ref={canvasHostRef} className="viewer-page-canvas-host" />
    </div>
  );
}

interface PdfViewerProps {
  pdf: LoadedPdf;
}

export function PdfViewer({ pdf }: PdfViewerProps) {
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState(pdf.pageCount);
  const [defaultPageSize, setDefaultPageSize] = useState<PageSize>({
    width: 612,
    height: 792,
  });
  const [scale, setScale] = useState(1);
  const [isPanning, setIsPanning] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const panCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    let cancelled = false;
    let loadingTask: PDFDocumentLoadingTask | null = null;

    setPdfDoc(null);
    setPageCount(pdf.pageCount);
    setScale(1);
    setLoadError(null);

    if (viewportRef.current) {
      viewportRef.current.scrollTo(0, 0);
    }

    const load = async () => {
      try {
        loadingTask = await loadPdfDocument(pdf.file);
        if (cancelled) {
          void loadingTask.destroy();
          return;
        }

        const doc = await loadingTask.promise;
        if (cancelled) {
          return;
        }

        const firstPage = await doc.getPage(1);
        if (cancelled) {
          return;
        }

        const viewport = firstPage.getViewport({ scale: 1 });
        setDefaultPageSize({
          width: viewport.width,
          height: viewport.height,
        });
        setPageCount(doc.numPages);
        setPdfDoc(doc);
      } catch (err) {
        if (!cancelled) {
          setLoadError(
            err instanceof Error ? err.message : "Failed to load PDF"
          );
        }
      }
    };

    void load();

    return () => {
      cancelled = true;
      void loadingTask?.destroy();
    };
  }, [pdf]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) {
      return;
    }

    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) {
        return;
      }

      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      setScale((prev) => clampScale(prev * factor));
    };

    viewport.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      viewport.removeEventListener("wheel", handleWheel);
    };
  }, []);

  useEffect(() => {
    return () => {
      panCleanupRef.current?.();
    };
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }

    const viewport = viewportRef.current;
    if (!viewport) {
      return;
    }

    panCleanupRef.current?.();

    const startX = event.clientX;
    const startY = event.clientY;
    const startScrollLeft = viewport.scrollLeft;
    const startScrollTop = viewport.scrollTop;

    setIsPanning(true);

    const handlePointerMove = (moveEvent: PointerEvent) => {
      viewport.scrollLeft = startScrollLeft - (moveEvent.clientX - startX);
      viewport.scrollTop = startScrollTop - (moveEvent.clientY - startY);
    };

    const cleanup = () => {
      setIsPanning(false);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      panCleanupRef.current = null;
    };

    panCleanupRef.current = cleanup;
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  };

  const handleFitWidth = () => {
    const viewport = viewportRef.current;
    if (!viewport || defaultPageSize.width <= 0) {
      return;
    }
    const availableWidth = Math.max(120, viewport.clientWidth - 48);
    setScale(clampScale(availableWidth / defaultPageSize.width));
  };

  const pageNumbers = Array.from({ length: pageCount }, (_, i) => i + 1);

  return (
    <div className="viewer">
      <div className="viewer-toolbar">
        <div className="viewer-meta">
          <span className="viewer-title" title={pdf.name}>
            {pdf.name}
          </span>
          <span className="viewer-pages-count">
            {pageCount} {pageCount === 1 ? "page" : "pages"}
          </span>
        </div>

        <div className="viewer-controls">
          <button
            type="button"
            className="viewer-btn"
            onClick={() => setScale((prev) => clampScale(prev - 0.25))}
            disabled={scale <= MIN_SCALE}
            aria-label="Zoom out"
          >
            −
          </button>
          <button
            type="button"
            className="viewer-btn viewer-zoom-label"
            onClick={() => setScale(1)}
            aria-label="Reset zoom"
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            className="viewer-btn"
            onClick={() => setScale((prev) => clampScale(prev + 0.25))}
            disabled={scale >= MAX_SCALE}
            aria-label="Zoom in"
          >
            +
          </button>
          <button
            type="button"
            className="viewer-btn"
            onClick={handleFitWidth}
          >
            Fit
          </button>
        </div>
      </div>

      <div
        ref={viewportRef}
        className={
          isPanning
            ? "viewer-viewport viewer-viewport-panning"
            : "viewer-viewport"
        }
        onPointerDown={handlePointerDown}
      >
        {loadError ? (
          <div className="viewer-status">Failed to render PDF: {loadError}</div>
        ) : !pdfDoc ? (
          <div className="viewer-status">Loading PDF...</div>
        ) : (
          <div className="viewer-pages">
            {pageNumbers.map((pageNumber) => (
              <PdfPageCanvas
                key={`${pdf.id}-${pageNumber}`}
                pdfDoc={pdfDoc}
                pageNumber={pageNumber}
                scale={scale}
                fallbackSize={defaultPageSize}
                scrollRootRef={viewportRef}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
