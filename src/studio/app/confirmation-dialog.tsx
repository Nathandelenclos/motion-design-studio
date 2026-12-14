import { type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";

export function ConfirmationDialog({ title, label = title, confirmLabel, children, trigger, onCancel, onConfirm }: {
  title: string;
  label?: string;
  confirmLabel: string;
  children: ReactNode;
  trigger: RefObject<HTMLButtonElement | null>;
  onCancel(): void;
  onConfirm(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const modal = dialog.current;
    const returnTo = trigger.current;
    if (!modal) return;
    modal.showModal();
    cancel.current?.focus();
    return () => {
      modal.close();
      returnTo?.focus();
    };
  }, [trigger]);

  return (
    <dialog ref={dialog} aria-label={label} onCancel={(event) => {
      event.preventDefault();
      onCancel();
    }}>
      <h2>{title}</h2>
      {children}
      <div className="transport-row">
        <button ref={cancel} type="button" onClick={onCancel}>Cancel</button>
        <button type="button" className="primary" onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </dialog>
  );
}
