"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { keyChecks, type Candidate } from "@/app/lib/attendance-checks";
import type { CreditPreview } from "@/app/lib/attendance-credit";
import { monthDay, shortDay } from "@/app/lib/log-lines";
import { CopyLink } from "../copy-link";
import { OrgForm } from "../org-form";
import { Select } from "../select";
import { field, labelClass } from "../styles";
import {
  acceptRemovalsAction,
  addF3PaxAction,
  creditBackAction,
  findF3NamesAction,
  keyTestAction,
  linkPaxAction,
  previewCreditsAction,
  runSyncAction,
  setModeAction,
  unlinkPaxAction,
  type PieceDone,
} from "./actions";

type RosterPax = { id: string; name: string };

const workoutsText = (n: number) => `${n} ${n === 1 ? "workout" : "workouts"}`;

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
          Done. {workoutsText(r.workouts)}, {r.added} new {r.added === 1 ? "row" : "rows"}
          {r.removed > 0 && `, ${r.removed} removed`}.{r.credits && ` ${r.credits}`}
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

type Mode = "off" | "shadow" | "on";

/** `notYet` says why On cannot be picked. The server checks again. A closed select cannot wrap, so each choice fits a phone. */
export function ModeForm({ seasonId, mode, notYet }: { seasonId: string; mode: Mode; notYet: string | null }) {
  const [picked, setPicked] = useState<Mode>(mode);
  const question =
    picked === mode
      ? undefined
      : picked === "on"
        ? "Turn On? From the next run, posts and Qs are credited from the last 14 days of backblasts. PAX should know first."
        : mode === "on"
          ? "Stop crediting? Credits already given stay. To start again, pick Shadow, then On."
          : undefined;
  return (
    <OrgForm action={setModeAction} label="Save mode" outline confirm={question}>
      <input type="hidden" name="seasonId" value={seasonId} />
      <Select
        id="autopilot-mode"
        name="mode"
        label="Mode"
        defaultValue={mode}
        onChange={(e) => setPicked(e.target.value as Mode)}
        aria-describedby={notYet ? "on-not-yet" : undefined}
      >
        <option value="off">Off: the sync does nothing</option>
        <option value="shadow">Shadow: record only, no points</option>
        <option value="on" disabled={notYet !== null}>
          On: credit posts and Qs
        </option>
      </Select>
      {notYet && (
        <p id="on-not-yet" className="text-sm text-ink-muted">
          {notYet}
        </p>
      )}
    </OrgForm>
  );
}

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/**
 * Credits the season so far from its backblasts. The preview comes first and
 * changes no points; only then does the button that credits show. Each press asks
 * the server for one piece of the season at a time, so no request runs long.
 */
