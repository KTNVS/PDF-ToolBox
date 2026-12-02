import { useEffect } from "react";

interface InfoModalProps {
  open: boolean;
  onClose: () => void;
  pdfCount: number;
  totalBytes: number;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb.toFixed(1)} KB`;
  }
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

export function InfoModal({
  open,
  onClose,
  pdfCount,
  totalBytes,
}: InfoModalProps) {
  useEffect(() => {
    if (!open) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  return (
    <div
      className="info-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="info-modal-title"
    >
      <div className="info-modal">
        <h2 id="info-modal-title" className="info-title">
          PDF ToolBox
        </h2>

        <div className="info-grid">
          <div className="info-card">
            <svg
              className="info-card-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              <path d="m9 12 2 2 4-4" />
            </svg>
            <h3 className="info-card-title">Private by Design</h3>
            <p className="info-card-text">
              Everything runs in your browser. Files are never uploaded.
            </p>
          </div>

          <div className="info-card">
            <svg
              className="info-card-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <ellipse cx="12" cy="5" rx="9" ry="3" />
              <path d="M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5" />
              <path d="M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3" />
            </svg>
            <h3 className="info-card-title">Saved Locally</h3>
            <p className="info-card-text">
              PDFs stay saved between visits. Close with × to free space.
            </p>
            <p className="info-storage">
              {formatBytes(totalBytes)} ({pdfCount}{" "}
              {pdfCount === 1 ? "PDF" : "PDFs"})
            </p>
          </div>

          <div className="info-card">
            <svg
              className="info-card-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M4 4l7 16 2.5-6.5L20 11 4 4z" />
            </svg>
            <h3 className="info-card-title">Quick Controls</h3>
            <p className="info-card-text">
              Left-click edits, right-drag pans, Ctrl + scroll zooms, ← / →
              steps pages.
            </p>
          </div>
        </div>

        <div className="info-footer">
          <button type="button" className="info-close" onClick={onClose}>
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
