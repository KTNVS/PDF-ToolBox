import type { PointerEvent } from "react";
import type { LoadedPdf } from "../types/pdf";

interface PdfSidebarProps {
  pdfs: LoadedPdf[];
  loadingCount: number;
  selectedId: string | null;
  width: number;
  isResizing: boolean;
  onSelect: (id: string) => void;
  onSelectClick: () => void;
  onRemove: (id: string) => void;
  onResizeStart: (event: PointerEvent<HTMLDivElement>) => void;
}

export function PdfSidebar({
  pdfs,
  loadingCount,
  selectedId,
  width,
  isResizing,
  onSelect,
  onSelectClick,
  onRemove,
  onResizeStart,
}: PdfSidebarProps) {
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
              <button
                type="button"
                className="pdf-remove"
                onClick={(event) => {
                  event.stopPropagation();
                  onRemove(pdf.id);
                }}
                aria-label={`Remove ${pdf.name}`}
              >
                ×
              </button>
              <div className="pdf-preview">
                <img
                  src={pdf.thumbnailUrl}
                  alt={`First page of ${pdf.name}`}
                />
              </div>
              <div className="pdf-name" title={pdf.name}>
                {pdf.name}
              </div>
            </div>
          );
        })}
        {loadingCount > 0 && (
          <div className="pdf-card pdf-loading">
            <div className="pdf-preview">Loading...</div>
            <div className="pdf-name">
              {loadingCount} {loadingCount === 1 ? "file" : "files"}
            </div>
          </div>
        )}
        <button
          type="button"
          className="pdf-add-tile"
          onClick={onSelectClick}
          aria-label="Add PDFs"
        >
          <span className="pdf-add-sizer" aria-hidden="true">
            <span className="pdf-add-sizer-preview" />
            <span className="pdf-name">&nbsp;</span>
          </span>
          <span className="pdf-add-plus" aria-hidden="true">
            +
          </span>
        </button>
      </div>
      <div
        className={
          isResizing
            ? "sidebar-resizer sidebar-resizer-active"
            : "sidebar-resizer"
        }
        onPointerDown={onResizeStart}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
      />
    </aside>
  );
}