export function CreditBack({ seasonId, startsOn, on }: { seasonId: string; startsOn: string; on: boolean }) {
  const [pending, start] = useTransition();
  const [at, setAt] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ text: string; credits: number } | null>(null);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const message = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!pending && (preview || said)) message.current?.focus();
  }, [pending, preview, said]);

  /** Every piece in order, or null once one of them has failed and said why. */
  async function each<T extends { ok: true }>(action: (_: unknown, form: FormData) => Promise<PieceDone<T>>): Promise<T[] | null> {
    const done: T[] = [];
    try {
      for (let from: string | null = startsOn; from; ) {
        setAt(from);
        const form = new FormData();
        form.set("seasonId", seasonId);
        form.set("from", from);
        const r: PieceDone<T> = await action(null, form);
        if (!r.ok) {
          setSaid({ ok: false, text: `From ${shortDay(from)}: ${r.reason}` });
          return null;
        }
        done.push(r);
        from = r.next;
      }
      return done;
    } catch {
      setSaid({ ok: false, text: "That did not finish. Check your signal and press the button again. Nothing counts twice." });
      return null;
    }
  }

  const look = () =>
    start(async () => {
      setPreview(null);
      setSaid(null);
      const pieces = await each(previewCreditsAction);
      if (!pieces) return;
      const sum = (of: (p: CreditPreview) => number) => pieces.reduce((n, p) => n + of(p), 0);
      const [posts, qs] = [sum((p) => p.posts), sum((p) => p.qs)];
      const takenBack = new Set(pieces.flatMap((p) => p.takenBack)).size;
      const pax = new Set(pieces.flatMap((p) => p.pax)).size;
      const text = posts + qs
        ? `It would add ${count(posts + qs, "credit")} for ${pax} PAX: ${count(posts, "post")} and ${count(qs, "Q")}, ${count(sum((p) => p.points), "point")}.`
        : "It would add nothing.";
      setPreview({ credits: posts + qs, text: takenBack ? `${text} It would take back ${takenBack}.` : text });
    });

  const run = () =>
    start(async () => {
      setSaid(null);
      const pieces = await each(creditBackAction);
      if (!pieces) return;
      const pax = new Set(pieces.flatMap((p) => p.pax)).size;
      const failed = pieces.reduce((n, p) => n + p.failed, 0);
      setPreview(null);
      setSaid({
        ok: failed === 0,
        text: `Added ${count(pieces.reduce((n, p) => n + p.credited, 0), "credit")} for ${pax} PAX.${failed ? " Some PAX could not be credited. Run it again: nothing counts twice." : ""}`,
      });
    });

  const button = "min-h-11 max-w-full rounded-xl border-2 border-line-strong px-5 font-semibold wrap-anywhere disabled:opacity-60";
  return (
    <div className="space-y-3" aria-busy={pending}>
      <button type="button" disabled={pending} onClick={look} className={button}>
        Preview credits
      </button>
      <div ref={message} tabIndex={-1} className="space-y-1">
        <p role="status" className={said?.ok ? "font-semibold text-ok-ink" : "font-semibold"}>
          {pending ? `Reading backblasts from ${at ? shortDay(at) : "the start"}` : said?.ok ? said.text : (preview?.text ?? "")}
        </p>
        {!pending && said && !said.ok && (
          <p role="alert" className="font-semibold text-danger-ink">
            {said.text}
          </p>
        )}
        {!pending && preview && !on && <p className="text-sm text-ink-muted">Nothing was changed. Set the mode to On to credit these.</p>}
      </div>
      {preview && on && (
        <button type="button" disabled={pending} onClick={run} className={button}>
          Credit back to {monthDay(startsOn)}
        </button>
      )}
    </div>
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
 * Lists F3 names from recent workouts that no PAX is linked to. An organizer
 * picks the roster name for each and presses Link, or adds them as a new PAX.
 * The nightly run links the names that can only be one PAX, so these are the rest.
 * Each Link form sits beside the Find form, never inside it: a form inside a
 * form is dropped by the browser, and Link would reload the page instead.
 */
export function LinkFinder({ roster }: { roster: RosterPax[] }) {
  // The roster as it was when the names were found, so a card's choice stays
  // in its list after the page refreshes without the PAX just linked.
  const [found, setFound] = useState<{ candidates: Candidate[]; roster: RosterPax[] } | null>(null);
  // Kept here, not in a card: finding names again must not take away a link that has not been copied.
  const [links, setLinks] = useState<{ name: string; token: string }[]>([]);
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
              Every F3 name at recent workouts is linked.
            </p>
          ) : (
            <p role="status" className="font-semibold">
              {r.candidates.length} F3 {r.candidates.length === 1 ? "name is" : "names are"} not linked.
            </p>
          )
        }
      />
      {links.length > 0 && (
        <section className="mt-4">
          <h3 className="font-bold">
            {links.length} {links.length === 1 ? "link" : "links"} to send
          </h3>
          <p className="mt-1 text-sm text-ink-muted">
            Each link shows once. Copy it now and send it to that PAX. If you lose one, press New link on that PAX.
          </p>
          <ul className="mt-2 space-y-2">
            {links.map((l) => (
              <CopyLink key={l.token} name={l.name} token={l.token} />
            ))}
          </ul>
        </section>
      )}
      {found && found.candidates.length > 0 && (
        <ul aria-label="F3 names not linked" className="mt-2 space-y-3">
          {found.candidates.map((c) => {
            const same = found.roster.find((p) => p.name.toLowerCase() === c.f3Name.toLowerCase());
            const likely = found.roster.find((p) => p.id === c.likely?.paxId);
            return (
              <li key={c.userId} className="min-w-0 rounded-xl border border-line bg-raised p-3 wrap-anywhere">
                <p className="font-semibold">
                  {c.f3Name}{" "}
                  <span className="font-normal text-ink-muted">
                    (F3 user {c.userId}, {workoutsText(c.workouts)})
                  </span>
                </p>
                {likely && (
                  <p className="mt-1 text-sm">
                    Probably {likely.name}, whose name is typed on the backblasts of {c.likely!.shared} of the same workouts.
                  </p>
                )}
                <OrgForm action={linkPaxAction} label={`Link ${c.f3Name}`} outline className="mt-2 space-y-3">
                  <input type="hidden" name="f3UserId" value={c.userId} />
                  <Select id={`link-${c.userId}`} name="paxId" label={`Roster name for ${c.f3Name}`} defaultValue={(same ?? likely)?.id ?? ""}>
                    <option value="">Pick a PAX</option>
                    {found.roster.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                </OrgForm>
                {!same && !likely && (
                  <OrgForm
                    action={addF3PaxAction}
                    label={`Add ${c.f3Name} as a new PAX`}
                    outline
                    className="mt-3 space-y-2"
                    onSaved={({ name, token }) => setLinks((before) => [{ name, token }, ...before])}
                    done={() => (
                      <p role="status" className="font-semibold text-ok-ink">
                        Added. Their link is above the list.
                      </p>
                    )}
                  >
                    <input type="hidden" name="f3UserId" value={c.userId} />
                    <label htmlFor={`add-${c.userId}`} className={labelClass}>
                      New PAX name for {c.f3Name}
                    </label>
                    <input id={`add-${c.userId}`} name="name" defaultValue={c.f3Name} autoComplete="off" className={field} />
                  </OrgForm>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/** PAX with no F3 account linked. That is fine for good: a kid with no Slack has none. */
export function NotLinkedList({ roster, typed }: { roster: RosterPax[]; typed: boolean }) {
  if (!roster.length) return null;
  return (
    <>
      <h3 className="mt-6 font-bold">Not linked ({roster.length})</h3>
      <p className="mt-1 text-sm text-ink-muted">
        They log with their personal link.
        {typed && " A backblast counts for them when the Q types their name on the PAX line just as it is here."}
      </p>
      <ul className="mt-2 divide-y divide-line rounded-xl border border-line bg-raised">
        {roster.map((p) => (
          <li key={p.id} className="px-3 py-2 font-semibold wrap-anywhere">
            {p.name}
          </li>
        ))}
      </ul>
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

/** Accepts one list of held removals, once. `by` is what then removes them. Once accepted, says so and keeps the focus there. */
export function AcceptRemovals({ fingerprint, accepted, by }: { fingerprint: string; accepted: boolean; by: string }) {
  const [pressed, setPressed] = useState(false);
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (pressed && accepted) message.current?.focus();
  }, [pressed, accepted]);
  if (accepted)
    return (
      <p ref={message} tabIndex={-1} role="status" className="font-semibold text-ok-ink">
        Accepted. {by} removes exactly these rows, once.
      </p>
    );
  return (
    <OrgForm
      action={acceptRemovalsAction}
      label="Accept these removals"
      outline
      confirm={`Accept these removals? ${by} removes exactly these rows, once.`}
      onSaved={() => setPressed(true)}
    >
      <input type="hidden" name="fingerprint" value={fingerprint} />
    </OrgForm>
  );
}
