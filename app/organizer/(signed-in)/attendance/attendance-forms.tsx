"use client";

import { CaretDown } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { keyChecks, type Candidate } from "@/app/lib/attendance-checks";
import { shortDay } from "@/app/lib/log-lines";
import { OrgForm } from "../org-form";
import { labelClass } from "../styles";
import {
  acceptRemovalsAction,
  findF3NamesAction,
  keyTestAction,
  linkPaxAction,
  runSyncAction,
  setModeAction,
  unlinkPaxAction,
} from "./actions";

type RosterPax = { id: string; name: string };

const workoutsText = (n: number) => `${n} ${n === 1 ? "workout" : "workouts"}`;

/** WebKit ignores min-height on a native select, so it is drawn by hand, as on the log page. */
function Select({ id, name, label, defaultValue, children }: { id: string; name: string; label: string; defaultValue: string; children: ReactNode }) {
  return (
    <>
      <label htmlFor={id} className={`${labelClass} wrap-anywhere`}>
        {label}
      </label>
      <div className="relative">
        <select
          id={id}
          name={name}
          defaultValue={defaultValue}
          className="h-11 w-full appearance-none rounded-xl border-2 border-line-strong bg-raised pl-3 pr-9 text-base"
        >
          {children}
        </select>
        <CaretDown
          size={18}
          weight="bold"
          aria-hidden
          className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-muted"
        />
      </div>
    </>
  );
}

/** The nightly sync, run now. `off` says why it cannot run, and the button waits. */
export function RunNow({ off }: { off: string | null }) {
  return (
    <OrgForm
      action={runSyncAction}
      label="Run it now"
      disabled={off !== null}
      describedBy={off ? "run-off" : undefined}
      done={(r) => (
        <p role="status" className="font-semibold text-ok-ink">
          Done. {workoutsText(r.workouts)}, {r.added} new {r.added === 1 ? "row" : "rows"}.
        </p>
      )}
    >
      {off && (
        <p id="run-off" className="text-sm font-semibold">
          {off}
        </p>
      )}
    </OrgForm>
  );
}

/** Off or shadow. Phase 11 adds on. A closed select cannot wrap, so each choice fits a phone. */
export function ModeForm({ seasonId, mode }: { seasonId: string; mode: "off" | "shadow" }) {
  return (
    <OrgForm action={setModeAction} label="Save mode" outline>
      <input type="hidden" name="seasonId" value={seasonId} />
      <Select id="autopilot-mode" name="mode" label="Mode" defaultValue={mode}>
        <option value="off">Off: the sync does nothing</option>
        <option value="shadow">Shadow: record only, no points</option>
      </Select>
    </OrgForm>
  );
}

