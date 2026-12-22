"use client";

import { createContext, use, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { LogNotice, type Notice } from "@/app/log/log-notice";
import { UndoButton } from "@/app/log/undo-button";

type OnUndone = (total: number, awards?: string) => void;

const Undone = createContext<OnUndone>(() => {});

/**
 * The history and its heading. A row leaves the list when its PAX undoes it,
 * and its button with it, so the heading takes the focus and the notice from
 * /log says what happened, on screen however far down the row was.
 */
export function History({ heading, children }: { heading: string; children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const show = (next: Notice | null) => {
    setNotice(next);
    ref.current?.focus({ preventScroll: true });
  };
  const undone: OnUndone = (total, awards) => show({ kind: "undone", total, awards });
  return (
    <Undone value={undone}>
      <h2 ref={ref} tabIndex={-1} className="text-lg font-black outline-none">
        {heading}
      </h2>
      {children}
      {notice && <LogNotice notice={notice} onUndone={undone} onClose={() => show(null)} />}
    </Undone>
  );
}

export function HistoryUndo(props: Pick<ComponentProps<typeof UndoButton>, "entryId" | "what">) {
  const undone = use(Undone);
  return <UndoButton quiet {...props} onDone={undone} />;
}
