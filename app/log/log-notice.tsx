"use client";

import { Medal, X } from "@phosphor-icons/react";
import { NEW_DAY_MESSAGE } from "./new-day-check";

/** One tap on its way to the server: what it sends and the form it came from. */
export type Sent = { form: FormData; el?: HTMLFormElement };

export type Notice =
  /** A tier reached, or an award paid or taken back. */
  | { kind: "news"; tier?: string; awards?: string }
  | { kind: "undone"; what: string; awards?: string }
  | { kind: "newDay" }
  // An error belongs to the day it happened on, and goes when the day turns.
  // `retry` is the tap itself, kept for a save that got no answer.
  | { kind: "error"; reason: string; viewDay: string; retry?: Sent };

const LOOK = {
  news: "border-ok-line bg-ok-surface text-ok-ink",
  undone: "border-ok-line bg-ok-surface text-ok-ink",
  newDay: "border-line-strong bg-sunken text-ink",
  error: "border-danger-line bg-danger-surface text-danger-ink",
};

/**
 * What needs saying, when the page itself does not already show it. It floats
 * above the bottom bar, near the thumb, so showing and closing it never move a
 * button that is about to be tapped.
 */
export function LogNotice({
  notice,
  busy = false,
  onClose,
  onRetry,
}: {
  notice: Notice;
  /** A save is on its way, so Try again waits. */
  busy?: boolean;
  onClose: () => void;
  onRetry?: (sent: Sent) => void;
}) {
  const retry = notice.kind === "error" ? notice.retry : undefined;
  return (
    <div
      role={notice.kind === "error" ? "alert" : "status"}
      data-notice
      className={`fixed inset-x-4 bottom-[calc(4rem+env(safe-area-inset-bottom)+0.75rem)] z-10 mx-auto flex max-w-md flex-wrap items-center gap-2 rounded-2xl border-2 py-3 pl-4 pr-1 shadow-lg lg:bottom-6 lg:left-58 lg:right-auto lg:mx-0 lg:w-md ${
        LOOK[notice.kind]
      }`}
    >
      <div className="min-w-0 flex-1 font-semibold wrap-anywhere">
        {notice.kind === "news" && (
          <>
            {notice.tier && (
              <p className="flex items-center gap-2 font-bold">
                <Medal weight="fill" aria-hidden className="size-6 shrink-0" />
                {notice.tier}
              </p>
            )}
            {notice.awards && <p>{notice.awards}</p>}
          </>
        )}
        {notice.kind === "undone" && (
          <>
            {/* A long note is cut on screen, and read out whole. */}
            <p className="line-clamp-4">Undone: {notice.what}.</p> {notice.awards && <p>{notice.awards}</p>}
          </>
        )}
        {notice.kind === "newDay" && <p>{NEW_DAY_MESSAGE}</p>}
        {notice.kind === "error" && <p>{notice.reason}</p>}
      </div>
      {retry && (
        <button
          type="button"
          onClick={() => onRetry?.(retry)}
          disabled={busy}
          className="min-h-11 shrink-0 rounded-xl border-2 border-danger-line px-3 font-semibold disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-ink"
        >
          Try again
        </button>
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
