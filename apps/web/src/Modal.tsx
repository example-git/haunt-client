import { useSwipeBack } from "./useSwipeBack";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Maximize2, Minimize2, Settings, X } from "lucide-react";

export function Modal({
  title,
  onClose,
  children,
  wide = false,
  settings = false,
  phonePage = false,
  onBack,
  backLabel = "Back to settings",
  className,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  settings?: boolean;
  phonePage?: boolean;
  onBack?: () => void;
  backLabel?: string;
  className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  useSwipeBack(dialog, onBack);
  return (
    <dialog
      aria-label={title}
      className={
        [
          className,
          wide && "wide-dialog",
          settings && "settings-dialog",
          (settings || phonePage) && "phone-options-page",
          expanded && "settings-expanded",
        ]
          .filter(Boolean)
          .join(" ") || undefined
      }
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        (onBack ?? onClose)();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const { left, top, right, bottom } =
          event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < left ||
          event.clientX >= right ||
          event.clientY < top ||
          event.clientY >= bottom
        )
          onClose();
      }}
    >
      {onBack ? (
        <button
          type="button"
          className="settings-back"
          aria-label={backLabel}
          onClick={onBack}
        >
          <ArrowLeft size={22} aria-hidden="true" />
        </button>
      ) : (
        <div className="dialog-head">
          <h2 tabIndex={-1}>
            {settings && <Settings size={18} aria-hidden="true" />}
            {title}
          </h2>
          <div className={settings ? "settings-dialog-actions" : undefined}>
            {settings && (
              <button
                className="icon settings-size-toggle"
                aria-label={
                  expanded ? "Restore settings size" : "Expand settings"
                }
                title={expanded ? "Restore size" : "Expand"}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
              </button>
            )}
            <button className="icon" aria-label="Close" onClick={onClose}>
              <X size={20} />
            </button>
          </div>
        </div>
      )}
      {phonePage && !settings ? (
        <div className="phone-options-content">{children}</div>
      ) : (
        children
      )}
    </dialog>
  );
}

export function MenuSurface({
  fullScreen,
  title,
  onClose,
  children,
}: {
  fullScreen: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return fullScreen ? (
    <Modal phonePage title={title} onClose={onClose}>
      {children}
    </Modal>
  ) : (
    <>{children}</>
  );
}
