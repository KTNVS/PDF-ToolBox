import { Icon } from "./Icon";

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
        <Icon name="arrow-down" className="drop-overlay-arrow" />
        <p className="drop-overlay-text">Drop PDFs to import</p>
      </div>
    </div>
  );
}
