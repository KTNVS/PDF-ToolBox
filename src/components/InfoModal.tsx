import { useEffect } from "react";
import { Icon } from "./Icon";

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
      className="modal-backdrop"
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

        <div className="card-row">
          <section className="card card-md info-card">
            <header className="info-card-header">
              <Icon name="shield-check" className="info-card-icon" />
              <h3 className="info-card-title">Private by design</h3>
            </header>
            <p className="info-card-text">
              Everything runs in your browser. Files are never uploaded.
            </p>
          </section>

          <section className="card card-md info-card">
            <header className="info-card-header">
              <Icon name="database" className="info-card-icon" />
              <h3 className="info-card-title">Saved locally</h3>
            </header>
            <p className="info-card-text">
              PDFs stay between visits. Remove one from the sidebar to free
              space.
            </p>
            <p className="info-storage">
              {formatBytes(totalBytes)} · {pdfCount}{" "}
              {pdfCount === 1 ? "PDF" : "PDFs"}
            </p>
          </section>

          <section className="card card-md info-card">
            <header className="info-card-header">
              <Icon name="cursor" className="info-card-icon" />
              <h3 className="info-card-title">Controls</h3>
            </header>
            <ul className="info-keys">
              <li>
                <span className="info-keys-combo">
                  <kbd>Click</kbd>
                </span>
                <span>Edit</span>
              </li>
              <li>
                <span className="info-keys-combo">
                  <kbd>Right-drag</kbd>
                </span>
                <span>Pan</span>
              </li>
              <li>
                <span className="info-keys-combo">
                  <kbd>Ctrl</kbd>
                  <Icon name="plus" className="info-keys-plus" />
                  <kbd>Scroll</kbd>
                </span>
                <span>Zoom</span>
              </li>
              <li>
                <span className="info-keys-combo">
                  <kbd aria-label="Left arrow">
                    <Icon name="arrow-left" />
                  </kbd>
                  <kbd aria-label="Right arrow">
                    <Icon name="arrow-right" />
                  </kbd>
                </span>
                <span>Page</span>
              </li>
            </ul>
          </section>
        </div>

        <div className="info-footer">
          <button type="button" className="viewer-btn viewer-btn-primary info-close" onClick={onClose}>
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
