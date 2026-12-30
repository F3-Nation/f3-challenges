"use client";

import { passkeyClient } from "@better-auth/passkey/client";
import { emailOTPClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

// Goes through /api/auth, so the rate limit on code requests applies.
export const authClient = createAuthClient({ plugins: [emailOTPClient(), passkeyClient()] });
