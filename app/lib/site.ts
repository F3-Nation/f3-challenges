/**
 * The site's public address with no trailing slash. With none set it is
 * `fallback`'s, else this machine's. On Lambda a missing address stops the
 * page: links and previews must never name another site.
 */
export function siteOrigin(fallback?: string): string {
  const address = process.env.BETTER_AUTH_URL || fallback;
  if (address) return new URL(address).origin;
  if (process.env.AWS_LAMBDA_FUNCTION_NAME) throw new Error("BETTER_AUTH_URL is not set. Set it to the site's address in Terraform.");
  return "http://localhost:3000";
}
