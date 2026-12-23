/** "form" sends PAX to the backup form instead of /log. A person changes it, in a PR. */
export const LOGGING_MODE: "app" | "form" = "app";

/** The backup form's address when PAX should use it, else null. The parameters are for the tests. */
export function fallbackForm(
  mode: "app" | "form" = LOGGING_MODE,
  url: string | undefined = process.env.NEXT_PUBLIC_FALLBACK_FORM_URL,
): string | null {
  return mode === "form" && url ? url : null;
}
