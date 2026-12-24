"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "@phosphor-icons/react";

/**
 * A panel on a native dialog: from the bottom on a phone, centered from 1024 px.
 * The browser traps focus and closes it on Escape. It is open while it is
 * drawn, so the caller removes it in `onClose`. While a form in it is saving
 * (`aria-busy`) it stays open, so the answer is always seen. It is drawn in the
 * page's body: a dialog whose row moves in a list stops being modal.
 */
export function Sheet({
  title,
  opener,
  onClose,
  children,
}: {
  title: string;
  /** The control that opened it, which gets focus back. Safari does not focus a tapped button. */
  opener: HTMLElement | null;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const pressedOutside = useRef(false);
  const saving = () => !!ref.current?.querySelector('form[aria-busy="true"]');
  const close = () => {
    if (!saving()) onClose();
  };
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      opener?.focus({ preventScroll: true });
    };
  }, [opener]);

  return createPortal(
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      // A close that was already undone by opening again is not a close.
      onClose={() => {
        if (ref.current?.open) return;
        // A second Escape closes a dialog whatever `onCancel` says.
        if (saving()) ref.current?.showModal();
        else onClose();
      }}
      onCancel={(e) => saving() && e.preventDefault()}
      // A tap outside lands on the dialog itself; a tap inside lands on what is in it.
      // Selecting text from a box to outside also ends there, so the press must start there too.
      onPointerDown={(e) => (pressedOutside.current = e.target === e.currentTarget)}
      onClick={(e) => e.target === e.currentTarget && pressedOutside.current && close()}
      className="mx-auto mb-0 mt-auto max-h-[88dvh] w-full max-w-[560px] overflow-y-auto border-t-3 border-ink bg-raised text-ink backdrop:bg-plate/60 lg:my-auto lg:rounded-lg lg:border-2"
    >
      <div className="px-4.5 pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="min-w-0 text-xl">
            {title}
          </h2>
          <button
            type="button"
            onClick={close}
            aria-label="Close"
            className="flex size-11 shrink-0 items-center justify-center rounded-lg focus-visible:outline-2 focus-visible:outline-ink"
          >
            <X size={20} weight="bold" aria-hidden />
          </button>
        </div>
        {children}
      </div>
    </dialog>,
    document.body,
  );
}
