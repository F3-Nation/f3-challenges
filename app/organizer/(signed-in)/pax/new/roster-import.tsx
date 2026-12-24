"use client";

import { importRosterAction } from "../../actions";
import { CopyLink } from "../../copy-link";
import { OrgForm, field, labelClass } from "../../org-form";

/** Paste names, one per line. The links come back once and are not stored. */
export function RosterImport() {
  return (
    <OrgForm
      action={importRosterAction}
      label="Add and make links"
      clearOnSave
      done={({ added, skipped }) => {
        const already = skipped.length ? `${skipped.length} already on the roster.` : "";
        return (
          <div role="status">
            <h2 className="text-xl">
              {added.length} {added.length === 1 ? "link" : "links"} to send
            </h2>
            <p className="mt-1 text-ink-muted">
              {added.length > 0 && "Each link shows once. Copy it now and send it to that PAX. "}
              {already}
            </p>
            {added.length > 0 && (
              <ul className="mt-2 space-y-2">
                {added.map((a) => (
                  <CopyLink key={a.token} name={a.name} token={a.token} />
                ))}
              </ul>
            )}
          </div>
        );
      }}
    >
      <label htmlFor="names" className={labelClass}>
        F3 names, one per line
      </label>
      <textarea id="names" name="names" rows={5} className={`${field} py-2`} />
      <p className="text-sm text-ink-muted">Names already on the roster are skipped.</p>
    </OrgForm>
  );
}
