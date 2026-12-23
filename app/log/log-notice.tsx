"use client";

import { useEffect, useState } from "react";
import { Medal, X } from "@phosphor-icons/react";
import { shortDay } from "@/app/lib/log-lines";
import { NEW_DAY_MESSAGE } from "./new-day-check";
import { UndoButton } from "./undo-button";

export type Notice =
  | {
      kind: "logged";
      entryId: string;
      name: string;
      day: string;
      points: number;
      total: number;
      progress?: { text: string };
      awards?: string;
      crossed?: string;
    }
  | { kind: "undone"; total: number; awards?: string }
  | { kind: "newDay" }
  // An error belongs to the day it happened on, and goes when the day turns.
  | { kind: "error"; reason: string; viewDay: string };

/** How long a Logged notice shows in full before it slims down to one line. */
export const FULL_MS = 3000;

const LOOK = {
  logged: "border-ok-line bg-ok-surface text-ok-ink",
  undone: "border-ok-line bg-ok-surface text-ok-ink",
  newDay: "border-line-strong bg-sunken text-ink",
  error: "border-danger-line bg-danger-surface text-danger-ink",
};

/**
 * What the last tap did. It floats above the bottom bar, near the
 * thumb, so showing it, slimming it and closing it never move a Log button
 * that is about to be tapped. A Logged notice slims after FULL_MS and keeps its
 * Undo until it is closed or the next log replaces it. Slimming only hides
 * words, so a screen reader does not read the notice out again.
 */
export function LogNotice({
  notice,
  onUndone,
  onClose,
}: {
  notice: Notice;
  onUndone: (total: number, awards?: string) => void;
  onClose: () => void;
}) {
  const [slim, setSlim] = useState(false);
  const logged = notice.kind === "logged";
  useEffect(() => {
    if (!logged) return;
    const timer = setTimeout(() => setSlim(true), FULL_MS);
    return () => clearTimeout(timer);
  }, [logged]);
  const extra = slim ? "hidden" : "";

  return (
    <div
      role={notice.kind === "error" ? "alert" : "status"}
      data-notice
      data-slim={logged ? slim : undefined}
      className={`fixed inset-x-4 bottom-[calc(4rem+env(safe-area-inset-bottom)+0.75rem)] z-10 mx-auto flex max-w-md flex-wrap items-center gap-2 rounded-2xl border-2 pl-4 pr-1 shadow-lg lg:bottom-6 lg:left-58 lg:right-auto lg:mx-0 lg:w-md ${
        slim ? "py-1" : "py-3"
      } ${LOOK[notice.kind]}`}
    >
      <div className="min-w-0 flex-1 font-semibold">
        {notice.kind === "logged" && (
          <>
            <p className={slim ? "truncate" : "wrap-anywhere"}>
              Logged: {notice.name}
              <span className={extra}> for {shortDay(notice.day)}</span>.{notice.points > 0 ? ` +${notice.points}.` : ""}
              <span className={extra}> Total {notice.total}.</span>
            </p>
            {notice.progress && <p className={`font-normal ${extra}`}>{notice.progress.text}</p>}
            {notice.awards && <p>{notice.awards}</p>}
            {notice.crossed && (
              <p className="flex items-center gap-2 font-bold">
                <Medal weight="fill" aria-hidden className="size-6 shrink-0" />
                You reached {notice.crossed}.
              </p>
            )}
          </>
        )}
        {notice.kind === "undone" && (
          <p>
            Undone. {notice.awards ? `${notice.awards} ` : ""}Total {notice.total}.
          </p>
        )}
        {notice.kind === "newDay" && <p>{NEW_DAY_MESSAGE}</p>}
        {notice.kind === "error" && <p>{notice.reason}</p>}
      </div>
      {notice.kind === "logged" && (
        <UndoButton entryId={notice.entryId} what={`${notice.name}, ${shortDay(notice.day)}`} onDone={onUndone} />
      )}
      <button
        type="button"
        onClick={onClose}
        aria-label="Close this message"
        className="flex size-11 shrink-0 items-center justify-center rounded-xl focus-visible:outline-2 focus-visible:outline-ink"
      >
        <X size={20} weight="bold" aria-hidden />
      </button>
    </div>
  );
}
