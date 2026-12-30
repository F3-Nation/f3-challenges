import { createHash } from "node:crypto";

/**
 * A tab's id, worked out from what the tab is for. A PAX keeps the same tab, with
 * its comments, when their name changes, and nothing has to be stored.
 */
export const tabId = (key: string) => createHash("sha256").update(`tab:${key}`).digest().readUInt32BE(0) & 0x7fffffff;

/** Opens the Sheet at one PAX's tab. */
export const sheetUrl = (sheetId: string, paxId: string) => `https://docs.google.com/spreadsheets/d/${sheetId}/edit#gid=${tabId(paxId)}`;
