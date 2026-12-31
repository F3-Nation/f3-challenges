"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient } from "@/app/lib/auth-client";
import { passkeyCancelled } from "@/app/lib/passkey-cancelled";
import { addPasskey } from "@/app/lib/passkey-device";

const link = "min-h-11 px-3 font-semibold text-ink underline disabled:opacity-60";

/** Signs out every other phone first: a passkey is mostly removed because its phone is gone. */
async function remove(id: string) {
  const out = await authClient.revokeOtherSessions();
  return out.error ? out : authClient.passkey.deletePasskey({ id });
}

/** The signed-in organizer's own passkeys: add one, or remove one. */
export function Passkeys({ saved }: { saved: { id: string; label: string }[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);

  async function run(act: () => Promise<{ error?: { status?: number; code?: string } | null } | undefined>, done: string, failed: string) {
    setBusy(true);
    setSaid(null);
    try {
      const error = (await act())?.error;
      if (!error) setSaid({ text: done, failed: false });
      // Adding one asks for a sign-in from the last day.
      else if (error.code === "SESSION_NOT_FRESH") setSaid({ text: "Sign out, sign in again, then add the passkey.", failed: true });
      else if (error.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") setSaid({ text: "This device already has a passkey here.", failed: true });
      else if (!passkeyCancelled(error)) setSaid({ text: failed, failed: true });
      router.refresh();
    } catch {
      setSaid({ text: failed, failed: true });
    } finally {
      setBusy(false);
      setRemoving(null);
    }
  }

  return (
    <section>
      <h2 className="text-xl">Passkeys</h2>
      <p className="mt-1 text-sm text-ink-muted">Sign in with your face, finger or device PIN. The emailed code always works too.</p>
      {saved.length > 0 && (
        <ul className="mt-2">
          {saved.map((p) => (
            <li key={p.id} className="flex min-h-14 flex-wrap items-center justify-between gap-x-3 border-b border-line">
              <span className="min-w-0 wrap-anywhere">{p.label}</span>
              {removing === p.id ? (
                <span>
                  <span className="block text-sm text-ink-muted">This also signs out your other devices.</span>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={`Yes, remove ${p.label}`}
                    onClick={() => void run(() => remove(p.id), "Passkey removed. Your other devices are signed out.", "That did not work. Try again.")}
                    className={link}
                  >
                    Yes, remove it
                  </button>
                  <button type="button" disabled={busy} onClick={() => setRemoving(null)} className={link}>
                    Keep it
                  </button>
                </span>
              ) : (
                <button type="button" disabled={busy} aria-label={`Remove ${p.label}`} onClick={() => setRemoving(p.id)} className={link}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={() => void run(addPasskey, "Passkey added. Use it the next time you sign in.", "The passkey was not added. Try again, or use Safari or Chrome.")}
        className="mt-3 min-h-11 rounded-xl border-2 border-line-strong px-5 font-semibold disabled:opacity-60"
      >
        Add a passkey
      </button>
      {said && (
        <p role={said.failed ? "alert" : "status"} className={`mt-2 font-semibold ${said.failed ? "text-danger-ink" : ""}`}>
          {said.text}
        </p>
      )}
    </section>
  );
}
