import type { CookieOptions } from "express";

// The cookies of the interface. The __Host- prefix makes browsers refuse them unless they are Secure, on the path /
// and without a domain, so no other host can set them. Browsers accept Secure cookies on http://localhost.

export const SESSION_COOKIE = "__Host-pitrus-session";
/** Ties the two requests of a WebAuthn ceremony (options, then verification) to the same browser. */
export const CEREMONY_COOKIE = "__Host-pitrus-ceremony";
/** The choice of a password or of a TOTP under way (docs/adr/0057), beside the ceremonies that confirm it. */
export const CHOICE_COOKIE = "__Host-pitrus-choice";

export function cookieOptions(maxAgeMilliseconds: number): CookieOptions {
  return { httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge: maxAgeMilliseconds };
}

export function clearedCookieOptions(): CookieOptions {
  return { httpOnly: true, secure: true, sameSite: "strict", path: "/" };
}
