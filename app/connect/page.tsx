import type { Metadata } from "next";
import { ConnectForm } from "./connect-form";

export const metadata: Metadata = {
  title: "Iron Clad 2027",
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
        Open your personal link in your browser, press the button, and it shows an 8-character code.
        Type the code here. You can also paste your link.
      </p>
      <ConnectForm />
    </main>
  );
}
