"use client";

import { useRef, useState } from "react";

/** The message an organizer sends. It says to open the link in the PAX's own browser. */
export const linkMessage = (url: string) =>
  `Iron Clad 2027: your personal link is ${url} . Open it in Safari or Chrome and press Continue. It is yours alone, so do not forward it. If Slack opens it in its own browser, open it again in Safari or Chrome.`;

/** A link shown once, with a button that copies the whole message. Nothing stores it. */
export function CopyLink({ name, token }: { name: string; token: string }) {
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  const link = useRef<HTMLParagraphElement>(null);
  const url = `${window.location.origin}/p/${token}`;
  async function copy() {
    try {
      // Missing on a page that is not https or localhost, which throws here too.
      await navigator.clipboard.writeText(linkMessage(url));
      setCopied("yes");
    } catch {
      setCopied("failed");
      // Select the link, so copying it by hand is one step.
      if (link.current) window.getSelection()?.selectAllChildren(link.current);
    }
  }
  return (
    <li className="rounded-xl border border-line bg-raised p-3">
      <p className="font-semibold">{name}</p>
      <p ref={link} className="break-all text-sm text-ink-muted select-all">
        {url}
      </p>
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={copied === "yes" ? `Copied the message for ${name}` : `Copy message for ${name}`}
        className="mt-2 min-h-11 rounded-xl border-2 border-line-strong px-4 font-semibold"
      >
        {copied === "yes" ? "Copied" : "Copy message"}
      </button>
      {copied === "failed" && (
        <p role="alert" className="mt-2 text-sm font-semibold text-danger-ink">
          This browser did not let the page copy. Select the link above and copy it by hand.
        </p>
      )}
    </li>
  );
}
