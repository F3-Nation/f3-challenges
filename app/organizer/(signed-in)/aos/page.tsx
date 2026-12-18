import { asc } from "drizzle-orm";
import type { Metadata } from "next";
import { requireOrganizer } from "@/app/lib/auth";
import { GAUNTLET_LIST_RULE } from "@/app/lib/awards";
import { getDb } from "@/db/client";
import { ao } from "@/db/schema";
import { addAoAction, updateAoAction } from "../actions";
import { OrgForm, field, labelClass } from "../org-form";

export const metadata: Metadata = {
  title: "AOs | Iron Clad 2027",
  robots: { index: false, follow: false },
};

const KINDS = [
  { value: "regular", label: "Regular" },
  { value: "black_ops", label: "Black Ops" },
  { value: "outpost", label: "Outpost" },
];

function Fields({ id, row }: { id: string; row?: typeof ao.$inferSelect }) {
  return (
    <>
      <label htmlFor={`name-${id}`} className={labelClass}>
        Name
      </label>
      <input id={`name-${id}`} name="name" defaultValue={row?.name} className={field} />
      <label htmlFor={`kind-${id}`} className={labelClass}>
        Kind
      </label>
      <select id={`kind-${id}`} name="kind" defaultValue={row?.kind ?? "regular"} className={field}>
        {KINDS.map((k) => (
          <option key={k.value} value={k.value}>
            {k.label}
          </option>
        ))}
      </select>
      <label className="flex min-h-11 items-center gap-2 font-semibold">
        <input type="checkbox" name="inGauntlet" defaultChecked={row?.inGauntlet ?? false} className="size-6" />
        Counts for the Gauntlet
      </label>
    </>
  );
}

export default async function Aos() {
  await requireOrganizer();
  const rows = await getDb().select().from(ao).orderBy(asc(ao.name));
  return (
    <main>
      <h1 className="text-2xl font-black">AOs</h1>
      <p className="mt-1 text-slate-700">Turn an AO off to hide it from the log page. Points already earned there stay.</p>
      <p className="mt-2 text-slate-700">
        The Gauntlet and the Modified Gauntlet are worked out from posts at the AOs marked &ldquo;Counts for the Gauntlet&rdquo;.{" "}
        <span className="font-semibold">{GAUNTLET_LIST_RULE}</span> Before the season opens it can change any day. Awards
        already paid stay when the list changes.
      </p>
      <ul className="mt-4 space-y-3">
        {rows.map((r) => (
          <li key={r.id} className="rounded-xl border border-slate-300 bg-white p-3">
            <OrgForm action={updateAoAction} label="Save" className="space-y-3">
              <input type="hidden" name="aoId" value={r.id} />
              <Fields id={r.id} row={r} />
              <label className="flex min-h-11 items-center gap-2 font-semibold">
                <input type="checkbox" name="active" defaultChecked={r.active} className="size-6" />
                On the log page
              </label>
            </OrgForm>
          </li>
        ))}
        {rows.length === 0 && <li>No AOs yet.</li>}
      </ul>
      <h2 className="mt-8 text-lg font-bold">Add an AO</h2>
      <OrgForm action={addAoAction} label="Add AO" className="mt-2 space-y-3" clearOnSave>
        <Fields id="new" />
      </OrgForm>
    </main>
  );
}
