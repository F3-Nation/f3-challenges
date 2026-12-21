"use client";

import { useEffect, useRef, useState } from "react";

/** How long "Copied" stays on the button. */
const COPIED_MS = 2000;

/**
 * Copies a sentence the server built from the season name and the total. It
 * holds no name and no link. Where the browser will not copy, the sentence is
 * shown selected, so copying it by hand is one step.
 */
export function CopyProgress({ sentence }: { sentence: string }) {
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  const text = useRef<HTMLParagraphElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  // The sentence only renders once the copy has failed, so select it after that render.
  useEffect(() => {
    if (copied === "failed" && text.current) window.getSelection()?.selectAllChildren(text.current);
  }, [copied]);

  async function copy() {
    clearTimeout(timer.current);
    try {
      // Missing on a page that is not https or localhost, which throws here too.
      await navigator.clipboard.writeText(sentence);
      setCopied("yes");
      timer.current = setTimeout(() => setCopied("no"), COPIED_MS);
    } catch {
      setCopied("failed");
      // Already shown from an earlier failure: select it again now.
      if (text.current) window.getSelection()?.selectAllChildren(text.current);
    }
  }

  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={() => void copy()}
        className="min-h-11 rounded-xl border-2 border-line-strong px-4 font-semibold"
      >
        {copied === "yes" ? "Copied" : "Copy my progress"}
      </button>
      <span role="status" className="sr-only">
        {copied === "yes" ? "Copied" : ""}
      </span>
      {copied === "failed" && (
        <>
          <p role="alert" className="mt-2 text-sm font-semibold text-danger-ink">
            This browser did not let the page copy. Select the words below and copy them by hand.
          </p>
          <p ref={text} className="mt-1 text-sm text-ink-muted select-all">
            {sentence}
          </p>
        </>
      )}
    </div>
  );
}
