"use client";

import { newLinkAction } from "./actions";
import { CopyLink } from "./copy-link";
import { OrgForm } from "./org-form";

/** Replaces the PAX's link. Every phone signed in with the old one is signed out. */
export function NewLink({ paxId, name, inList = false }: { paxId: string; name: string; inList?: boolean }) {
  return (
    <OrgForm
      action={newLinkAction}
      label="New link"
      // In a list each button is outlined, and its name says whose link it makes.
      outline={inList}
      ariaLabel={inList ? `New link for ${name}` : undefined}
      confirm="Make a new link? The old link stops working and every phone signed in with it is signed out."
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
