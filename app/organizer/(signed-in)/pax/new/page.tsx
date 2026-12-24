import type { Metadata } from "next";
import { BackLink } from "@/app/back-link";
import { requireOrganizer } from "@/app/lib/auth";
import { RosterImport } from "./roster-import";

export const metadata: Metadata = {
  title: "Add PAX | Iron Clad 2027",
  robots: { index: false, follow: false },
};

export default async function AddPax() {
  await requireOrganizer();
  return (
    <main>
      <BackLink href="/organizer">Home</BackLink>
      <h1 className="mb-3 text-3xl">Add PAX</h1>
      <RosterImport />
    </main>
  );
}
