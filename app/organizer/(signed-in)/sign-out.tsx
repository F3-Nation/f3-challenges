"use client";

import { useRouter } from "next/navigation";
import { authClient } from "@/app/lib/auth-client";

export function SignOut() {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => {
        void authClient.signOut().finally(() => {
          router.push("/organizer/sign-in");
          router.refresh();
        });
      }}
      className="ml-auto min-h-11 rounded-lg px-3 font-semibold text-slate-900 underline"
    >
      Sign out
    </button>
  );
}
