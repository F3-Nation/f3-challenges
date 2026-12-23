/** The way to the backup form, on the front page and the opening page. Draws nothing without an address. */
export function FormLink({ url }: { url?: string | null }) {
  if (!url) return null;
  return (
    <a
      href={url}
      className="mt-6 flex min-h-11 items-center justify-center rounded-xl bg-accent px-4 font-bold text-on-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
    >
      Log here for now
    </a>
  );
}
