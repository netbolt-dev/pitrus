import { generateKeyPairSync, randomBytes } from "node:crypto";

import type { Page } from "@playwright/test";

/**
 * A virtual authenticator in Chromium (WebAuthn domain of the DevTools protocol): a platform authenticator with
 * discoverable credentials and user verification, which answers at once. It lives as long as the page. With `prf`,
 * it has the PRF extension (hmac-secret), which unlocks the sealed keys; without, the interface falls back on a
 * passphrase, as on a device whose passkeys have none.
 */
export async function addAuthenticator(
  page: Page,
  { prf = false }: { readonly prf?: boolean } = {},
): Promise<{ forgetPasskeys: () => Promise<void> }> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf: prf,
    },
  });
  return {
    /** Loses the passkeys of the device, as when it is lost or reset. */
    forgetPasskeys: async () => {
      await cdp.send("WebAuthn.clearCredentials", { authenticatorId });
    },
  };
}

/**
 * Has the passkeys of a page give no PRF output until it is loaded again, as one kept in a password manager without
 * the extension: an unlock then asks for the passphrase.
 */
export async function withholdPrf(page: Page): Promise<void> {
  // Written as a string: the tests are type-checked without the types of the DOM.
  await page.evaluate(`{
    const get = navigator.credentials.get.bind(navigator.credentials);
    navigator.credentials.get = ({ publicKey, ...options }) => {
      const { prf, ...extensions } = publicKey.extensions ?? {};
      return get({ ...options, publicKey: { ...publicKey, extensions } });
    };
  }`);
}

/** An authenticator that holds a passkey for this site that Pitrus never registered. */
export async function addAuthenticatorWithUnknownPasskey(page: Page, rpId: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  await cdp.send("WebAuthn.addCredential", {
    authenticatorId,
    credential: {
      credentialId: randomBytes(16).toString("base64"),
      isResidentCredential: true,
      rpId,
      privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
      userHandle: randomBytes(32).toString("base64"),
      signCount: 0,
    },
  });
}
