"use client";

import { useState } from "react";

/** The message an organizer sends. It says to open the link in the PAX's own browser. */
export const linkMessage = (url: string) =>
  `Iron Clad 2027: your personal link is ${url} . Open it in Safari or Chrome and press Continue. It is yours alone, so do not forward it. If Slack opens it in its own browser, open it again in Safari or Chrome.`;

/** A link shown once, with a button that copies the whole message. Nothing stores it. */
export function CopyLink({ name, token }: { name: string; token: string }) {
  const [copied, setCopied] = useState(false);
  const url = `${window.location.origin}/p/${token}`;
  async function copy() {
    try {
      await navigator.clipboard.writeText(linkMessage(url));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <li className="rounded-xl border border-slate-300 bg-white p-3">
      <p className="font-semibold">{name}</p>
      <p className="break-all text-sm text-slate-700">{url}</p>
      <button
        type="button"
        onClick={() => void copy()}
        className="mt-2 min-h-11 rounded-xl border-2 border-slate-700 px-4 font-semibold"
      >
        {copied ? "Copied" : "Copy message"}
      </button>
    </li>
  );
}
