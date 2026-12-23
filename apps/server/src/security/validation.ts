import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { z } from "zod";

import { ApiError } from "./api-error.js";

/**
 * Parses a request body, or refuses it as an invalid request, naming the first field refused so that the form can say
 * which one. Only the field's name goes back, never its value, which may be a secret.
 */
export function parse<Schema extends z.ZodType>(schema: Schema, value: unknown): z.infer<Schema> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const field = result.error.issues[0]?.path[0];
    throw new ApiError("invalid_request", typeof field === "string" ? { field } : {});
  }
  return result.data;
}

/** The name of an account, as people see it: no control characters, 64 characters at most. */
export const accountName = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);

const base64url = z
  .string()
  .regex(/^[A-Za-z0-9_-]*$/u)
  .max(4096);

/**
 * The client extension outputs of a WebAuthn answer. The output of the PRF extension opens the sealed keys, and must
 * never reach the server (docs/adr/0007): an answer that carries one is refused, so that a mistake of the interface
 * shows at once. `prf.enabled`, which says only whether the passkey has a PRF, is allowed.
 */
const clientExtensionResults = z.looseObject({}).refine(
  (outputs) => {
    const prf = (outputs as { prf?: unknown }).prf;
    return prf === undefined || (typeof prf === "object" && prf !== null && !("results" in prf));
  },
  { error: "a PRF output must not reach the server" },
);

/** The answer of the browser to a registration: SimpleWebAuthn checks its content. */
export const registrationResponse: z.ZodType<RegistrationResponseJSON> = z.object({
  id: base64url,
  rawId: base64url,
  type: z.literal("public-key"),
  response: z.looseObject({
    clientDataJSON: base64url,
    attestationObject: base64url.max(65536),
    transports: z.array(z.enum(["ble", "cable", "hybrid", "internal", "nfc", "smart-card", "usb"])).optional(),
  }),
  clientExtensionResults,
  authenticatorAttachment: z.enum(["cross-platform", "platform"]).optional(),
}) as z.ZodType<RegistrationResponseJSON>;

/** The answer of the browser to a sign-in: SimpleWebAuthn checks its content. */
export const authenticationResponse: z.ZodType<AuthenticationResponseJSON> = z.object({
  id: base64url,
  rawId: base64url,
  type: z.literal("public-key"),
  response: z.looseObject({
    clientDataJSON: base64url,
    authenticatorData: base64url,
    signature: base64url,
    userHandle: base64url.optional(),
  }),
  clientExtensionResults,
  authenticatorAttachment: z.enum(["cross-platform", "platform"]).optional(),
}) as z.ZodType<AuthenticationResponseJSON>;

export const secret = z.string().min(1).max(512);
