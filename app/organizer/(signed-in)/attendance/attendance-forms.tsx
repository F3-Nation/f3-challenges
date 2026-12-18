"use client";

import { CaretDown } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { keyChecks } from "@/app/lib/attendance-checks";
import { shortDay } from "@/app/lib/log-lines";
import { OrgForm, labelClass } from "../org-form";
import { findF3NamesAction, keyTestAction, linkPaxAction, setModeAction, unlinkPaxAction } from "./actions";

type RosterPax = { id: string; name: string };

/** WebKit ignores min-height on a native select, so it is drawn by hand, as on the log page. */
function Select({ id, name, label, defaultValue, children }: { id: string; name: string; label: string; defaultValue: string; children: ReactNode }) {
  return (
    <>
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      <div className="relative">
        <select
          id={id}
          name={name}
          defaultValue={defaultValue}
          className="h-11 w-full appearance-none rounded-xl border-2 border-slate-500 bg-white pl-3 pr-9 text-base"
        >
          {children}
        </select>
        <CaretDown
          size={18}
          weight="bold"
          aria-hidden
          className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-700"
        />
      </div>
    </>
  );
}

/** Off or shadow. Phase 11 adds on. */
export function ModeForm({ seasonId, mode }: { seasonId: string; mode: "off" | "shadow" }) {
  return (
    <OrgForm action={setModeAction} label="Save mode">
      <input type="hidden" name="seasonId" value={seasonId} />
      <Select id="autopilot-mode" name="mode" label="Mode" defaultValue={mode}>
        <option value="off">Off: the daily sync does nothing</option>
        <option value="shadow">Shadow: record attendance, change no points</option>
      </Select>
    </OrgForm>
  );
}

export function KeyTestForm() {
  return (
    <OrgForm
      action={keyTestAction}
      label="Run key test"
      done={(r) => {
        const checks = keyChecks(r);
        const go = checks.every((c) => c.go);
        return (
          <div role="status" className="space-y-2">
            <p className="text-sm text-slate-700">
              {shortDay(r.from)} to {shortDay(r.to)}, {r.counted} workouts with a PAX count.
            </p>
            <ul className="divide-y divide-slate-300 rounded-xl border border-slate-300 bg-white">
              {checks.map((c) => (
                <li key={c.label} className="flex items-start gap-3 px-3 py-2">
                  <span className="min-w-0 flex-1 text-sm">
                    <span className="block">{c.label}</span>
                    <span className="block font-semibold">{c.value}</span>
                  </span>
                  <span className={`font-bold ${c.go ? "text-green-900" : "text-red-800"}`}>{c.go ? "Go" : "No-go"}</span>
                </li>
              ))}
            </ul>
            <p className={`font-bold ${go ? "text-green-900" : "text-red-800"}`}>
              {go ? "Go: every line passed." : "No-go: at least one line did not pass."}
            </p>
          </div>
        );
      }}
    />
  );
}

/**
 * Lists F3 names from the last 14 days that no PAX is linked to. An organizer
 * picks the roster name for each and presses Link. Nothing links by name alone.
 */
export function LinkFinder({ roster }: { roster: RosterPax[] }) {
  return (
    <OrgForm
      action={findF3NamesAction}
      label="Find F3 names"
      done={(r) =>
        r.candidates.length === 0 ? (
          <p role="status" className="font-semibold text-green-900">
            Every F3 name at the last 14 days of workouts is linked.
          </p>
        ) : (
          <>
            <p role="status" className="font-semibold">
              {r.candidates.length} F3 {r.candidates.length === 1 ? "name is" : "names are"} not linked.
            </p>
            <ul aria-label="F3 names not linked" className="mt-2 space-y-3">
              {r.candidates.map((c) => {
                const same = roster.find((p) => p.name.toLowerCase() === c.f3Name.toLowerCase());
                return (
                  <li key={c.userId} className="rounded-xl border border-slate-300 bg-white p-3">
                    <p className="font-semibold">
                      {c.f3Name} <span className="font-normal text-slate-700">(F3 user {c.userId}, {c.workouts} workouts)</span>
                    </p>
                    <OrgForm action={linkPaxAction} label={`Link ${c.f3Name}`} className="mt-2 space-y-3">
                      <input type="hidden" name="f3UserId" value={c.userId} />
                      <Select id={`link-${c.userId}`} name="paxId" label={`Roster name for ${c.f3Name}`} defaultValue={same?.id ?? ""}>
                        <option value="">Pick a PAX</option>
                        {roster.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </Select>
                    </OrgForm>
                  </li>
                );
              })}
            </ul>
          </>
        )
      }
    />
  );
}

export function Unlink({ paxId, name }: { paxId: string; name: string }) {
  return (
    <OrgForm
      action={unlinkPaxAction}
      label={`Unlink ${name}`}
      className="flex flex-wrap items-center gap-3"
      confirm={`Unlink ${name}? Their attendance rows are marked removed.`}
    >
      <input type="hidden" name="paxId" value={paxId} />
    </OrgForm>
  );
}
