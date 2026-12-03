import { Icon } from "./Icon";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { EditableItem, RectTuple } from "../types/editor";
import { isItemModified } from "../utils/mupdfEditor";

interface PageEditOverlayProps {
  items: EditableItem[];
  scale: number;
  pageBounds: RectTuple;
  selectedItemId: string | null;
  onSelectItem: (id: string | null) => void;
  onUpdateItem: (
    id: string,
    updater: (item: EditableItem) => EditableItem
  ) => void;
}

function toCssRgb(color: [number, number, number]): string {
  return `rgb(${Math.round(color[0] * 255)}, ${Math.round(color[1] * 255)}, ${Math.round(color[2] * 255)})`;
}

export function PageEditOverlay({
  items,
  scale,
  pageBounds,
  selectedItemId,
  onSelectItem,
  onUpdateItem,
}: PageEditOverlayProps) {
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState("");
  const interactionCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      interactionCleanupRef.current?.();
    };
  }, []);

  const startDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    item: EditableItem
  ) => {
    if (event.button !== 0 || editingTextId === item.id) {
      return;
    }

    event.stopPropagation();
    event.preventDefault();
    onSelectItem(item.id);

    interactionCleanupRef.current?.();

    const startX = event.clientX;
    const startY = event.clientY;
    const startRect: RectTuple = [...item.rect];

    const handleMove = (moveEvent: PointerEvent) => {
      const dx = (moveEvent.clientX - startX) / scale;
      const dy = (moveEvent.clientY - startY) / scale;
      const nextRect: RectTuple = [
        startRect[0] + dx,
        startRect[1] + dy,
        startRect[2] + dx,
        startRect[3] + dy,
      ];
      onUpdateItem(item.id, (prev) => ({
        ...prev,
        rect: nextRect,
      }));
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      interactionCleanupRef.current = null;
    };

    interactionCleanupRef.current = cleanup;
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  };

  const startResize = (
    event: ReactPointerEvent<HTMLDivElement>,
    item: EditableItem
  ) => {
    if (event.button !== 0) {
      return;
    }

    event.stopPropagation();
    event.preventDefault();
    onSelectItem(item.id);

    interactionCleanupRef.current?.();

    const startX = event.clientX;
    const startY = event.clientY;
    const startRect: RectTuple = [...item.rect];

    const handleMove = (moveEvent: PointerEvent) => {
      const dx = (moveEvent.clientX - startX) / scale;
      const dy = (moveEvent.clientY - startY) / scale;
      const nextRight = Math.max(startRect[0] + 12, startRect[2] + dx);
      const nextBottom = Math.max(startRect[1] + 12, startRect[3] + dy);
      const nextRect: RectTuple = [
        startRect[0],
        startRect[1],
        nextRight,
        nextBottom,
      ];
      onUpdateItem(item.id, (prev) => ({
        ...prev,
        rect: nextRect,
      }));
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      interactionCleanupRef.current = null;
    };

    interactionCleanupRef.current = cleanup;
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  };

  const commitTextEdit = (item: EditableItem) => {
    if (item.kind !== "text") {
      setEditingTextId(null);
      return;
    }
    const nextText = draftText;
    onUpdateItem(item.id, (prev) =>
      prev.kind === "text" ? { ...prev, text: nextText } : prev
    );
    setEditingTextId(null);
  };

  const handleTextKeyDown = (
    event: ReactKeyboardEvent<HTMLInputElement>,
    item: EditableItem
  ) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commitTextEdit(item);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setEditingTextId(null);
    }
  };

  return (
    <div
      className="edit-overlay"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          onSelectItem(null);
          setEditingTextId(null);
        }
      }}
    >
      {items.map((item) => {
        if (!isItemModified(item)) {
          return null;
        }
        return (
          <div
            key={`${item.id}-mask`}
            className="edit-mask"
            style={{
              left: (item.originalRect[0] - pageBounds[0]) * scale,
              top: (item.originalRect[1] - pageBounds[1]) * scale,
              width: Math.max(
                4,
                (item.originalRect[2] - item.originalRect[0]) * scale
              ),
              height: Math.max(
                4,
                (item.originalRect[3] - item.originalRect[1]) * scale
              ),
            }}
          />
        );
      })}

      {items.map((item) => {
        if (item.deleted) {
          return null;
        }

        const isSelected = item.id === selectedItemId;
        const modified = isItemModified(item);
        const left = (item.rect[0] - pageBounds[0]) * scale;
        const top = (item.rect[1] - pageBounds[1]) * scale;
        const width = Math.max(8, (item.rect[2] - item.rect[0]) * scale);
        const height = Math.max(8, (item.rect[3] - item.rect[1]) * scale);

        return (
          <div
            key={item.id}
            className={isSelected ? "edit-box edit-box-selected" : "edit-box"}
            style={{ left, top, width, height }}
            onPointerDown={(event) => startDrag(event, item)}
            onDoubleClick={(event) => {
              if (item.kind === "text") {
                event.stopPropagation();
                onSelectItem(item.id);
                setEditingTextId(item.id);
                setDraftText(item.text);
              }
            }}
          >
            {item.kind === "image" && modified && (
              <img
                className="edit-image-preview"
                src={item.previewUrl}
                draggable={false}
                alt=""
              />
            )}

            {item.kind === "text" && editingTextId === item.id && (
              <input
                type="text"
                className="edit-text-input"
                value={draftText}
                autoFocus
                style={{
                  fontSize: Math.max(10, item.fontSize * scale),
                  color: toCssRgb(item.color),
                }}
                onPointerDown={(event) => event.stopPropagation()}
                onChange={(event) => setDraftText(event.target.value)}
                onBlur={() => commitTextEdit(item)}
                onKeyDown={(event) => handleTextKeyDown(event, item)}
              />
            )}

            {item.kind === "text" &&
              editingTextId !== item.id &&
              modified && (
                <span
                  className="edit-text-preview"
                  style={{
                    fontSize: Math.max(8, item.fontSize * scale),
                    color: toCssRgb(item.color),
                  }}
                >
                  {item.text}
                </span>
              )}

            {isSelected && (
              <button
                type="button"
                className="tile-remove edit-box-delete"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  onUpdateItem(item.id, (prev) => ({ ...prev, deleted: true }));
                  onSelectItem(null);
                }}
                aria-label="Delete element"
              >
                <Icon name="close" />
              </button>
            )}

            {isSelected && item.kind === "image" && (
              <div
                className="edit-box-resize"
                onPointerDown={(event) => startResize(event, item)}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
