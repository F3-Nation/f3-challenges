"use client";

import { importRosterAction } from "./actions";
import { CopyLink } from "./copy-link";
import { OrgForm, field, labelClass } from "./org-form";

/** Paste names, one per line. The links come back once and are not stored. */
export function RosterImport() {
  return (
    <OrgForm
      action={importRosterAction}
      label="Add to roster"
      clearOnSave
      done={(r) => (
        <div role="status">
          <p className="font-semibold">
            Added {r.added.length}
            {r.skipped.length ? `, skipped ${r.skipped.length} already on the roster` : ""}.
          </p>
          {r.added.length > 0 && (
            <>
              <p className="mt-1 text-sm">These links show once. Copy each one now. If you lose one, press New link on that PAX.</p>
              <ul className="mt-2 space-y-2">
                {r.added.map((a) => (
                  <CopyLink key={a.token} name={a.name} token={a.token} />
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    >
      <label htmlFor="names" className={labelClass}>
        Names, one per line
      </label>
      <textarea id="names" name="names" rows={5} className={`${field} py-2`} />
    </OrgForm>
  );
}
