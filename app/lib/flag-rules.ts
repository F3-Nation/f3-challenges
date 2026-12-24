// The feature flags, and who each one is on for. Pure: app/lib/flags.ts reads
// the request. How to use them: docs/runbook.md, Feature flags.

/**
 * Every flag. Delete a flag, and the code it hides, once it is on for everyone.
 * `link: false` refuses `?flag=`, for anything that writes points or shows data
 * a stranger should not see: this repo is public, so anyone can read the names.
 */
export const FLAGS = {
  /** Hides nothing. Turn it on to see that flags work. */
  "flag-check": { link: true },
} as const satisfies Record<string, { link: boolean }>;

export type Flag = keyof typeof FLAGS;
export const FLAG_COOKIE = "ic_flags";

const isFlag = (name: string): name is Flag => Object.hasOwn(FLAGS, name);
const words = (text: string | undefined) => (text ?? "").split(/\s+/).filter(Boolean);

/** A flag's audience: everyone, or organizers and PAX ids. */
export type Audience = "everyone" | string[];

/**
 * The FLAGS setting: `new-board` is on for everyone, `new-board:organizers` for
 * signed-in organizers, `new-board:<PAX id>,<PAX id>` for those PAX. Spaces
 * between flags. A flag it does not name is off. An unknown name is ignored.
 */
export function audienceOf(flag: Flag, setting: string | undefined): Audience | null {
  for (const word of words(setting)) {
    const [name, who] = word.split(":", 2);
    if (name === flag) return who === undefined ? "everyone" : who.split(",").filter(Boolean);
  }
  return null;
}

/** This device's own choices, from its cookie: `a` turns a on, `-a` turns it off. */
export function choices(cookie: string | undefined): Map<Flag, boolean> {
  const found = new Map<Flag, boolean>();
  for (const word of (cookie ?? "").split(".")) {
    const on = !word.startsWith("-");
    const name = on ? word : word.slice(1);
    if (isFlag(name) && FLAGS[name].link) found.set(name, on);
  }
  return found;
}

/** The cookie after `?flag=<asked>`: `a`, `-a`, or `none` to forget every choice. */
export function choose(cookie: string | undefined, asked: string[]): string {
  let now = choices(cookie);
  for (const word of asked) {
    if (word === "none") now = new Map();
    else for (const [name, on] of choices(word)) now.set(name, on);
  }
  return [...now].map(([name, on]) => (on ? name : `-${name}`)).join(".");
}
