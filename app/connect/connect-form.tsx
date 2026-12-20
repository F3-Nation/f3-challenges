"use client";

import { useActionState } from "react";
import { connect, type ConnectResult } from "./actions";

export function ConnectForm() {
  const [result, action, pending] = useActionState<ConnectResult, FormData>(connect, undefined);
  return (
    <form action={action} className="mt-6">
      <label htmlFor="text" className="block text-sm font-semibold">
        Code or link
      </label>
      <input
        id="text"
        name="text"
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        required
        className="mt-1 min-h-11 w-full rounded-xl border border-line-strong px-3 text-lg"
      />
      {result && !result.ok && (
        <p role="alert" className="mt-3 text-sm font-semibold text-danger-ink">
          {result.reason}
        </p>
      )}
      <button
        disabled={pending}
        className="mt-4 min-h-11 w-full rounded-xl bg-accent py-3 text-lg font-semibold text-on-accent disabled:opacity-60"
      >
        {pending ? "Checking" : "Connect"}
      </button>
    </form>
  );
}
