import { authClient } from "./auth-client";

// Browsers never say whether a device holds a passkey for a site, so the app
// remembers that one worked here. Only a hint for the sign-in page: it opens
// nothing by itself. Storage can be blocked, and then the page waits for a tap.
const KEY = "organizer-passkey";

export function passkeyHere(): boolean {
  try {
    return localStorage.getItem(KEY) !== null;
  } catch {
    return false;
  }
}

function remember(here: boolean) {
  try {
    if (here) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  } catch {
    // Blocked storage: the next visit waits for a tap.
  }
}

export async function addPasskey() {
  const result = await authClient.passkey.addPasskey();
  if (!result?.error || ("code" in result.error && result.error.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED")) remember(true);
  return result;
}

export async function signInWithPasskey() {
  const result = await authClient.signIn.passkey();
  if (!result.error) remember(true);
  // The site refused it, such as one removed under More: stop opening it unasked.
  else if (result.error.status === 401) remember(false);
  return result;
}
