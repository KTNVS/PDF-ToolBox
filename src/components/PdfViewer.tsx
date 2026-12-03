import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  RenderTask,
} from "pdfjs-dist";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  type SubmitEvent as ReactSubmitEvent,
} from "react";
import type { EditableItem, ParsedPageData } from "../types/editor";
import type { LoadedPdf } from "../types/pdf";
import {
  applyPageEditsToPdf,
  isItemModified,
  parsePageElements,
} from "../utils/mupdfEditor";
import { loadPdfDocument } from "../utils/pdf";
import { useConfirm } from "./ConfirmDialog";
import { Icon } from "./Icon";
import { PageEditOverlay } from "./PageEditOverlay";

const MIN_SCALE = 0.25;
const MAX_SCALE = 4;
const PAGE_GAP = 16;

interface PageSize {
  width: number;
  height: number;
}

function clampScale(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
}

function revokeParsedPages(pages: Record<number, ParsedPageData>) {
  for (const pageData of Object.values(pages)) {
    for (const item of pageData.items) {
      if (item.kind === "image") {
        URL.revokeObjectURL(item.previewUrl);
      }
    }
  }
}

interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  fallbackSize: PageSize;
  scrollRootRef: RefObject<HTMLDivElement | null>;
  onNearViewport: (pageNumber: number) => void;
  onMount: (pageNumber: number, element: HTMLDivElement | null) => void;
  onSizeResolved: (pageNumber: number, size: PageSize) => void;
  editOverlay?: ReactNode;
  onDelete?: (anchor: HTMLElement) => void;
  deleteDisabled?: boolean;
  deleteTitle?: string;
}

function PdfPageCanvas({
  pdfDoc,
  pageNumber,
  scale,
  fallbackSize,
  scrollRootRef,
  onNearViewport,
  onMount,
  onSizeResolved,
  editOverlay,
  onDelete,
  deleteDisabled,
  deleteTitle,
}: PdfPageCanvasProps) {
  const pageRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const [isNearViewport, setIsNearViewport] = useState(pageNumber <= 2);
  const [pageSize, setPageSize] = useState<PageSize>(fallbackSize);

  useEffect(() => {
    setPageSize(fallbackSize);
  }, [fallbackSize]);

  useEffect(() => {
    onMount(pageNumber, pageRef.current);
    return () => {
      onMount(pageNumber, null);
    };
  }, [pageNumber, onMount]);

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
    if (isNearViewport) {
      onNearViewport(pageNumber);
    }
  }, [isNearViewport, pageNumber, onNearViewport]);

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
        const resolvedSize = {
          width: baseViewport.width,
          height: baseViewport.height,
        };
        onSizeResolved(pageNumber, resolvedSize);
        setPageSize((prev) => {
          if (
            prev.width === resolvedSize.width &&
            prev.height === resolvedSize.height
          ) {
            return prev;
          }
          return resolvedSize;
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
  }, [pdfDoc, pageNumber, scale, isNearViewport, onSizeResolved]);

  return (
    <div
      ref={pageRef}
      className="viewer-page"
      style={{
        width: Math.floor(pageSize.width * scale),
        height: Math.floor(pageSize.height * scale),
      }}
    >
      <div ref={canvasHostRef} className="viewer-page-canvas-host" />
      {editOverlay}
      {onDelete && (
        <button
          type="button"
          className="tile-remove viewer-page-remove"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onDelete(event.currentTarget);
          }}
          disabled={deleteDisabled}
          title={deleteTitle}
          aria-label={`Delete page ${pageNumber}`}
        >
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}

interface PdfViewerProps {
  pdf: LoadedPdf;
  onAppendPage: (width: number, height: number) => Promise<void>;
  onDeletePage: (pageNumber: number) => Promise<void>;
  onReplacePdfFile: (
    updatedFile: File,
    editedPageNumber?: number
  ) => Promise<void>;
  onRename: (nextName: string) => void;
}

