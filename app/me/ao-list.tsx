import { CaretRight, Check } from "@phosphor-icons/react/dist/ssr";

const ROW = "flex min-h-13 items-center gap-3 border-b border-line py-1.5";

/**
 * The AOs a PAX has posted at, folded, and what is left for the season-long
 * Gauntlet. `toGo` is null when there is nothing to go for, and always for
 * another PAX.
 */
export function AoList({
  title = "AOs you have posted at",
  posted,
  toGo,
}: {
  title?: string;
  posted: string[];
  toGo: { name: string }[] | null;
}) {
  const left = toGo ?? [];
  return (
    <details className="group">
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 border-b border-line py-1.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1 wrap-anywhere">
          <span className="block text-xl font-black font-stretch-condensed">{title}</span>
          <span className="block text-sm text-ink-muted">
            {posted.length} {posted.length === 1 ? "AO" : "AOs"}
            {left.length > 0 && `, ${left.length} to go for the season Gauntlet`}
          </span>
        </span>
        <CaretRight size={20} weight="bold" aria-hidden className="shrink-0 group-open:rotate-90" />
      </summary>
      <ul>
        {posted.map((name) => (
          <li key={name} className={ROW}>
            <span className="min-w-0 flex-1 font-semibold wrap-anywhere">{name}</span>
            <Check size={22} weight="bold" aria-hidden className="shrink-0" />
            <span className="sr-only">posted</span>
          </li>
        ))}
        {left.map(({ name }) => (
          <li key={name} className={ROW}>
            <span className="min-w-0 flex-1 text-ink-muted wrap-anywhere">{name}</span>
            <span className="shrink-0 text-sm text-ink-muted">To go</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
