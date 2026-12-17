import { createHash, randomBytes, randomUUID } from "node:crypto";

export const newId = () => randomUUID();

// 128 bits, 22 URL-safe characters.
export const newSecret = () => randomBytes(16).toString("base64url");

// 8 characters, 40 bits, no I, O, 0 or 1. The alphabet has exactly 32
// characters, so byte % 32 has no bias.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const newCode = () =>
  Array.from(randomBytes(8), (b) => CODE_ALPHABET[b % 32]).join("");

export const hashSecret = (raw: string) =>
  createHash("sha256").update(raw).digest("hex");
