import { region } from "./region";

/**
 * The backup form's address when PAX should use it, else null. The region file's
 * logging.mode decides: "form" sends PAX there instead of to /log. The parameters
 * are for the tests.
 */
export function fallbackForm(
  mode: "app" | "form" = region.logging.mode,
  url: string | null | undefined = region.logging.formUrl,
): string | null {
  return mode === "form" && url ? url : null;
}
