export const field = "min-h-11 w-full rounded-xl border-2 border-line-strong bg-raised px-3 text-base";
export const labelClass = "block text-sm font-semibold text-ink";
export const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink";
/** A radio button or checkbox and its words, 44 px tall. Only as wide as they are, so a press on the space beside them changes nothing. */
export const choice = "flex min-h-11 w-fit items-center gap-2 font-semibold";
/** Two columns from 1200 px, on a page whose main has `data-wide`. */
export const twoColumns = "min-[1200px]:grid min-[1200px]:grid-cols-2 min-[1200px]:items-start min-[1200px]:gap-x-12";
/** One row of a list that is tapped as a whole: a name, a short detail and a caret. */
export const tapRow = `flex min-h-14 w-full items-center gap-3 rounded-lg py-1.5 text-left ${focusRing}`;
