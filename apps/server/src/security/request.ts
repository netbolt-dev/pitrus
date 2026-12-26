import type { Request } from "express";

import type { SignedInAccount } from "./sessions.service.js";

/** What a person confirmed with: a passkey of the account, or its password, with its code when it has one. */
export type ConfirmedBy = "passkey" | "password" | "password_totp";

/** A request that went through the SignedInGuard. */
export interface SignedInRequest extends Request {
  account: SignedInAccount;
  sessionToken: string;
  /** Whether the browser bound to the session signed this very request (docs/adr/0054). */
  provenByBrowser: boolean;
  /** What confirmed this request, on a route that needs a confirmation (ConfirmationGuard). */
  confirmedBy?: ConfirmedBy | "recovery_code" | "browser";
}

/** The cookies of a request, parsed by cookie-parser. */
export function cookie(request: Request, name: string): string | undefined {
  const cookies = request.cookies as Record<string, unknown> | undefined;
  const value = cookies?.[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}
