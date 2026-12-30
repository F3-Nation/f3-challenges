import { createHash } from "node:crypto";

/**
 * A tab's id, worked out from what the tab is for. A PAX keeps the same tab, with
 * its comments, when their name changes, and nothing has to be stored.
 */
export const tabId = (key: string) => createHash("sha256").update(`tab:${key}`).digest().readUInt32BE(0) & 0x7fffffff;

/**
 * The region's Google Sheet, or undefined. Server only: the id comes from the
 * Lambda's settings, so it is never in the public JavaScript. Send the browser a
 * link only on pages that need a sign-in.
 */
export const sheetId = () => process.env.SHEET_ID?.trim() || undefined;

/** Opens the Sheet at one PAX's tab. */
export const sheetUrl = (sheetId: string, paxId: string) => `https://docs.google.com/spreadsheets/d/${sheetId}/edit#gid=${tabId(paxId)}`;
