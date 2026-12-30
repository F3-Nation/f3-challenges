import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { myPasskeys, requireOrganizer } from "@/app/lib/auth";
import { PasskeySetup } from "./passkey-setup";

export const metadata: Metadata = {
  title: "Set up a passkey",
  robots: { index: false, follow: false },
};

/** A failed read counts as set up: this page must never stand between an organizer and the app. */
async function hasPasskey() {
  try {
    return (await myPasskeys()).length > 0;
  } catch (e) {
    console.error(`Passkeys: ${e instanceof Error ? e.name : "failed"}`);
    return true;
  }
}

/** Where an emailed code leads. An organizer with a passkey goes straight on. */
export default async function SetUpPasskey() {
  await requireOrganizer();
  if (await hasPasskey()) redirect("/organizer");
  return (
    <main className="mx-auto max-w-md p-6">
      <h1 className="text-2xl font-bold">Set up a passkey</h1>
      <p className="mt-2">Next time, sign in with your face, finger or device PIN. No email, no code.</p>
      <PasskeySetup />
    </main>
  );
}
