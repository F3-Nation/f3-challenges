"use client";

import { useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import Link from "next/link";
import { AndroidLogo, AppleLogo, CheckCircle } from "@phosphor-icons/react";
import { getCode } from "./actions";

type Platform = "ios" | "android";

const PLATFORMS: Platform[] = ["ios", "android"];
const LABEL: Record<Platform, string> = { ios: "iPhone", android: "Android" };

const subscribe = () => () => {};

function useClient<T>(read: () => T, server: T): T {
  return useSyncExternalStore(subscribe, read, () => server);
}

const standalone = () =>
  window.matchMedia("(display-mode: standalone)").matches ||
  (window.navigator as unknown as { standalone?: boolean }).standalone === true;
const phone = (): Platform => (/android/i.test(navigator.userAgent) ? "android" : "ios");

function Steps({ steps }: { steps: string[] }) {
  return (
    <ol className="mt-3 space-y-3">
      {steps.map((text, i) => (
        <li key={text} className="flex gap-3">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-orange-700 text-sm font-bold text-white">
            {i + 1}
          </span>
          <span>{text}</span>
        </li>
      ))}
    </ol>
  );
}

export function InstallGuide({ signedIn }: { signedIn: boolean }) {
  const installed = useClient(standalone, false);
  const detected = useClient(phone, "ios");
  const [chosen, setChosen] = useState<Platform | null>(null);
  const platform = chosen ?? detected;
  const tabs = useRef<Partial<Record<Platform, HTMLButtonElement | null>>>({});

  // WAI-ARIA tabs: arrows, Home and End move between tabs and select them.
  function onTabKey(e: KeyboardEvent) {
    const at = PLATFORMS.indexOf(platform);
    const last = PLATFORMS.length - 1;
    const to = { ArrowRight: at === last ? 0 : at + 1, ArrowLeft: at === 0 ? last : at - 1, Home: 0, End: last }[
      e.key
    ];
    if (to === undefined) return;
    e.preventDefault();
    const next = PLATFORMS[to];
    setChosen(next);
    tabs.current[next]?.focus();
  }

  if (installed) {
    return (
      <div className="mt-6 rounded-2xl bg-green-50 p-5 text-center">
        <CheckCircle size={40} weight="fill" aria-hidden className="mx-auto text-green-700" />
        <p className="mt-2 text-lg font-semibold">Nothing to install here.</p>
        <p className="mt-1">
          Go to <Link href="/log" className="font-semibold underline">Log</Link> to log your post.
        </p>
        {!signedIn && (
          <p className="mt-3">
            Not signed in? <Link href="/connect" className="font-semibold underline">Enter a code</Link>.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="mt-4">
      <div role="tablist" aria-label="Phone type" onKeyDown={onTabKey} className="flex rounded-xl bg-slate-200 p-1">
        {PLATFORMS.map((p) => (
          <button
            key={p}
            ref={(el) => {
              tabs.current[p] = el;
            }}
            type="button"
            role="tab"
            id={`tab-${p}`}
            aria-selected={platform === p}
            aria-controls={`panel-${p}`}
            tabIndex={platform === p ? 0 : -1}
            onClick={() => setChosen(p)}
            className={`flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg font-semibold ${
              platform === p ? "bg-white text-slate-900 shadow-sm" : "text-slate-700"
            }`}
          >
            {p === "ios" ? <AppleLogo size={18} weight="fill" aria-hidden /> : <AndroidLogo size={18} weight="fill" aria-hidden />}
            {LABEL[p]}
          </button>
        ))}
      </div>

      {PLATFORMS.map((p) => (
        <section
          key={p}
          role="tabpanel"
          id={`panel-${p}`}
          aria-labelledby={`tab-${p}`}
          tabIndex={0}
          hidden={platform !== p}
          className="mt-4"
        >
          {platform === p && (p === "ios" ? <IosSteps signedIn={signedIn} /> : <AndroidSteps />)}
        </section>
      ))}
    </div>
  );
}

function IosSteps({ signedIn }: { signedIn: boolean }) {
  return (
    <>
      <p className="rounded-xl bg-orange-50 p-3">
        Open your personal link in Safari and tap Continue before you add the app to your home screen. The home
        screen app copies Safari&apos;s sign-in once, when you add it, so most PAX never need a code.
      </p>
      <Steps
        steps={[
          "Open your personal link in Safari and tap Continue.",
          "Tap the Share button at the bottom of Safari.",
          "Scroll down and tap Add to Home Screen.",
          "Tap Add in the top right corner.",
        ]}
      />
      <video className="mt-4 w-full rounded-xl" controls muted playsInline loop aria-label="How to add to the home screen on iPhone">
        <source src="/ios.mp4" type="video/mp4" />
      </video>
      <CodeBox signedIn={signedIn} />
    </>
  );
}

function AndroidSteps() {
  return (
    <>
      <p className="rounded-xl bg-orange-50 p-3">
        The installed app shares Chrome&apos;s sign-in, so there is nothing else to do after you install it.
      </p>
      <Steps
        steps={[
          "Open your personal link in Chrome and tap Continue.",
          "Tap the menu button with three dots in the top right.",
          "Tap Add to Home screen or Install app.",
          "Tap Add or Install to confirm.",
        ]}
      />
      <video className="mt-4 w-full rounded-xl" controls muted playsInline loop aria-label="How to install on Android">
        <source src="/android.mp4" type="video/mp4" />
      </video>
    </>
  );
}

/** For an iPhone app that opened signed out: a code to type into Connect. */
function CodeBox({ signedIn }: { signedIn: boolean }) {
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!signedIn)
    return (
      <p className="mt-6 text-slate-800">
        Already added the app and it asks you to connect? Open your personal link in Safari, then come back here for a
        code.
      </p>
    );

  async function fetchCode() {
    setBusy(true);
    setError(null);
    try {
      const result = await getCode();
      if (result.ok) setCode(result.code);
      else setError(result.reason);
    } catch {
      setError("Could not get a code. Check your signal and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-6 rounded-2xl border border-slate-300 p-4">
      <h2 className="font-bold">The app asks you to connect?</h2>
      <p className="mt-1 text-slate-800">Get a code here, then type it in the app on the Connect screen.</p>
      <button
        type="button"
        onClick={() => void fetchCode()}
        disabled={busy}
        className="mt-3 min-h-11 w-full rounded-xl bg-orange-700 py-3 text-lg font-semibold text-white disabled:opacity-60"
      >
        {busy ? "Getting a code" : code ? "Get a new code" : "Get my code"}
      </button>
      {code && (
        <div role="status" className="mt-3 text-center">
          <p className="font-mono text-3xl font-black tracking-widest">
            {code.slice(0, 4)} {code.slice(4)}
          </p>
          <p className="mt-1 text-sm">Works once and lasts 15 minutes.</p>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm font-semibold text-red-800">
          {error}
        </p>
      )}
    </div>
  );
}
