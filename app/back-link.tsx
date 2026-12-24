import Link from "next/link";
import type { ReactNode } from "react";
import { CaretLeft } from "@phosphor-icons/react/dist/ssr";

/** The way back to the screen this one sits under. */
export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="-ml-1 mb-2 inline-flex min-h-11 items-center gap-1 rounded-lg pr-2 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
    >
      <CaretLeft size={20} weight="bold" aria-hidden />
      {children}
    </Link>
  );
}

export const BackToMe = () => <BackLink href="/me">Back to Me</BackLink>;
