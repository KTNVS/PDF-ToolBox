import { useState } from "react";
import type { LoadedPdf } from "../types/pdf";
import { downloadBlob } from "../utils/download";
import { downloadFilename } from "../utils/pdfDownload";
import { ExportCard } from "./ExportCard";
import { Icon } from "./Icon";

interface ToolSidebarProps {
  pdf: LoadedPdf | null;
  onPrint: () => void;
  onOpenInfo: () => void;
}

export function ToolSidebar({ pdf, onPrint, onOpenInfo }: ToolSidebarProps) {
  const [isExportOpen, setIsExportOpen] = useState(false);

  return (
    <aside className="tool-sidebar">
      <div className="tool-sidebar-list">
        <button
          type="button"
          className="tool-button"
          title="Download"
          aria-label="Download"
          onClick={() => {
            // The PDF as it is now, edits included. Page ranges and other options are in Export.
            if (pdf) downloadBlob(pdf.file, downloadFilename(pdf.name, Array.from({ length: pdf.pageCount }, (_, i) => i + 1), pdf.pageCount));
          }}
          disabled={!pdf}
        >
          <Icon name="download" className="tool-icon" />
        </button>

        <button
          type="button"
          className={
            isExportOpen && pdf ? "tool-button tool-button-active" : "tool-button"
          }
          title="Export"
          aria-label="Export"
          aria-haspopup="dialog"
          aria-expanded={isExportOpen && Boolean(pdf)}
          onClick={() => setIsExportOpen(true)}
          disabled={!pdf}
        >
          <Icon name="export" className="tool-icon" />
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

      {isExportOpen && pdf && (
        <ExportCard key={pdf.id} pdf={pdf} onClose={() => setIsExportOpen(false)} />
      )}
    </aside>
  );
}
