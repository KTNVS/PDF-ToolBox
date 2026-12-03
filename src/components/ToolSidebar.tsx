import { useRef, useState } from "react";
import type { LoadedPdf } from "../types/pdf";
import { DownloadCard } from "./DownloadCard";
import { Icon } from "./Icon";

interface ToolSidebarProps {
  pdf: LoadedPdf | null;
  onPrint: () => void;
  onOpenInfo: () => void;
}

export function ToolSidebar({ pdf, onPrint, onOpenInfo }: ToolSidebarProps) {
  const [isDownloadOpen, setIsDownloadOpen] = useState(false);
  const downloadButtonRef = useRef<HTMLButtonElement>(null);

  return (
    <aside className="tool-sidebar">
      <div className="tool-sidebar-list">
        <button
          ref={downloadButtonRef}
          type="button"
          className={
            isDownloadOpen && pdf ? "tool-button tool-button-active" : "tool-button"
          }
          title="Download"
          aria-label="Download"
          aria-haspopup="dialog"
          aria-expanded={isDownloadOpen && Boolean(pdf)}
          onClick={() => setIsDownloadOpen((open) => !open)}
          disabled={!pdf}
        >
          <Icon name="download" className="tool-icon" />
        </button>

        <button
          type="button"
          className="tool-button"
          title="Print"
          aria-label="Print"
          onClick={onPrint}
          disabled={!pdf}
        >
          <Icon name="print" className="tool-icon" />
        </button>
      </div>

      <div className="tool-sidebar-footer">
        <button
          type="button"
          className="tool-button"
          title="Info"
          aria-label="Info"
          onClick={onOpenInfo}
        >
          <Icon name="help" className="tool-icon" />
        </button>
      </div>

      {isDownloadOpen && pdf && (
        <DownloadCard
          key={pdf.id}
          pdf={pdf}
          anchorRef={downloadButtonRef}
          onClose={() => setIsDownloadOpen(false)}
        />
      )}
    </aside>
  );
}
