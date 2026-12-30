/**
 * Whether a passkey attempt ended because the person closed the device's own
 * box, which needs no message. The browser gives a closed box and a timeout the
 * same error, passed through under the first code. AUTH_CANCELLED is not here:
 * the client also uses it for a browser with no passkeys at all.
 */
export const passkeyCancelled = (error: object) =>
  "code" in error && (error.code === "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY" || error.code === "ERROR_CEREMONY_ABORTED");
