import { Icon } from "./Icon";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { LoadedPdf } from "../types/pdf";

interface PdfSidebarProps {
  pdfs: LoadedPdf[];
  loadingCount: number;
  selectedId: string | null;
  width: number;
  isResizing: boolean;
  onSelect: (id: string) => void;
  onImportClick: () => void;
  onCreateEmpty: () => void;
  onRemove: (id: string, anchor: HTMLElement) => void | Promise<void>;
  onResizeStart: (event: PointerEvent<HTMLDivElement>) => void;
  onResizeReset: () => void;
}

export function PdfSidebar({
  pdfs,
  loadingCount,
  selectedId,
  width,
  isResizing,
  onSelect,
  onImportClick,
  onCreateEmpty,
  onRemove,
  onResizeStart,
  onResizeReset,
}: PdfSidebarProps) {
  const [isAddMenuOpen, setIsAddMenuOpen] = useState(false);
  const addTileRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isAddMenuOpen) {
      return;
    }

    const handlePointerDownOutside = (event: globalThis.PointerEvent) => {
      if (
        addTileRef.current &&
        !addTileRef.current.contains(event.target as Node)
      ) {
        setIsAddMenuOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsAddMenuOpen(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDownOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDownOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [isAddMenuOpen]);

  return (
    <aside className="sidebar" style={{ width }}>
      <div className="sidebar-list">
        {pdfs.map((pdf) => {
          const isSelected = pdf.id === selectedId;
          return (
            <div
              key={pdf.id}
              className={
                isSelected ? "pdf-card pdf-card-selected" : "pdf-card"
              }
              onClick={() => onSelect(pdf.id)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelect(pdf.id);
                }
              }}
              role="button"
              tabIndex={0}
            >
              <div className="pdf-preview">
                {/* Shrink-wraps the page image so the x sits on the page's
                    own corner, whatever its shape. */}
                <div className="pdf-thumb">
                  <img
                    src={pdf.thumbnailUrl}
                    alt={`First page of ${pdf.name}`}
                  />
                  <button
                    type="button"
                    className="tile-remove pdf-thumb-remove"
                    onClick={(event) => {
                      event.stopPropagation();
                      void onRemove(pdf.id, event.currentTarget);
                    }}
                    aria-label={`Remove ${pdf.name}`}
                  >
                    <Icon name="close" />
                  </button>
                </div>
              </div>
              <div className="pdf-name" title={pdf.name}>
                {pdf.name}
              </div>
            </div>
          );
        })}
        {loadingCount > 0 && (
          <div className="pdf-card pdf-loading">
            <div className="pdf-preview">Loading…</div>
            <div className="pdf-name">
              {loadingCount} {loadingCount === 1 ? "file" : "files"}
            </div>
          </div>
        )}
        <div
          ref={addTileRef}
          className={
            isAddMenuOpen ? "pdf-add-tile pdf-add-tile-open" : "pdf-add-tile"
          }
        >
          <span className="pdf-add-sizer" aria-hidden="true">
            <span className="pdf-add-sizer-preview" />
            <span className="pdf-name">&nbsp;</span>
          </span>
          {isAddMenuOpen ? (
            <div className="pdf-add-options">
              <button
                type="button"
                className="pdf-add-option"
                onClick={() => {
                  setIsAddMenuOpen(false);
                  onImportClick();
                }}
              >
                Import
              </button>
              <button
                type="button"
                className="pdf-add-option"
                onClick={() => {
                  setIsAddMenuOpen(false);
                  onCreateEmpty();
                }}
              >
                Create
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="pdf-add-plus"
              onClick={() => setIsAddMenuOpen(true)}
              aria-label="Add PDFs"
            >
              <Icon name="plus" />
            </button>
          )}
        </div>
      </div>
      <div
        className={
          isResizing
            ? "sidebar-resizer sidebar-resizer-active"
            : "sidebar-resizer"
        }
        onPointerDown={onResizeStart}
        onDoubleClick={onResizeReset}
        title="Double-click to reset width"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
      />
    </aside>
  );
}
