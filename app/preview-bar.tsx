import { cookies } from "next/headers";
import { choices, FLAG_COOKIE } from "@/app/lib/flag-rules";

/** Tells a tester what `?flag=` changed on this device. Nobody else sees it. */
export async function PreviewBar() {
  const chosen = [...choices((await cookies()).get(FLAG_COOKIE)?.value)];
  if (!chosen.length) return null;
  return (
    <aside aria-label="Preview" className="flex flex-wrap items-center gap-x-3 border-b border-line px-4.5 text-sm">
      <p className="wrap-anywhere">
        Preview on this device: {chosen.map(([name, on]) => `${name} ${on ? "on" : "off"}`).join(", ")}
      </p>
      {/* A plain link: the page must load again without the flag. */}
      <a href="?flag=none" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-2">
        Stop preview
      </a>
    </aside>
  );
}
