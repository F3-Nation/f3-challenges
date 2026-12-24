"use client";

import type { ComponentProps } from "react";
import { CaretDown } from "@phosphor-icons/react";
import { labelClass } from "./styles";

/** WebKit ignores min-height on a native select, so it is drawn by hand, as on the log page. */
export function Select({ label, id, ...rest }: { label: string; id: string } & Omit<ComponentProps<"select">, "id" | "className">) {
  return (
    <>
      <label htmlFor={id} className={`${labelClass} wrap-anywhere`}>
        {label}
      </label>
      <div className="relative mt-1">
        <select
          id={id}
          {...rest}
          className="h-11 w-full appearance-none rounded-xl border-2 border-line-strong bg-raised pl-3 pr-9 text-base"
        />
        <CaretDown
          size={18}
          weight="bold"
          aria-hidden
          className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-muted"
        />
      </div>
    </>
  );
}
