"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";
import { BAR, THEME_KEY } from "./theme-script";

type Choice = "system" | "light" | "dark";

const CHOICES: { value: Choice; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

// Same-tab changes do not fire "storage", so the switch announces its own.
const CHANGED = "themechange";

function stored(): Choice {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGED, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGED, onChange);
  };
}

// The attribute and the two theme-color metas. System is no attribute and the
// metas go back to the color for their own media query.
function apply(choice: Choice) {
  const root = document.documentElement;
  if (choice === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", choice);
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
    const own = (m.getAttribute("media") ?? "").includes("dark") ? BAR.dark : BAR.light;
    m.setAttribute("content", choice === "system" ? own : BAR[choice]);
  });
}

export function ThemeSwitch() {
  // null on the server, so aria-pressed is left off the server HTML and no
  // button looks chosen until the browser has read the stored choice.
  const current = useSyncExternalStore<Choice | null>(subscribe, stored, () => null);

  // Strict Mode in dev clears attributes set on html before hydration, so
  // put the stored choice back once this mounts.
  useLayoutEffect(() => {
    apply(stored());
  }, []);

  function choose(choice: Choice) {
    try {
      if (choice === "system") localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, choice);
    } catch {
      // Storage can be blocked. The choice still holds until the next load.
    }
    apply(choice);
    window.dispatchEvent(new Event(CHANGED));
  }

  return (
    <fieldset>
      <legend className="text-sm font-bold uppercase tracking-wide text-ink-muted">Theme</legend>
      <div className="mt-2 flex flex-wrap gap-2">
        {CHOICES.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            data-theme-choice={value}
            aria-pressed={current === null ? undefined : current === value}
            onClick={() => choose(value)}
            className="min-h-11 min-w-20 flex-1 rounded-xl border border-line-strong px-3 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
          >
            {label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
