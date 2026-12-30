"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { authClient } from "@/app/lib/auth-client";
import { passkeyCancelled } from "@/app/lib/passkey-cancelled";
import { passkeyHere, signInWithPasskey } from "@/app/lib/passkey-device";
import { readSignInLink } from "@/app/lib/sign-in-link";

const input = "mt-1 min-h-11 w-full rounded-xl border-2 border-line-strong bg-raised px-3 text-base";
const button = "mt-4 min-h-11 w-full rounded-xl bg-accent px-5 font-semibold text-on-accent disabled:opacity-60";
const plainButton = "mt-2 min-h-11 w-full rounded-xl border-2 border-line-strong px-5 font-semibold";

// A code takes 3 wrong tries, then never works again. Sign-in also takes only 3
// tries a minute, so the fourth gets 429 while the code is already dead.
const TRIES = 3;
const DEAD_CODE = "That code has had 3 wrong tries and no longer works. Press Send a new code.";
const WAIT = "Too many tries. Wait a minute, then enter the code again.";

const onHashChange = (changed: () => void) => {
  window.addEventListener("hashchange", changed);
  return () => window.removeEventListener("hashchange", changed);
};

/** Starts over when an emailed link opens in a tab that already shows this page. */
export function SignInForm() {
  const hash = useSyncExternalStore(onHashChange, () => window.location.hash, () => "");
  return <Form key={hash} link={readSignInLink(hash)} />;
}

function Form({ link }: { link: { email: string; code: string } | null }) {
  const router = useRouter();
  const [email, setEmail] = useState(link?.email ?? "");
  const [code, setCode] = useState(link?.code ?? "");
  const [step, setStep] = useState<"email" | "code">(link ? "code" : "email");
  const [fromLink, setFromLink] = useState(link !== null);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Wrong tries on the code sent last.
  const [wrong, setWrong] = useState(0);

  async function sendCode(e: React.FormEvent) {
    e.preventDefault();
    touched.current = true;
    setBusy(true);
    setSending(true);
    setError(null);
    try {
      const { error: failed } = await authClient.emailOtp.sendVerificationOtp({ email: email.trim(), type: "sign-in" });
      // An address that is not on the list gets the same answer, so this page
      // never says who is an organizer.
      if (failed?.status === 429) setError("Too many tries. Wait a minute and try again.");
      else {
        setStep("code");
        setCode("");
        setFromLink(false);
        setWrong(0);
      }
    } catch {
      setError("That did not send. Check your signal and try again.");
    } finally {
      setBusy(false);
      setSending(false);
    }
  }

  async function signIn(e: React.FormEvent) {
    e.preventDefault();
    touched.current = true;
    setBusy(true);
    setError(null);
    try {
      const { error: failed } = await authClient.signIn.emailOtp({ email: email.trim(), otp: code.trim() });
      if (failed) {
        // 403 is Better Auth's TOO_MANY_ATTEMPTS: the code is used up.
        if (failed.status === 403 || (failed.status === 429 && wrong >= TRIES)) setError(DEAD_CODE);
        else if (failed.status === 429) setError(WAIT);
        else {
          setWrong(wrong + 1);
          setError("That code did not work. Codes last 10 minutes. Check it, or press Send a new code.");
        }
        return;
      }
      // Replaced, so Back never returns to a used code.
      router.replace("/organizer/passkey");
      router.refresh();
    } catch {
      setError("That did not send. Check your signal and try again.");
    } finally {
      setBusy(false);
    }
  }

  // Set at the first tap: from then on, a passkey that was opened unasked says nothing.
  const touched = useRef(false);
  const finishPasskey = useCallback(
    ({ error: failed }: Awaited<ReturnType<typeof signInWithPasskey>>, asked: boolean) => {
      if (!failed) {
        router.replace("/organizer");
        router.refresh();
      }
      // Opened unasked, only the site's own refusal is worth a message: some browsers want a tap first.
      else if (failed.status === 401 || (asked && !passkeyCancelled(failed))) setError("That passkey did not work. Use an emailed code.");
    },
    [router],
  );

  async function passkeyTapped() {
    touched.current = true;
    setBusy(true);
    setError(null);
    try {
      finishPasskey(await signInWithPasskey(), true);
    } catch {
      setError("That did not work. Check your signal and try again.");
    } finally {
      setBusy(false);
    }
  }

  // A device where a passkey worked before is asked for it at once. Not after an
  // emailed link, and not right after Sign out.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    // Read from the address: the first render of a page from the server has no link yet.
    const { hash, search } = window.location;
    if (readSignInLink(hash) || new URLSearchParams(search).has("signed-out") || !passkeyHere()) return;
    signInWithPasskey().then(
      (result) => {
        if (!result.error || !touched.current) finishPasskey(result, false);
      },
      () => undefined, // No signal: the page is still there to use.
    );
  }, [finishPasskey]);

  if (step === "email")
    return (
      <form onSubmit={(e) => void sendCode(e)} className="mt-4">
        <label htmlFor="email" className="block text-sm font-semibold">
          Email
        </label>
        <input
          id="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className={input}
        />
        <button type="submit" disabled={busy} className={button}>
          {sending ? "Sending" : "Send me a code"}
        </button>
        <button type="button" disabled={busy} onClick={() => void passkeyTapped()} className={plainButton}>
          Use a passkey
        </button>
        {error && (
          <p role="alert" className="mt-3 font-semibold text-danger-ink">
            {error}
          </p>
        )}
      </form>
    );

  return (
    <form onSubmit={(e) => void signIn(e)} className="mt-4">
      <p role="status" className="wrap-anywhere">
        {fromLink ? `Signing in as ${email}.` : "If that address is on the list, a code is on its way."}
      </p>
      <label htmlFor="code" className="mt-4 block text-sm font-semibold">
        Code
      </label>
      <input
        id="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        required
        value={code}
        onChange={(e) => setCode(e.target.value)}
        className={input}
      />
      <button type="submit" disabled={busy} className={button}>
        {busy ? "Checking" : "Sign in"}
      </button>
      <button type="button" disabled={busy} onClick={(e) => void sendCode(e)} className={plainButton}>
        Send a new code
      </button>
      <button
        type="button"
        onClick={() => {
          setStep("email");
          setCode("");
          setError(null);
        }}
        className={plainButton}
      >
        Use a different address
      </button>
      {error && (
        <p role="alert" className="mt-3 font-semibold text-danger-ink">
          {error}
        </p>
      )}
    </form>
  );
}
