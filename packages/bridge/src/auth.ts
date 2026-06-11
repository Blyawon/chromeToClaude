import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { isValidExtensionOrigin } from "@chrome-to-claude/shared";
import { ensureConfigDir, TOKEN_PATH } from "./paths.ts";

let cachedToken: string | null = null;

export function rotateToken(): string {
  ensureConfigDir();
  const token = randomBytes(32).toString("hex");
  writeFileSync(TOKEN_PATH, token, { mode: 0o600 });
  cachedToken = token;
  return token;
}

// randomBytes(32).toString("hex") is exactly 64 hex chars; anything else in
// the token file is corruption (partial write, manual edit) and gets rotated.
const TOKEN_RE = /^[0-9a-f]{64}$/;

export function loadOrRotateToken(): string {
  if (cachedToken) return cachedToken;
  if (existsSync(TOKEN_PATH)) {
    try {
      const fromDisk = readFileSync(TOKEN_PATH, "utf8").trim();
      if (TOKEN_RE.test(fromDisk)) {
        cachedToken = fromDisk;
        return cachedToken;
      }
      console.error("[bridge] token file malformed — rotating");
    } catch (err) {
      console.error("[bridge] failed to read token file — rotating:", err);
    }
  }
  return rotateToken();
}

export function verifyToken(provided: string | null | undefined): boolean {
  if (!provided) return false;
  const expected = loadOrRotateToken();
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// Stricter than `startsWith("chrome-extension://")`: requires a well-formed
// 32-char a-p extension ID, so a random local process can't hand us a
// malformed Origin header and still pass the gate.
export function verifyOrigin(origin: string | null | undefined): boolean {
  return isValidExtensionOrigin(origin);
}
