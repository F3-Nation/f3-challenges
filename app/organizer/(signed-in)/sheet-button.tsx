"use client";

import { useState, type ReactNode } from "react";
import { Sheet } from "@/app/sheet";

/**
 * A button that opens a sheet. What is in the sheet is drawn only while it is
 * open, and stays open after a save or a refusal, until the organizer closes it.
 */
export function SheetButton({
  title,
  className,
  children,
  sheet,
}: {
  title: string;
  className: string;
  /** What the button shows. */
  children: ReactNode;
  sheet: ReactNode;
}) {
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  return (
    <>
      <button type="button" aria-haspopup="dialog" onClick={(e) => setOpener(e.currentTarget)} className={className}>
        {children}
      </button>
      {opener && (
        <Sheet title={title} opener={opener} onClose={() => setOpener(null)}>
          {sheet}
        </Sheet>
      )}
    </>
  );
}
