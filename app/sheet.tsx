"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "@phosphor-icons/react";

/**
 * A panel on a native dialog: from the bottom on a phone, centered from 1024 px.
 * The browser traps focus and closes it on Escape. It is open while it is
 * drawn, so the caller removes it in `onClose`.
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
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      opener?.focus({ preventScroll: true });
    };
  }, [opener]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      // A close that was already undone by opening again is not a close.
      onClose={() => !ref.current?.open && onClose()}
      // A tap outside lands on the dialog itself; a tap inside lands on what is in it.
      onClick={(e) => e.target === e.currentTarget && onClose()}
      className="mx-auto mb-0 mt-auto max-h-[88dvh] w-full max-w-[560px] overflow-y-auto border-t-3 border-ink bg-raised text-ink backdrop:bg-plate/60 lg:my-auto lg:rounded-lg lg:border-2"
    >
      <div className="px-4.5 pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="min-w-0 text-xl">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex size-11 shrink-0 items-center justify-center rounded-lg focus-visible:outline-2 focus-visible:outline-ink"
          >
            <X size={20} weight="bold" aria-hidden />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
