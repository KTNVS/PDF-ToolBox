interface ToolSidebarProps {
  disabled: boolean;
  onDownload: () => void;
  onPrint: () => void;
  onOpenInfo: () => void;
}

export function ToolSidebar({
  disabled,
  onDownload,
  onPrint,
  onOpenInfo,
}: ToolSidebarProps) {
  return (
    <aside className="tool-sidebar">
      <div className="tool-sidebar-list">
        <button
          type="button"
          className="tool-button"
          title="Download"
          aria-label="Download"
          onClick={onDownload}
          disabled={disabled}
        >
          <svg
            className="tool-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 3v12" />
            <path d="m8 11 4 4 4-4" />
            <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
          </svg>
        </button>

        <button
          type="button"
          className="tool-button"
          title="Print"
          aria-label="Print"
          onClick={onPrint}
          disabled={disabled}
        >
          <svg
            className="tool-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M6 9V3h12v6" />
            <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
            <rect x="6" y="14" width="12" height="7" />
          </svg>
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
          <svg
            className="tool-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M9.5 9a2.5 2.5 0 0 1 5 0c0 1.5-2.5 2-2.5 3.5" />
            <path d="M12 16.5h.01" />
          </svg>
        </button>
      </div>
    </aside>
  );
}
