import { createHash, randomBytes } from "node:crypto";

/** 32 random bytes in base64url form. */
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

/** SHA-256 of the token text as a Postgres bytea literal, matching migrations 0007 and 0008. */
export function hashToken(token: string): string {
  return `\\x${createHash("sha256").update(token, "utf8").digest("hex")}`;
}
