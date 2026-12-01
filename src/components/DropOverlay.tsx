interface DropOverlayProps {
  visible: boolean;
}

export function DropOverlay({ visible }: DropOverlayProps) {
  if (!visible) {
    return null;
  }

  return (
    <div className="drop-overlay" aria-hidden="true">
      <div className="drop-overlay-frame">
        <svg
          className="drop-overlay-arrow"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 4v14" />
          <path d="m6 13 6 6 6-6" />
        </svg>
        <p className="drop-overlay-text">Drop the PDF's here</p>
      </div>
    </div>
  );
}
