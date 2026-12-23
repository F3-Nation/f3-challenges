"use client";

import { createContext, use, useRef, useState, type ReactNode } from "react";
import { LogNotice, type Notice } from "@/app/log/log-notice";
import { UNDO_WAIT_MS, UndoButton } from "@/app/log/undo-button";

type Undos = { onUndone: (what: string, awards?: string) => void; ignore: () => boolean };

const Undone = createContext<Undos>({ onUndone: () => {}, ignore: () => false });

/**
 * The history and its heading. A row leaves the list when its PAX undoes it,
 * and its button with it, so the heading takes the focus and a notice says what
 * left, on screen however far down the row was. It stays drawn when the list is
 * empty, so the last Undo keeps both.
 */
export function History({ heading, children }: { heading: string; children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const show = (next: Notice | null) => {
    setNotice(next);
    ref.current?.focus({ preventScroll: true });
  };
  // The next row moves up to where the finger is, so a repeat tap does nothing for a moment.
  const justUndone = useRef(false);
  const onUndone: Undos["onUndone"] = (what, awards) => {
    justUndone.current = true;
    window.setTimeout(() => (justUndone.current = false), UNDO_WAIT_MS);
    show({ kind: "undone", what, awards });
  };
  return (
    <Undone value={{ onUndone, ignore: () => justUndone.current }}>
      <h2 ref={ref} tabIndex={-1} className="text-xl outline-none">
        {heading}
      </h2>
      {children}
      {notice && <LogNotice notice={notice} onClose={() => show(null)} />}
    </Undone>
  );
}

/** `what` names the entry on its button; `gone` names it in the notice. */
export function HistoryUndo({ entryId, what, gone }: { entryId: string; what: string; gone: string }) {
  const { onUndone, ignore } = use(Undone);
  return <UndoButton quiet entryId={entryId} what={what} ignore={ignore} onDone={(_, awards) => onUndone(gone, awards)} />;
}
