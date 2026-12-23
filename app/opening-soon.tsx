import { FormLink } from "./form-link";
import type { SiteCopy } from "./lib/site-copy";

export function OpeningSoon({ copy, formUrl }: { copy: SiteCopy["home"]; formUrl?: string | null }) {
  return (
    <main className="theme-dark min-h-dvh bg-page text-ink flex items-center justify-center px-6 py-16">
      <div className="w-full max-w-md text-center">
        <p className="text-sm font-semibold text-ink-muted">{copy.group}</p>
        <h1 className="mt-3">
          {/* The art carries the name and year; alt text keeps the heading for screen readers. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/iron-clad-2027.jpg"
            alt="Iron Clad 2027"
            width={1024}
            height={1536}
            className="mx-auto w-full max-w-xs"
          />
        </h1>
        <p className="mt-8 text-2xl font-bold">{copy.headline}</p>
        <p className="mt-2 text-ink-muted">{copy.details}</p>
        <FormLink url={formUrl} />
        <p className="mt-8 border-t border-line pt-6 text-sm text-ink-muted">{copy.footnote}</p>
      </div>
    </main>
  );
}
