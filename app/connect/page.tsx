import type { Metadata } from "next";
import { region } from "@/app/lib/region";
import { ConnectForm } from "./connect-form";

export const metadata: Metadata = {
  title: { absolute: region.challenge },
  robots: { index: false, follow: false },
};

export default async function Connect({
  searchParams,
}: {
  searchParams: Promise<{ expired?: string }>;
}) {
  const { expired } = await searchParams;
  return (
    <main className="mx-auto max-w-md px-4.5 pt-6 pb-[max(2rem,env(safe-area-inset-bottom))] max-[359px]:px-3.5">
      <h1 className="text-2xl font-bold">Connect this app</h1>
      {expired ? (
        <p role="alert" className="mt-2 font-semibold text-danger-ink">
          That link was replaced. Ask an organizer for the new one, or use a code.
        </p>
      ) : null}
      <p className="mt-2">
        {`Paste your personal link here, or type a code. To get a code, open your personal link in Safari and tap Continue. Then tap Me, Put ${region.shortName} on your home screen, and Get my code.`}
      </p>
      <ConnectForm />
    </main>
  );
}
