import type { Metadata } from "next";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = {
  title: "Organizer sign-in | Iron Clad 2027",
  robots: { index: false, follow: false },
};

export default function SignIn() {
  return (
    <main className="mx-auto max-w-md p-6">
      <h1 className="text-2xl font-bold">Organizer sign-in</h1>
      <SignInForm />
    </main>
  );
}
