"use client";

import { useState } from "react";
import { importRosterAction } from "../../actions";
import { CopyLink } from "../../copy-link";
import { OrgForm } from "../../org-form";
import { field, labelClass } from "../../styles";

/**
 * Paste names, one per line. The links come back once and are not stored, so
 * they are kept here, outside the form's result: a later press that adds nobody,
 * or fails, must not take away links that have not been copied yet.
 */
export function RosterImport() {
  const [links, setLinks] = useState<{ name: string; token: string }[]>([]);
  return (
    <>
      <OrgForm
        action={importRosterAction}
        label="Add and make links"
        clearOnSave
        onSaved={({ added }) => setLinks((before) => [...added, ...before])}
        done={({ added, skipped }) => (
          <p role="status" className="font-semibold">
            {added.length ? `Added ${added.length}.` : "Nobody new to add."}
            {skipped.length > 0 && ` ${skipped.length} already on the roster.`}
          </p>
        )}
      >
        <label htmlFor="names" className={labelClass}>
          F3 names, one per line
        </label>
        <textarea id="names" name="names" rows={5} className={`${field} py-2`} />
        <p className="text-sm text-ink-muted">Names already on the roster are skipped.</p>
      </OrgForm>
      {links.length > 0 && (
        <section className="mt-6">
          <h2 className="text-xl">
            {links.length} {links.length === 1 ? "link" : "links"} to send
          </h2>
          <p className="mt-1 text-ink-muted">
            Each link shows once. Copy it now and send it to that PAX. If you lose one, press New link on that PAX.
          </p>
          <ul className="mt-2 space-y-2">
            {links.map((l) => (
              <CopyLink key={l.token} name={l.name} token={l.token} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
