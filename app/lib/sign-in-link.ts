/**
 * The link in a sign-in email. The address and code sit after the #, which
 * browsers never send, so they stay out of server and CDN logs. Opening it only
 * fills in the page: a mail scanner that follows links cannot use up the code.
 */
export const signInLink = (origin: string, email: string, code: string) =>
  `${origin}/organizer/sign-in#${new URLSearchParams({ email, code })}`;

/** The address and code from the page's own hash, or null when it holds none. */
export function readSignInLink(hash: string): { email: string; code: string } | null {
  const parts = new URLSearchParams(hash.replace(/^#/, ""));
  const email = parts.get("email");
  const code = parts.get("code");
  // The page shows the address, so a made-up link must not put a sentence there.
  return email && code && /^[^\s@]+@[^\s@]+$/.test(email) && /^\d{6}$/.test(code) ? { email, code } : null;
}
