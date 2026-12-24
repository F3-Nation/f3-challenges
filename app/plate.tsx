import type { ReactNode } from "react";
import { Crest } from "./crest";

/**
 * The black header of a PAX screen: one number, one line about it and the crest.
 * It never holds a control. It runs to the edges of a phone's column; from
 * 1024 px it shows the wing alone, because the rail has the crest.
 */
export function Plate({
  label,
  title,
  value,
  line,
  fill,
}: {
  label: string; // aria-label of the section: "Your total", "Everyone together"
  title?: ReactNode; // the h1, on Me, Board and another PAX's page
  value: number;
  line: string;
  fill: [number, number, number] | null;
}) {
  return (
    <section
      aria-label={label}
      className="col-span-full -mx-4.5 -mt-4 mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-plate-edge bg-plate px-4.5 pb-5 pt-4 text-on-plate [clip-path:polygon(0_0,100%_0,100%_calc(100%_-_18px),calc(100%_-_30px)_100%,0_100%)] max-[359px]:-mx-3.5 max-[359px]:px-3.5 lg:mx-0 lg:mt-0"
    >
      {/* Never narrower than its number: with large text the crest drops to its own line. */}
      <div className="min-w-min flex-1">
        {title && <h1 className="mb-1 text-2xl wrap-anywhere">{title}</h1>}
        <p className="text-[5.5rem] font-black leading-[0.86] font-stretch-condensed">
          {value}
          <span className="sr-only"> points</span>
        </p>
        <p className="mt-2 text-xl font-semibold">{line}</p>
      </div>
      <Crest fill={fill} part="whole" className="h-[124px] w-auto shrink-0 max-[359px]:h-[96px] lg:hidden" />
      <Crest fill={fill} part="wing" className="hidden h-[92px] w-auto shrink-0 lg:block" />
    </section>
  );
}
