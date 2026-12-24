"use client";

import Link from "next/link";
import { useState } from "react";
import { NewLink } from "../new-link";
import { field, labelClass, twoColumns } from "../styles";

type Row = { id: string; name: string; detail: string; points: number };

/** The list and its search box. `empty` is what it says when the list itself has nobody. */
export function PaxList({ rows, newLinks, empty }: { rows: Row[]; newLinks: boolean; empty: string }) {
  const [find, setFind] = useState("");
  const wanted = find.trim().toLowerCase();
  const matches = (r: Row) => r.name.toLowerCase().includes(wanted);
  const none = rows.length === 0 ? empty : rows.some(matches) ? null : "No PAX by that name.";

  return (
    <div className="mt-4">
      <label htmlFor="find" className={labelClass}>
        Find a PAX
      </label>
      <input
        id="find"
        type="search"
        autoComplete="off"
        value={find}
        onChange={(e) => setFind(e.target.value)}
        className={`mt-1 min-[1200px]:w-[calc(50%-1.5rem)] ${field}`}
      />
      <ul className={`mt-2 ${twoColumns}`}>
        {rows.map((r) => (
          // Hidden, not removed: a new link shows once, and typing must not throw it away.
          <li key={r.id} hidden={!matches(r)} className="border-b border-line py-1.5">
            <Link
              href={`/organizer/pax/${r.id}`}
              className="flex min-h-11 items-center gap-3 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
            >
              <span className="min-w-0 flex-1 wrap-anywhere">
                <span className="block font-semibold">{r.name}</span>
                <span className="block text-sm text-ink-muted">{r.detail}</span>
              </span>
              <span className="shrink-0 text-xl font-extrabold tabular-nums font-stretch-condensed">
                {r.points}
                <span className="sr-only"> {r.points === 1 ? "point" : "points"}</span>
              </span>
            </Link>
            {newLinks && <NewLink paxId={r.id} name={r.name} inList />}
          </li>
        ))}
      </ul>
      {none && (
        <p role="status" className="py-3">
          {none}
        </p>
      )}
    </div>
  );
}