export function KeyTestForm() {
  return (
    <OrgForm
      action={keyTestAction}
      label="Run key test"
      outline
      done={(r) => {
        const checks = keyChecks(r);
        const go = checks.every((c) => c.go);
        return (
          <div role="status" className="space-y-2">
            <p className="text-sm text-ink-muted">
              {shortDay(r.from)} to {shortDay(r.to)}, {workoutsText(r.counted)} with a PAX count.
            </p>
            <ul className="divide-y divide-line rounded-xl border border-line bg-raised">
              {checks.map((c) => (
                <li key={c.label} className="flex items-start gap-3 px-3 py-2">
                  <span className="min-w-0 flex-1 text-sm">
                    <span className="block">{c.label}</span>
                    <span className="block font-semibold">{c.value}</span>
                  </span>
                  <span className={`font-bold ${c.go ? "text-ok-ink" : "text-danger-ink"}`}>{c.go ? "Go" : "No-go"}</span>
                </li>
              ))}
            </ul>
            <p className={`font-bold ${go ? "text-ok-ink" : "text-danger-ink"}`}>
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
 * Each Link form sits beside the Find form, never inside it: a form inside a
 * form is dropped by the browser, and Link would reload the page instead.
 */
export function LinkFinder({ roster }: { roster: RosterPax[] }) {
  // The roster as it was when the names were found, so a card's choice stays
  // in its list after the page refreshes without the PAX just linked.
  const [found, setFound] = useState<{ candidates: Candidate[]; roster: RosterPax[] } | null>(null);
  return (
    <>
      <OrgForm
        action={findF3NamesAction}
        label="Find F3 names"
        outline
        onSaved={(r) => setFound({ candidates: r.candidates, roster })}
        done={(r) =>
          r.candidates.length === 0 ? (
            <p role="status" className="font-semibold text-ok-ink">
              Every F3 name at the last 14 days of workouts is linked.
            </p>
          ) : (
            <p role="status" className="font-semibold">
              {r.candidates.length} F3 {r.candidates.length === 1 ? "name is" : "names are"} not linked.
            </p>
          )
        }
      />
      {found && found.candidates.length > 0 && (
        <ul aria-label="F3 names not linked" className="mt-2 space-y-3">
          {found.candidates.map((c) => {
            const same = found.roster.find((p) => p.name.toLowerCase() === c.f3Name.toLowerCase());
            return (
              <li key={c.userId} className="min-w-0 rounded-xl border border-line bg-raised p-3 wrap-anywhere">
                <p className="font-semibold">
                  {c.f3Name}{" "}
                  <span className="font-normal text-ink-muted">
                    (F3 user {c.userId}, {workoutsText(c.workouts)})
                  </span>
                </p>
                <OrgForm action={linkPaxAction} label={`Link ${c.f3Name}`} outline className="mt-2 space-y-3">
                  <input type="hidden" name="f3UserId" value={c.userId} />
                  <Select id={`link-${c.userId}`} name="paxId" label={`Roster name for ${c.f3Name}`} defaultValue={same?.id ?? ""}>
                    <option value="">Pick a PAX</option>
                    {found.roster.map((p) => (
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
      )}
    </>
  );
}

/**
 * The linked PAX, each with Unlink. An unlinked row leaves the list with its
 * form, so the confirmation lives here, above the list, and takes the focus.
 */
export function LinkedList({ linked }: { linked: { id: string; name: string; f3UserId: number }[] }) {
  const [unlinked, setUnlinked] = useState<{ name: string; n: number } | null>(null);
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (unlinked) message.current?.focus();
  }, [unlinked]);
  return (
    <>
      <h3 className="mt-6 font-bold">Linked ({linked.length})</h3>
      <p ref={message} tabIndex={-1} role="status" className="font-semibold text-ok-ink wrap-anywhere">
        {unlinked ? `Unlinked ${unlinked.name}.` : ""}
      </p>
      <ul className="mt-2 divide-y divide-line rounded-xl border border-line bg-raised">
        {linked.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
            <span className="min-w-0 flex-1 wrap-anywhere">
              <span className="block font-semibold">{p.name}</span>
              <span className="block text-sm text-ink-muted">F3 user {p.f3UserId}</span>
            </span>
            <OrgForm
              action={unlinkPaxAction}
              label={`Unlink ${p.name}`}
              outline
              className="flex max-w-full flex-wrap items-center gap-3"
              confirm={`Unlink ${p.name}? Their attendance rows are marked removed.`}
              onSaved={() => setUnlinked((u) => ({ name: p.name, n: (u?.n ?? 0) + 1 }))}
            >
              <input type="hidden" name="paxId" value={p.id} />
            </OrgForm>
          </li>
        ))}
        {linked.length === 0 && <li className="p-3">No PAX is linked yet.</li>}
      </ul>
    </>
  );
}

/** Accepts the held removals the page shows, once. Once accepted, says so and keeps the focus there. */
export function AcceptRemovals({ fingerprint, accepted }: { fingerprint: string; accepted: boolean }) {
  const [pressed, setPressed] = useState(false);
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (pressed && accepted) message.current?.focus();
  }, [pressed, accepted]);
  if (accepted)
    return (
      <p ref={message} tabIndex={-1} role="status" className="font-semibold text-ok-ink">
        Accepted. The next daily run removes exactly these rows, once.
      </p>
    );
  return (
    <OrgForm
      action={acceptRemovalsAction}
      label="Accept these removals"
      outline
      confirm="Accept these removals? The next daily run removes exactly these rows, once."
      onSaved={() => setPressed(true)}
    >
      <input type="hidden" name="fingerprint" value={fingerprint} />
    </OrgForm>
  );
}
