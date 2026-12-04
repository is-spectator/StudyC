import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { dialogTabStops, nextDialogFocus } from "./dialog-focus";
export default function Modal({
  title,
  onClose,
  children,
  wide = false,
  trapFocus = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  trapFocus?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  useEffect(() => {
    if (!trapFocus) return;
    const dialog = ref.current;
    if (!dialog) return;
    const document = dialog.ownerDocument;
    const trap = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey || !dialog.open) return;
      const active = document.activeElement;
      // A separately opened native dialog keeps ownership of its keyboard.
      if (active?.closest("dialog[open]") && !dialog.contains(active)) return;
      event.preventDefault();
      event.stopPropagation();
      const stops = dialogTabStops(dialog);
      const next = nextDialogFocus(stops, active as HTMLElement | null, event.shiftKey);
      (next ?? dialog).focus();
    };
    document.addEventListener("keydown", trap, true);
    return () => document.removeEventListener("keydown", trap, true);
  }, [trapFocus]);
  return (
    <dialog
      ref={ref}
      className={"modal slim-native-dialog" + (wide ? " is-wide" : "")}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close.current();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close.current();
      }}
    >
      <header>
        <h2>{title}</h2>
        <button className="icon-button" onClick={onClose} aria-label="关闭弹窗">
          <X size={19} />
        </button>
      </header>
      {children}
    </dialog>
  );
}
