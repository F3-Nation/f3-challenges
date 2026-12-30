import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { findPax, signInPhone } from "@/app/lib/pax-session";
import { seenText } from "@/app/lib/privacy";
import { region } from "@/app/lib/region";
import { sheetId } from "@/app/lib/sheet-url";
import { getDb } from "@/db/client";

// Slack and iMessage fetch this page to build a preview. Nothing here may
// write, and the title must not name the PAX.
export const metadata: Metadata = {
  title: { absolute: region.challenge },
  robots: { index: false, follow: false },
};

export default async function PersonalLink({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const found = await findPax(getDb(), token, "link");

  async function signIn() {
    "use server";
    const again = await findPax(getDb(), token, "link");
    if (!again) redirect("/connect?expired=1");
    await signInPhone(getDb(), again.id);
    redirect("/log");
  }

  if (!found) {
    return (
      <main className="mx-auto max-w-md px-4.5 pt-6 pb-[max(2rem,env(safe-area-inset-bottom))] max-[359px]:px-3.5">
        <h1 className="text-2xl font-bold">This link no longer works</h1>
        <p className="mt-2">Ask an organizer in Slack for a new one.</p>
      </main>
    );
  }
  return (
    <main className="mx-auto max-w-md px-4.5 pt-6 pb-[max(2rem,env(safe-area-inset-bottom))] max-[359px]:px-3.5">
      <h1 className="text-2xl font-bold">{region.challenge}</h1>
      <form action={signIn} className="mt-6">
        <button className="w-full rounded-xl bg-accent py-4 text-lg font-semibold text-on-accent">
          Continue as {found.name}
        </button>
      </form>
      {/* A sign-in made in Slack's own browser stays there. */}
      <p className="mt-4 text-sm font-semibold">Opened this inside Slack? Open it in Safari or Chrome first.</p>
      <p className="mt-2 text-sm text-ink-muted">
        This link is yours alone. Anyone who has it can log as you.
      </p>
      <p className="mt-2 text-sm text-ink-muted">{seenText(Boolean(sheetId()))}</p>
    </main>
  );
}
