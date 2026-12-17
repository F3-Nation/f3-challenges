import { redirect } from "next/navigation";
import { currentPax } from "@/app/lib/pax-session";

// Placeholder. Phase 3 replaces it with the one-tap log screen.
export default async function Log() {
  const who = await currentPax();
  if (!who) redirect("/connect");
  return (
    <main className="mx-auto max-w-md p-6">
      <h1 className="text-2xl font-bold">Signed in as {who.name}</h1>
      <p className="mt-2">Logging opens soon.</p>
    </main>
  );
}
