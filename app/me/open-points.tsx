import Link from "next/link";
import { CaretRight } from "@phosphor-icons/react/dist/ssr";
import { shortDay } from "@/app/lib/log-lines";
import type { PathView } from "@/app/lib/path-view";

/** Lines a PAX can still claim, folded: worth a look now and then, not on every visit. */
export function OpenPoints({
  unclaimed: { rows, points },
  heading,
}: Pick<PathView, "unclaimed"> & { heading: string }) {
  if (!rows.length) return null;
  return (
    <details className="group mt-6 rounded-2xl border border-line bg-raised">
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-2 px-4 focus-visible:outline-2 focus-visible:outline-ink [&::-webkit-details-marker]:hidden">
        <h2 className="flex-1 text-lg font-black">{heading}</h2>
        {points > 0 && <span className="font-semibold text-ink-muted">{points}</span>}
        <CaretRight size={18} weight="bold" aria-hidden className="transition-transform group-open:rotate-90" />
      </summary>
      <ul className="divide-y divide-line border-t border-line px-4">
        {rows.map((r) => (
          <li key={r.id} className="flex items-center gap-3 py-2">
            <div className="min-w-0 flex-1 wrap-anywhere">
              <p className="font-semibold">{r.name}</p>
              <p className="text-sm text-ink-muted">
                {[r.points !== null ? `${r.points} points` : null, r.progress].filter(Boolean).join(" · ")}
              </p>
            </div>
            <Link
              href={`/log?day=${r.openDay}`}
              aria-label={`Log it for ${shortDay(r.openDay)}: ${r.name}`}
              className="inline-flex min-h-11 shrink-0 items-center rounded-lg px-2 font-semibold text-accent-ink underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ink"
            >
              Log it
            </Link>
          </li>
        ))}
      </ul>
    </details>
  );
}