export function PdfViewer({
  pdf,
  onAppendPage,
  onDeletePage,
  onReplacePdfFile,
  onRename,
}: PdfViewerProps) {
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState(pdf.pageCount);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleInput, setTitleInput] = useState("");
  const [defaultPageSize, setDefaultPageSize] = useState<PageSize>({
    width: 612,
    height: 792,
  });
  const [lastPageSize, setLastPageSize] = useState<PageSize>({
    width: 612,
    height: 792,
  });
  const [scale, setScale] = useState(1);
  const [isZoomMenuOpen, setIsZoomMenuOpen] = useState(false);
  const [zoomInput, setZoomInput] = useState("100");
  const [isPanning, setIsPanning] = useState(false);
  const confirm = useConfirm();
  const [isAddingPage, setIsAddingPage] = useState(false);
  const [deletingPage, setDeletingPage] = useState<number | null>(null);
  const [canStepPrev, setCanStepPrev] = useState(false);
  const [canStepNext, setCanStepNext] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [parsedPages, setParsedPages] = useState<
    Record<number, ParsedPageData>
  >({});
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [isApplyingEdits, setIsApplyingEdits] = useState(false);

  const viewportRef = useRef<HTMLDivElement>(null);
  const zoomMenuRef = useRef<HTMLDivElement>(null);
  const panCleanupRef = useRef<(() => void) | null>(null);
  const pageElementsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const pageSizesRef = useRef<Map<number, PageSize>>(new Map());
  const pageCountRef = useRef(pageCount);
  const isEditingPageRef = useRef(false);
  const pendingSnapPageRef = useRef<number | null>(null);
  const pendingRefitModeRef = useRef<"width" | "page" | null>(null);
  // Zooming keeps one point fixed on screen: the spot on `page` at fraction
  // (fx, fy) of its size stays under (clientX, clientY) once `scale` applies.
  const pendingZoomAnchorRef = useRef<{
    page: number;
    fx: number;
    fy: number;
    clientX: number;
    clientY: number;
    scale: number;
  } | null>(null);
  const scaleRef = useRef(1);
  const loadedPdfIdRef = useRef<string | null>(null);
  const activeLoadingTaskRef = useRef<PDFDocumentLoadingTask | null>(null);
  const parsedPagesRef = useRef<Record<number, ParsedPageData>>(parsedPages);
  const parsingInFlightRef = useRef<Set<number>>(new Set());
  const parseSessionRef = useRef(0);

  useEffect(() => {
    pageCountRef.current = pageCount;
  }, [pageCount]);

  // Deleting pages can leave the current page past the end.
  useEffect(() => {
    if (currentPage > pageCount) {
      setCurrentPage(pageCount);
      setPageInput(String(pageCount));
    }
  }, [currentPage, pageCount]);

  useEffect(() => {
    parsedPagesRef.current = parsedPages;
  }, [parsedPages]);

  useEffect(() => {
    return () => {
      void activeLoadingTaskRef.current?.destroy();
      activeLoadingTaskRef.current = null;
      revokeParsedPages(parsedPagesRef.current);
    };
  }, []);

  const clearParsedPages = useCallback(() => {
    parseSessionRef.current += 1;
    parsingInFlightRef.current.clear();
    setSelectedItemId(null);
    setParsedPages((prev) => {
      revokeParsedPages(prev);
      return {};
    });
  }, []);

  const ensurePageParsed = useCallback(
    async (targetPageNumber: number) => {
      if (
        // After a page is deleted, pdf.file already has fewer pages while the
        // viewer still shows the old ones until the new document loads.
        targetPageNumber > pdf.pageCount ||
        parsedPagesRef.current[targetPageNumber] ||
        parsingInFlightRef.current.has(targetPageNumber)
      ) {
        return;
      }

      const session = parseSessionRef.current;
      parsingInFlightRef.current.add(targetPageNumber);

      try {
        const parsed = await parsePageElements(pdf.file, targetPageNumber);
        if (session !== parseSessionRef.current) {
          for (const item of parsed.items) {
            if (item.kind === "image") {
              URL.revokeObjectURL(item.previewUrl);
            }
          }
          return;
        }

        setParsedPages((prev) => ({
          ...prev,
          [targetPageNumber]: parsed,
        }));
      } catch (err) {
        if (session === parseSessionRef.current) {
          setLoadError(
            err instanceof Error ? err.message : "Failed to parse page"
          );
        }
      } finally {
        parsingInFlightRef.current.delete(targetPageNumber);
      }
    },
    [pdf.file, pdf.pageCount]
  );

  useEffect(() => {
    if (pdfDoc) {
      void ensurePageParsed(currentPage);
    }
  }, [pdfDoc, currentPage, ensurePageParsed]);

  const updateScrollNavState = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) {
      setCanStepPrev(false);
      setCanStepNext(false);
      return;
    }

    const maxScrollTop = Math.max(
      0,
      viewport.scrollHeight - viewport.clientHeight
    );
    setCanStepPrev(viewport.scrollTop > 1);
    setCanStepNext(viewport.scrollTop < maxScrollTop - 1);
  }, []);

  const computeFitScale = useCallback(
    (modeValue: "width" | "page", size: PageSize): number | null => {
      const viewport = viewportRef.current;
      if (!viewport || size.width <= 0 || size.height <= 0) {
        return null;
      }

      const availableWidth = Math.max(120, viewport.clientWidth);
      if (modeValue === "width") {
        return clampScale(availableWidth / size.width);
      }

      const availableHeight = Math.max(120, viewport.clientHeight - PAGE_GAP * 2);
      return clampScale(
        Math.min(availableWidth / size.width, availableHeight / size.height)
      );
    },
    []
  );

  const handlePageMount = useCallback(
    (pageNumber: number, element: HTMLDivElement | null) => {
      if (element) {
        pageElementsRef.current.set(pageNumber, element);
      } else {
        pageElementsRef.current.delete(pageNumber);
      }
    },
    []
  );

  const handlePageSizeResolved = useCallback(
    (pageNumber: number, size: PageSize) => {
      pageSizesRef.current.set(pageNumber, size);
      if (pageNumber === pageCountRef.current) {
        setLastPageSize((prev) => {
          if (prev.width === size.width && prev.height === size.height) {
            return prev;
          }
          return size;
        });
      }
    },
    []
  );

  useEffect(() => {
    let cancelled = false;
    let nextLoadingTask: PDFDocumentLoadingTask | null = null;
    const isNewPdf = loadedPdfIdRef.current !== pdf.id;

    clearParsedPages();

    if (isNewPdf) {
      const previousTask = activeLoadingTaskRef.current;
      activeLoadingTaskRef.current = null;
      void previousTask?.destroy();

      setPdfDoc(null);
      setPageCount(pdf.pageCount);
      setCurrentPage(1);
      setPageInput("1");
      setIsEditingTitle(false);
      setScale(1);
      setZoomInput("100");
      setIsZoomMenuOpen(false);
      setCanStepPrev(false);
      setCanStepNext(false);
      setLoadError(null);
      pendingRefitModeRef.current = null;
      pendingSnapPageRef.current = null;
      pageElementsRef.current.clear();
      pageSizesRef.current.clear();

      if (viewportRef.current) {
        viewportRef.current.scrollTo(0, 0);
      }
    }

    const load = async () => {
      try {
        nextLoadingTask = await loadPdfDocument(pdf.file);
        if (cancelled) {
          void nextLoadingTask.destroy();
          return;
        }

        const doc = await nextLoadingTask.promise;
        if (cancelled) {
          void nextLoadingTask.destroy();
          return;
        }

        const firstPage = await doc.getPage(1);
        if (cancelled) {
          void nextLoadingTask.destroy();
          return;
        }

        const firstViewport = firstPage.getViewport({ scale: 1 });
        const firstSize = {
          width: firstViewport.width,
          height: firstViewport.height,
        };

        let lastSize = firstSize;
        if (doc.numPages > 1) {
          const lastPage = await doc.getPage(doc.numPages);
          if (cancelled) {
            void nextLoadingTask.destroy();
            return;
          }
          const lastViewport = lastPage.getViewport({ scale: 1 });
          lastSize = {
            width: lastViewport.width,
            height: lastViewport.height,
          };
          pageSizesRef.current.set(doc.numPages, lastSize);
        }

        pageSizesRef.current.set(1, firstSize);

        const previousTask = activeLoadingTaskRef.current;
        activeLoadingTaskRef.current = nextLoadingTask;
        loadedPdfIdRef.current = pdf.id;

        setDefaultPageSize(firstSize);
        setLastPageSize(lastSize);
        setPageCount(doc.numPages);

        if (isNewPdf && pdf.initialFit === "page") {
          const fitScale = computeFitScale("page", firstSize);
          if (fitScale !== null) {
            pendingRefitModeRef.current = "page";
            pendingSnapPageRef.current = 1;
            setScale(fitScale);
          }
        }

        setPdfDoc(doc);

        if (previousTask && previousTask !== nextLoadingTask) {
          void previousTask.destroy();
        }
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
    };
  }, [
    pdf.id,
    pdf.file,
    pdf.pageCount,
    pdf.initialFit,
    computeFitScale,
    clearParsedPages,
  ]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) {
      return;
    }

    let rafId = 0;

    const updateCurrentPageFromScroll = () => {
      rafId = 0;
      updateScrollNavState();

      if (pageElementsRef.current.size === 0) {
        return;
      }

      const viewportRect = viewport.getBoundingClientRect();
      const viewportCenterY = viewportRect.top + viewport.clientHeight / 2;
      let closestPage = 1;
      let minDistance = Number.POSITIVE_INFINITY;

      for (const [pageNumber, element] of pageElementsRef.current.entries()) {
        const rect = element.getBoundingClientRect();
        const pageCenterY = rect.top + rect.height / 2;
        const distance = Math.abs(pageCenterY - viewportCenterY);
        if (distance < minDistance) {
          minDistance = distance;
          closestPage = pageNumber;
        }
      }

      setCurrentPage(closestPage);
      if (!isEditingPageRef.current) {
        setPageInput(String(closestPage));
      }
    };

    const handleScroll = () => {
      if (rafId !== 0) {
        return;
      }
      rafId = window.requestAnimationFrame(updateCurrentPageFromScroll);
    };

    viewport.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      viewport.removeEventListener("scroll", handleScroll);
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [updateScrollNavState]);

  useEffect(() => {
    scaleRef.current = scale;
  }, [scale]);

  /**
   * Zooms to `nextScale` keeping the point under `anchor` (client coords) in
   * place; without an anchor, the centre of the viewport stays put.
   */
  const zoomTo = useCallback(
    (nextScale: number, anchor?: { x: number; y: number }) => {
      const target = clampScale(nextScale);
      if (Math.abs(target - scaleRef.current) < 0.0001) {
        return;
      }

      const viewport = viewportRef.current;
      if (viewport) {
        const viewportRect = viewport.getBoundingClientRect();
        const clientX = anchor?.x ?? viewportRect.left + viewportRect.width / 2;
        const clientY = anchor?.y ?? viewportRect.top + viewportRect.height / 2;

        // The page under the point, or the vertically nearest one (in a gap).
        let best: { page: number; rect: DOMRect; distance: number } | null = null;
        for (const [page, element] of pageElementsRef.current) {
          const rect = element.getBoundingClientRect();
          const distance =
            clientY < rect.top
              ? rect.top - clientY
              : clientY > rect.bottom
                ? clientY - rect.bottom
                : 0;
          if (!best || distance < best.distance) {
            best = { page, rect, distance };
          }
        }

        pendingZoomAnchorRef.current =
          best && best.rect.width > 0 && best.rect.height > 0
            ? {
                page: best.page,
                fx: (clientX - best.rect.left) / best.rect.width,
                fy: (clientY - best.rect.top) / best.rect.height,
                clientX,
                clientY,
                scale: target,
              }
            : null;
      }

      scaleRef.current = target;
      setScale(target);
    },
    []
  );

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
      zoomTo(scaleRef.current * factor, {
        x: event.clientX,
        y: event.clientY,
      });
    };

    viewport.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      viewport.removeEventListener("wheel", handleWheel);
    };
  }, [zoomTo]);

  useEffect(() => {
    return () => {
      panCleanupRef.current?.();
    };
  }, []);

  const scrollToPageTop = useCallback((targetPage: number) => {
    const viewport = viewportRef.current;
    const element = pageElementsRef.current.get(targetPage);

    if (viewport && element) {
      const viewportRect = viewport.getBoundingClientRect();
      const targetRect = element.getBoundingClientRect();
      viewport.scrollTop += targetRect.top - viewportRect.top - PAGE_GAP;
    }
  }, []);

  useLayoutEffect(() => {
    const zoomAnchor = pendingZoomAnchorRef.current;
    if (zoomAnchor && Math.abs(zoomAnchor.scale - scale) < 0.0001) {
      pendingZoomAnchorRef.current = null;
      const viewport = viewportRef.current;
      const element = pageElementsRef.current.get(zoomAnchor.page);
      if (viewport && element) {
        const rect = element.getBoundingClientRect();
        viewport.scrollLeft +=
          rect.left + zoomAnchor.fx * rect.width - zoomAnchor.clientX;
        viewport.scrollTop +=
          rect.top + zoomAnchor.fy * rect.height - zoomAnchor.clientY;
      }
    }

    const pendingMode = pendingRefitModeRef.current;
    if (pendingMode !== null) {
      pendingRefitModeRef.current = null;
      const activeSize =
        pageSizesRef.current.get(currentPage) ?? defaultPageSize;
      const refinedScale = computeFitScale(pendingMode, activeSize);

      if (refinedScale !== null && Math.abs(refinedScale - scale) > 0.001) {
        setScale(refinedScale);
        return;
      }
    }

    const snapPage = pendingSnapPageRef.current;
    if (snapPage !== null) {
      pendingSnapPageRef.current = null;
      scrollToPageTop(snapPage);
    }

    updateScrollNavState();
  }, [
    pdfDoc,
    pageCount,
    scale,
    currentPage,
    defaultPageSize,
    computeFitScale,
    scrollToPageTop,
    updateScrollNavState,
  ]);

  const stepPage = useCallback(
    (direction: -1 | 1) => {
      const viewport = viewportRef.current;
      if (!viewport || !pdfDoc) {
        return;
      }

      let stepPageNumber =
        direction === 1 ? currentPage : Math.max(1, currentPage - 1);

      if (direction === -1 && currentPage === pageCount) {
        const lastPageEl = pageElementsRef.current.get(pageCount);
        if (
          lastPageEl &&
          lastPageEl.getBoundingClientRect().top <
            viewport.getBoundingClientRect().top
        ) {
          stepPageNumber = pageCount;
        }
      }

      const renderedHeight =
        pageElementsRef.current.get(stepPageNumber)?.offsetHeight;
      const baseHeight =
        pageSizesRef.current.get(stepPageNumber)?.height ??
        defaultPageSize.height;
      const stepHeight = renderedHeight ?? Math.round(baseHeight * scale);
      const maxScrollTop = Math.max(
        0,
        viewport.scrollHeight - viewport.clientHeight
      );
      const nextScrollTop = Math.min(
        maxScrollTop,
        Math.max(0, viewport.scrollTop + direction * (stepHeight + PAGE_GAP))
      );

      viewport.scrollTop = nextScrollTop;
    },
    [pdfDoc, currentPage, pageCount, defaultPageSize.height, scale]
  );

  const handleUpdateItem = useCallback(
    (
      pageNumber: number,
      itemId: string,
      updater: (item: EditableItem) => EditableItem
    ) => {
      setParsedPages((prev) => {
        const pageData = prev[pageNumber];
        if (!pageData) {
          return prev;
        }
        return {
          ...prev,
          [pageNumber]: {
            ...pageData,
            items: pageData.items.map((item) =>
              item.id === itemId ? updater(item) : item
            ),
          },
        };
      });
    },
    []
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }

      const target = event.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable
      ) {
        return;
      }

      if (
        selectedItemId &&
        (event.key === "Delete" || event.key === "Backspace")
      ) {
        event.preventDefault();
        setParsedPages((prev) => {
          const next: Record<number, ParsedPageData> = {};
          for (const [key, pageData] of Object.entries(prev)) {
            const pageNum = Number(key);
            next[pageNum] = {
              ...pageData,
              items: pageData.items.map((item) =>
                item.id === selectedItemId ? { ...item, deleted: true } : item
              ),
            };
          }
          return next;
        });
        setSelectedItemId(null);
        return;
      }

      if (event.key === "ArrowRight") {
        event.preventDefault();
        stepPage(1);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        stepPage(-1);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [stepPage, selectedItemId]);

  const teleportToPage = useCallback(
    (targetPage: number) => {
      const clamped = Math.min(pageCount, Math.max(1, targetPage));
      scrollToPageTop(clamped);
      setCurrentPage(clamped);
      setPageInput(String(clamped));
    },
    [pageCount, scrollToPageTop]
  );

  const handlePageInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    if (value === "") {
      setPageInput("");
      return;
    }

    if (!/^[1-9]\d*$/.test(value)) {
      return;
    }

    if (Number(value) > pageCount) {
      return;
    }

    setPageInput(value);
  };

  const commitPageInput = () => {
    isEditingPageRef.current = false;
    if (pageInput === "") {
      setPageInput(String(currentPage));
      return;
    }

    const parsed = Number(pageInput);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= pageCount) {
      teleportToPage(parsed);
    } else {
      setPageInput(String(currentPage));
    }
  };

  const handlePageInputKeyDown = (
    event: ReactKeyboardEvent<HTMLInputElement>
  ) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commitPageInput();
      event.currentTarget.blur();
    } else if (event.key === "Escape") {
      isEditingPageRef.current = false;
      setPageInput(String(currentPage));
      event.currentTarget.blur();
    }
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 2) {
      return;
    }

    event.preventDefault();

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
    const activeSize =
      pageSizesRef.current.get(currentPage) ?? defaultPageSize;
    const nextScale = computeFitScale("width", activeSize);
    if (nextScale === null) {
      return;
    }

    pendingRefitModeRef.current = "width";
    setScale(nextScale);
  };

  const handleFitPage = () => {
    const activeSize =
      pageSizesRef.current.get(currentPage) ?? defaultPageSize;
    const nextScale = computeFitScale("page", activeSize);
    if (nextScale === null) {
      return;
    }

    if (Math.abs(nextScale - scale) < 0.0001) {
      scrollToPageTop(currentPage);
      return;
    }

    pendingRefitModeRef.current = "page";
    pendingSnapPageRef.current = currentPage;
    setScale(nextScale);
  };

  const handleAddPage = async () => {
    if (isAddingPage) {
      return;
    }
    setIsAddingPage(true);
    try {
      await onAppendPage(lastPageSize.width, lastPageSize.height);
    } finally {
      setIsAddingPage(false);
    }
  };

  const hasUnsavedEdits = Object.values(parsedPages).some((pageData) =>
    pageData.items.some(isItemModified)
  );

  const handleDeletePage = async (pageNumber: number, anchor: HTMLElement) => {
    if (deletingPage !== null || hasUnsavedEdits || isApplyingEdits) {
      return;
    }
    const confirmed = await confirm({
      title: `Delete page ${pageNumber}?`,
      confirmLabel: "Delete",
      anchor,
    });
    if (!confirmed) {
      return;
    }
    setDeletingPage(pageNumber);
    try {
      // Page numbers after this one shift down; cached sizes are stale.
      pageSizesRef.current.clear();
      await onDeletePage(pageNumber);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to delete page");
    } finally {
      setDeletingPage(null);
    }
  };

  const pageDeleteBlocked =
    deletingPage !== null || hasUnsavedEdits || isApplyingEdits;

  const handleApplyEdits = async () => {
    if (isApplyingEdits || !hasUnsavedEdits) {
      return;
    }

    const editedPages = Object.entries(parsedPages)
      .map(([key, data]) => ({ pageNumber: Number(key), data }))
      .filter(({ data }) => data.items.some(isItemModified))
      .sort((a, b) => a.pageNumber - b.pageNumber);

    if (editedPages.length === 0) {
      return;
    }

    setIsApplyingEdits(true);
    try {
      let nextFile = pdf.file;
      for (const entry of editedPages) {
        nextFile = await applyPageEditsToPdf(
          nextFile,
          entry.pageNumber,
          entry.data.bounds,
          entry.data.items
        );
      }

      const firstEditedPage = editedPages.some((p) => p.pageNumber === 1)
        ? 1
        : editedPages[0].pageNumber;

      clearParsedPages();
      await onReplacePdfFile(nextFile, firstEditedPage);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "Failed to apply edits"
      );
    } finally {
      setIsApplyingEdits(false);
    }
  };

  const handleCancelEdits = () => {
    clearParsedPages();
    if (pdfDoc) {
      void ensurePageParsed(currentPage);
    }
  };

  useEffect(() => {
    if (!isZoomMenuOpen) {
      return;
    }

    const handlePointerDownOutside = (event: PointerEvent) => {
      if (
        zoomMenuRef.current &&
        !zoomMenuRef.current.contains(event.target as Node)
      ) {
        setIsZoomMenuOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsZoomMenuOpen(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDownOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDownOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [isZoomMenuOpen]);

  const handleZoomInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    if (value === "" || /^\d{0,3}$/.test(value)) {
      setZoomInput(value);
    }
  };

  const handleZoomSubmit = (event: ReactSubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = Number(zoomInput);
    if (Number.isFinite(parsed) && parsed > 0) {
      zoomTo(parsed / 100);
    }
    setIsZoomMenuOpen(false);
  };

  const toggleZoomMenu = () => {
    setIsZoomMenuOpen((open) => {
      const next = !open;
      if (next) {
        setZoomInput(String(Math.round(scale * 100)));
      }
      return next;
    });
  };

  const commitTitleEdit = () => {
    if (titleInput.trim().length > 0) {
      onRename(titleInput);
    }
    setIsEditingTitle(false);
  };

  const handleTitleKeyDown = (
    event: ReactKeyboardEvent<HTMLInputElement>
  ) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commitTitleEdit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      setIsEditingTitle(false);
    }
  };

  const pageNumbers = Array.from({ length: pageCount }, (_, i) => i + 1);

  return (
    <div className="viewer">
      <div className="viewer-toolbar">
        <div className="viewer-meta">
          {isEditingTitle ? (
            <input
              type="text"
              className="viewer-title-input"
              value={titleInput}
              autoFocus
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setTitleInput(event.target.value)}
              onBlur={commitTitleEdit}
              onKeyDown={handleTitleKeyDown}
              aria-label="PDF name"
            />
          ) : (
            <span
              className="viewer-title"
              title={pdf.name}
              onDoubleClick={() => {
                setTitleInput(pdf.name.replace(/\.pdf$/i, ""));
                setIsEditingTitle(true);
              }}
            >
              {pdf.name}
            </span>
          )}

          <div className="viewer-page-nav">
            <button
              type="button"
              className="viewer-page-step"
              onClick={() => stepPage(-1)}
              disabled={!pdfDoc || !canStepPrev}
              aria-label="Previous page"
            >
              <Icon name="chevron-left" />
            </button>
            <label className="viewer-page-field">
              <input
                type="text"
                inputMode="numeric"
                className="viewer-page-input"
                style={{ width: `${Math.max(1, String(pageCount).length)}ch` }}
                value={pageInput}
                onChange={handlePageInputChange}
                onFocus={(event) => {
                  isEditingPageRef.current = true;
                  event.currentTarget.select();
                }}
                onBlur={commitPageInput}
                onKeyDown={handlePageInputKeyDown}
                aria-label="Page number"
              />
              <span className="viewer-page-total">
                <span aria-hidden="true">/</span> {pageCount}
              </span>
            </label>
            <button
              type="button"
              className="viewer-page-step"
              onClick={() => stepPage(1)}
              disabled={!pdfDoc || !canStepNext}
              aria-label="Next page"
            >
              <Icon name="chevron-right" />
            </button>
          </div>
        </div>

        <div className="viewer-controls">
          {hasUnsavedEdits && (
            <>
              <button
                type="button"
                className="viewer-btn viewer-btn-primary"
                onClick={() => void handleApplyEdits()}
                disabled={isApplyingEdits}
              >
                {isApplyingEdits ? "Applying…" : "Apply"}
              </button>
              <button
                type="button"
                className="viewer-btn"
                onClick={handleCancelEdits}
                disabled={isApplyingEdits}
              >
                Cancel
              </button>
            </>
          )}

          <button
            type="button"
            className="viewer-btn"
            onClick={() => zoomTo(scale - 0.25)}
            disabled={scale <= MIN_SCALE}
            aria-label="Zoom out"
          >
            <Icon name="minus" />
          </button>
          <button
            type="button"
            className="viewer-btn"
            onClick={() => zoomTo(scale + 0.25)}
            disabled={scale >= MAX_SCALE}
            aria-label="Zoom in"
          >
            <Icon name="plus" />
          </button>
          <div ref={zoomMenuRef} className="viewer-zoom-dropdown">
            <button
              type="button"
              className="viewer-btn viewer-zoom-trigger"
              onClick={toggleZoomMenu}
              aria-expanded={isZoomMenuOpen}
              aria-haspopup="menu"
              aria-label="Zoom options"
            >
              <span>{Math.round(scale * 100)}%</span>
              <Icon
                name="chevron-down"
                className={
                  isZoomMenuOpen
                    ? "viewer-zoom-caret viewer-zoom-caret-open"
                    : "viewer-zoom-caret"
                }
              />
            </button>

            {isZoomMenuOpen && (
              <div className="viewer-zoom-menu" role="menu">
                <form
                  className="viewer-zoom-input-row"
                  onSubmit={handleZoomSubmit}
                >
                  <input
                    type="text"
                    inputMode="numeric"
                    className="viewer-zoom-input"
                    value={zoomInput}
                    onChange={handleZoomInputChange}
                    aria-label="Zoom percentage"
                  />
                  <span className="viewer-zoom-unit">%</span>
                </form>

                <div className="viewer-zoom-divider" />

                <button
                  type="button"
                  className="viewer-zoom-option"
                  role="menuitem"
                  onClick={() => {
                    setScale(1);
                    setIsZoomMenuOpen(false);
                  }}
                >
                  Reset
                </button>
                <button
                  type="button"
                  className="viewer-zoom-option"
                  role="menuitem"
                  onClick={() => {
                    handleFitWidth();
                    setIsZoomMenuOpen(false);
                  }}
                >
                  Fit to width
                </button>
                <button
                  type="button"
                  className="viewer-zoom-option"
                  role="menuitem"
                  onClick={() => {
                    handleFitPage();
                    setIsZoomMenuOpen(false);
                  }}
                >
                  Fit to page
                </button>
              </div>
            )}
          </div>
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
        onContextMenu={(event) => event.preventDefault()}
      >
        {loadError ? (
          <div className="viewer-status">Failed to render PDF: {loadError}</div>
        ) : !pdfDoc ? (
          <div className="viewer-status">Loading PDF...</div>
        ) : (
          <div className="viewer-pages">
            {pageNumbers.map((pageNumber) => {
              const pageData = parsedPages[pageNumber];
              return (
                <PdfPageCanvas
                  key={`${pdf.id}-${pageNumber}`}
                  pdfDoc={pdfDoc}
                  pageNumber={pageNumber}
                  scale={scale}
                  fallbackSize={defaultPageSize}
                  scrollRootRef={viewportRef}
                  onNearViewport={ensurePageParsed}
                  onMount={handlePageMount}
                  onSizeResolved={handlePageSizeResolved}
                  onDelete={(anchor) => void handleDeletePage(pageNumber, anchor)}
                  deleteDisabled={pageDeleteBlocked}
                  deleteTitle={
                    hasUnsavedEdits
                      ? "Apply or cancel edits first"
                      : `Delete page ${pageNumber}`
                  }
                  editOverlay={
                    pageData ? (
                      <PageEditOverlay
                        items={pageData.items}
                        scale={scale}
                        pageBounds={pageData.bounds}
                        selectedItemId={selectedItemId}
                        onSelectItem={setSelectedItemId}
                        onUpdateItem={(itemId, updater) =>
                          handleUpdateItem(pageNumber, itemId, updater)
                        }
                      />
                    ) : null
                  }
                />
              );
            })}
            <button
              type="button"
              className="viewer-add-page"
              style={{
                width: Math.floor(lastPageSize.width * scale),
                height: Math.floor(lastPageSize.height * scale),
              }}
              onClick={handleAddPage}
              disabled={isAddingPage}
              aria-label="Add blank page"
            >
              {isAddingPage ? (
                <span className="viewer-add-page-pending">Adding page…</span>
              ) : (
                <Icon name="plus" className="viewer-add-page-plus" />
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
