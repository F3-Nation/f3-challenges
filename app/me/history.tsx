"use client";

import { createContext, use, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { UndoButton } from "@/app/log/undo-button";

const Undone = createContext<(total: number) => void>(() => {});

/**
 * The history and its heading. A row leaves the list when its PAX undoes it,
 * and its button with it, so the heading takes the focus and says what happened.
 */
export function History({ heading, children }: { heading: string; children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const [total, setTotal] = useState<number | null>(null);
  return (
    <Undone
      value={(now) => {
        setTotal(now);
        ref.current?.focus({ preventScroll: true });
      }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 ref={ref} tabIndex={-1} className="text-lg font-black outline-none">
          {heading}
        </h2>
        <p role="status" className="text-sm font-semibold text-ink-muted">
          {total !== null && `Undone. Total ${total}.`}
        </p>
      </div>
      {children}
    </Undone>
  );
}

export function HistoryUndo(props: Pick<ComponentProps<typeof UndoButton>, "entryId" | "what">) {
  const undone = use(Undone);
  return <UndoButton quiet {...props} onDone={undone} />;
}
