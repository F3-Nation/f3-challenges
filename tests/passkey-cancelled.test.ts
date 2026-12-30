import { describe, expect, it } from "vitest";
import { passkeyCancelled } from "@/app/lib/passkey-cancelled";

describe("passkeyCancelled", () => {
  it("is quiet for a closed box, and not for a browser without passkeys or a refusal", () => {
    expect(passkeyCancelled({ code: "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY" })).toBe(true);
    expect(passkeyCancelled({ code: "ERROR_CEREMONY_ABORTED" })).toBe(true);
    expect(passkeyCancelled({ code: "AUTH_CANCELLED" })).toBe(false);
    expect(passkeyCancelled({ status: 401 })).toBe(false);
  });
});
