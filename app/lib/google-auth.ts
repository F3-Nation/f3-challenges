import { createSign } from "node:crypto";

export const TOKEN_URL = "https://oauth2.googleapis.com/token";

/** The form Google trades for an access token: a claim for `scope`, signed with the service account's key. */
export function tokenRequest(account: { client_email: string; private_key: string }, scope: string, now = Date.now()): URLSearchParams {
  const at = Math.floor(now / 1000);
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const claim = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iss: account.client_email, scope, aud: TOKEN_URL, iat: at, exp: at + 600 })}`;
  const assertion = `${claim}.${createSign("RSA-SHA256").update(claim).sign(account.private_key, "base64url")}`;
  return new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion });
}
