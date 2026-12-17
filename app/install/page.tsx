import type { Metadata } from "next";
import { currentPax } from "@/app/lib/pax-session";
import { Nav } from "@/app/nav";
import { InstallGuide } from "./install-guide";

export const metadata: Metadata = {
  title: "Install | Iron Clad 2027",
  robots: { index: false, follow: false },
};

export default async function Install() {
  const who = await currentPax();
  return (
    <main className="mx-auto max-w-md p-4 pb-12">
      <Nav current="/install" />
      <h1 className="text-2xl font-black">Add Iron Clad to your home screen</h1>
      <InstallGuide signedIn={!!who} />
    </main>
  );
}
