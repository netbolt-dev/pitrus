import type { ErrorCode } from "../api.js";

/** Whether an error speaks of the TOTP code typed, and shows under its field. */
export function isCodeError(error: ErrorCode | undefined): error is "totp_refused" | "totp_used" {
  return error === "totp_refused" || error === "totp_used";
}
