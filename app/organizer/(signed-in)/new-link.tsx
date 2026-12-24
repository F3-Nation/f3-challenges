"use client";

import { newLinkAction } from "./actions";
import { CopyLink } from "./copy-link";
import { OrgForm } from "./org-form";
import { tapRow } from "./styles";

/**
 * Replaces the PAX's link. Every phone signed in with the old one is signed out.
 * In the list it is a button on a PAX's row. On a PAX's page it is a whole row.
 */
export function NewLink({ paxId, name, inList = false }: { paxId: string; name: string; inList?: boolean }) {
  return (
    <OrgForm
      action={newLinkAction}
      label={
        inList ? (
          "New link"
        ) : (
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">Make a new link</span>
            <span className="block text-sm text-ink-muted">The old link stops working</span>
          </span>
        )
      }
      buttonClass={inList ? undefined : `${tapRow} disabled:opacity-60`}
      // In a list each button is outlined, and its name says whose link it makes.
      outline={inList}
      ariaLabel={inList ? `New link for ${name}` : undefined}
      confirm="Make a new link? Use this when a link is lost or forwarded. The old link stops working and every phone signed in with it is signed out."
      done={(r) => (
        <div role="status">
          <p className="text-sm">This link shows once. Copy it now.</p>
          <ul className="mt-2">
            <CopyLink name={name} token={r.token} />
          </ul>
        </div>
      )}
    >
      <input type="hidden" name="paxId" value={paxId} />
    </OrgForm>
  );
}
