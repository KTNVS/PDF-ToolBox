import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

export interface ConfirmOptions {
  title: string;
  /** Full text for the title's tooltip when the title is shortened. */
  fullTitle?: string;
  /** Only when it tells the user something they wouldn't expect. */
  message?: string;
  /** "mini" fits a short title; "mini-wide" fits a file name plus a message. */
  size?: "mini" | "mini-wide";
  confirmLabel: string;
  /** The control that triggered it; the card opens beside this element. */
  anchor: HTMLElement;
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

/** Ask before a destructive action. Resolves true only if the user confirms. */
export function useConfirm(): ConfirmFn {
  const confirm = useContext(ConfirmContext);
  if (!confirm) {
    throw new Error("useConfirm must be used inside <ConfirmProvider>");
  }
  return confirm;
}

interface PendingConfirm extends ConfirmOptions {
  resolve: (confirmed: boolean) => void;
}

// While a confirm is open its trigger shows its active (hover) style.
const ACTIVE_ATTR = "data-confirm-open";

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingConfirm | null>(null);

  const confirm = useCallback<ConfirmFn>(
    (options) =>
      new Promise<boolean>((resolve) => {
        setPending((previous) => {
          // A newer request replaces an unanswered one, which counts as cancel.
          if (previous) {
            previous.anchor.removeAttribute(ACTIVE_ATTR);
            previous.resolve(false);
          }
          options.anchor.setAttribute(ACTIVE_ATTR, "");
          return { ...options, resolve };
        });
      }),
    []
  );

  const settle = useCallback(
    (confirmed: boolean) => {
      if (pending) {
        pending.anchor.removeAttribute(ACTIVE_ATTR);
        pending.resolve(confirmed);
      }
      setPending(null);
    },
    [pending]
  );

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending && (
        <ConfirmCard
          title={pending.title}
          fullTitle={pending.fullTitle}
          size={pending.size}
          message={pending.message}
          confirmLabel={pending.confirmLabel}
          anchor={pending.anchor}
          onCancel={() => settle(false)}
          onConfirm={() => settle(true)}
        />
      )}
    </ConfirmContext.Provider>
  );
}

const GAP = 8;

interface ConfirmCardProps extends ConfirmOptions {
  onCancel: () => void;
  onConfirm: () => void;
}

function ConfirmCard({
  title,
  fullTitle,
  message,
  size = "mini",
  confirmLabel,
  anchor,
  onCancel,
  onConfirm,
}: ConfirmCardProps) {
  const titleId = useId();
  const messageId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(
    null
  );

  // Beside the anchor: to the right when it fits, otherwise to the left.
  // Top-aligned with it and kept inside the viewport. Follows scrolling.
  useLayoutEffect(() => {
    const place = () => {
      const card = cardRef.current;
      if (!card || !anchor.isConnected) {
        return;
      }
      const a = anchor.getBoundingClientRect();
      const { width, height } = card.getBoundingClientRect();
      const fitsRight = a.right + GAP + width <= window.innerWidth - GAP;
      const left = fitsRight
        ? a.right + GAP
        : Math.max(GAP, a.left - GAP - width);
      const top = Math.max(
        GAP,
        Math.min(a.top, window.innerHeight - height - GAP)
      );
      setPosition({ top, left });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor]);

  // Cancel gets focus so a stray Enter can't delete anything. Wait until the
  // card is placed: it's visibility:hidden before that and can't take focus.
  const isPlaced = position !== null;
  useEffect(() => {
    if (isPlaced) {
      cancelRef.current?.focus();
    }
  }, [isPlaced]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onCancel();
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (cardRef.current?.contains(target) || anchor.contains(target)) {
        return;
      }
      onCancel();
    };
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [anchor, onCancel]);

  return (
    <div
      ref={cardRef}
      className={`card card-${size} confirm-card`}
      role="alertdialog"
      aria-modal="false"
      aria-labelledby={titleId}
      aria-describedby={message ? messageId : undefined}
      style={
        position
          ? { top: position.top, left: position.left }
          : { visibility: "hidden" }
      }
    >
      <h2 id={titleId} className="confirm-title" title={fullTitle ?? title}>
        {title}
      </h2>
      {message && (
        <p id={messageId} className="confirm-message">
          {message}
        </p>
      )}
      <div className="confirm-actions">
        <button
          ref={cancelRef}
          type="button"
          className="viewer-btn confirm-btn"
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          className="viewer-btn viewer-btn-danger confirm-btn"
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}
