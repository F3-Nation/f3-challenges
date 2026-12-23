import Link from "next/link";
import { CaretLeft } from "@phosphor-icons/react/dist/ssr";

/** The way back from the screens that sit under Me. */
export function BackToMe() {
  return (
    <Link
      href="/me"
      className="-ml-1 mb-2 inline-flex min-h-11 items-center gap-1 rounded-lg pr-2 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
    >
      <CaretLeft size={20} weight="bold" aria-hidden />
      Back to Me
    </Link>
  );
}
