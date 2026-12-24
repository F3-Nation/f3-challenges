"use client";

import { useState } from "react";
import type { LoggableActivity } from "@/app/lib/organizer-view";
import { logForPaxAction } from "../../actions";
import { OrgForm } from "../../org-form";
import { field, labelClass } from "../../styles";

/** Log for a PAX. It asks only for what the picked line takes: an amount, an AO, a note. */
export function LogForForm({
  paxId,
  lines,
  aos,
  from,
  day,
}: {
  paxId: string;
  lines: LoggableActivity[];
  aos: { id: string; name: string }[];
  /** The season's first day. */
  from: string;
  /** The latest day that can be picked, and the one filled in. */
  day: string;
}) {
  const first = lines[0]?.id ?? "";
  const [lineId, setLineId] = useState(first);
  const line = lines.find((a) => a.id === lineId);
  return (
    // A save empties the form, which puts the first line back in the box.
    <OrgForm action={logForPaxAction} label="Log it" clearOnSave onSaved={() => setLineId(first)}>
      <p className="text-sm text-ink-muted">Any date in the season, also after logging has closed for PAX.</p>
      <input type="hidden" name="paxId" value={paxId} />
      <label htmlFor="log-activity" className={labelClass}>
        What
      </label>
      <select id="log-activity" name="activityId" onChange={(e) => setLineId(e.target.value)} className={field}>
        {lines.map((a) => (
          <option key={a.id} value={a.id}>
            {a.unit ? `${a.name}, in ${a.unit}` : a.name}
          </option>
        ))}
      </select>
      {line?.aoKind && (
        <>
          <label htmlFor="log-ao" className={labelClass}>
            AO
          </label>
          <select id="log-ao" name="aoId" className={field}>
            <option value="">No AO</option>
            {aos.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </>
      )}
      <label htmlFor="log-day" className={labelClass}>
        Day
      </label>
      <input id="log-day" name="day" type="date" min={from} max={day} defaultValue={day} className={field} />
      {line?.unit && (
        <>
          <label htmlFor="log-amount" className={labelClass}>
            Amount in {line.unit}
          </label>
          <input id="log-amount" name="amount" inputMode="decimal" autoComplete="off" className={field} />
        </>
      )}
      {line?.noteRequired && (
        <>
          <label htmlFor="log-note" className={labelClass}>
            Note
          </label>
          <input id="log-note" name="note" className={field} />
        </>
      )}
    </OrgForm>
  );
}
