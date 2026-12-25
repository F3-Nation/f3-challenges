import { useId } from "react";
import { region } from "./lib/region";

const { viewBox: HEAD_BOX, withWing } = region.logo;
// The logo fills its own box, whatever box it is drawn in.
const [x, y, width, height] = HEAD_BOX.split(" ").map(Number);

// The wing's three bars, bottom to top, with the tier color each fills with.
const BARS = [
  { points: "0 182 128 166 98 208 0 224", width: 128, color: "fill-tier-bronze" },
  { points: "0 122 172 92 144 148 0 162", width: 172, color: "fill-tier-silver" },
  { points: "0 48 224 0 190 68 0 102", width: 224, color: "fill-tier-gold" },
];

/** The crest, or only its right wing. The three bars fill from the bottom: Bronze, Silver, Gold. */
export function Crest({
  fill,
  part,
  className,
}: {
  fill: [number, number, number] | null; // bottom, middle, top, each 0 to 1. null draws the head with no wing.
  part: "whole" | "wing";
  className?: string;
}) {
  const id = useId();
  const wing =
    fill &&
    BARS.map((bar, i) => (
      <g key={bar.color}>
        <clipPath id={`${id}-${i}`}>
          <polygon points={bar.points} />
        </clipPath>
        <rect clipPath={`url(#${id}-${i})`} width={bar.width * fill[i]} height={230} className={bar.color} />
        <polygon points={bar.points} fill="none" strokeWidth={5} className="stroke-plate-line" />
      </g>
    ));
  // Words always sit beside the drawing, so it says nothing to a screen reader.
  if (part === "wing")
    return wing ? (
      <svg viewBox="-4 -4 234 234" aria-hidden="true" className={className}>
        {wing}
      </svg>
    ) : null;
  return (
    <svg viewBox={wing ? withWing.viewBox : HEAD_BOX} aria-hidden="true" className={className}>
      <image href="/region/logo.svg" x={x} y={y} width={width} height={height} />
      {wing && <g transform={`translate(${withWing.x} ${withWing.y}) scale(${withWing.scale})`}>{wing}</g>}
    </svg>
  );
}
