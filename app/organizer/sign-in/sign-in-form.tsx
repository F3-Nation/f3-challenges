"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient } from "@/app/lib/auth-client";

const input = "mt-1 min-h-11 w-full rounded-xl border-2 border-line-strong bg-raised px-3 text-base";
const button = "mt-4 min-h-11 w-full rounded-xl bg-accent px-5 font-semibold text-on-accent disabled:opacity-60";
const plainButton = "mt-2 min-h-11 w-full rounded-xl border-2 border-line-strong px-5 font-semibold";

// A code takes 3 wrong tries, then never works again. Sign-in also takes only 3
// tries a minute, so the fourth gets 429 while the code is already dead.
const TRIES = 3;
const DEAD_CODE = "That code has had 3 wrong tries and no longer works. Press Send a new code.";
const WAIT = "Too many tries. Wait a minute, then enter the code again.";

export function SignInForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Wrong tries on the code sent last.
  const [wrong, setWrong] = useState(0);

  async function sendCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { error: failed } = await authClient.emailOtp.sendVerificationOtp({ email: email.trim(), type: "sign-in" });
      // An address that is not on the list gets the same answer, so this page
      // never says who is an organizer.
      if (failed?.status === 429) setError("Too many tries. Wait a minute and try again.");
      else {
        setStep("code");
        setCode("");
        setWrong(0);
      }
    } catch {
      setError("That did not send. Check your signal and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function signIn(e: React.FormEvent) {
    e.preventDefault();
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
      router.push("/organizer");
      router.refresh();
    } catch {
      setError("That did not send. Check your signal and try again.");
    } finally {
      setBusy(false);
    }
  }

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
          {busy ? "Sending" : "Send me a code"}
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
      <p role="status">If that address is on the list, a code is on its way.</p>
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
