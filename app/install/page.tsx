import type { Metadata } from "next";
import { currentPax } from "@/app/lib/pax-session";
import { loadWing } from "@/app/lib/log-view";
import { Frame } from "@/app/frame";
import { BackToMe } from "@/app/back-to-me";
import { getDb } from "@/db/client";
import { InstallGuide } from "./install-guide";

export const metadata: Metadata = {
  title: "Install | Iron Clad 2027",
  robots: { index: false, follow: false },
};

export default async function Install() {
  const who = await currentPax();
  return (
    <Frame tab={who ? "me" : null} here="/install" crest={who ? await loadWing(getDb(), who.id) : null}>
      {who && <BackToMe />}
      <h1 className="text-2xl font-black">Add Iron Clad to your home screen</h1>
      <InstallGuide signedIn={!!who} />
    </Frame>
  );
}
