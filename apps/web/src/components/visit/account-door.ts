import type { PublicKeyCredentialCreationOptionsJSON, RegistrationResponseJSON } from "@simplewebauthn/browser";

import type { CreatedAccount, NewPasswordAccount, PasswordSetup } from "../../api.js";

/** The door an account comes in by (NewAccount.vue): the setup token or an invitation, each with its own requests. */
export interface AccountDoor {
  readonly passkeyOptions: (name: string) => Promise<PublicKeyCredentialCreationOptionsJSON>;
  readonly passkeyVerify: (
    credential: RegistrationResponseJSON,
    browserKey: string | undefined,
  ) => Promise<CreatedAccount>;
  readonly passwordOptions: (name: string, totp: boolean) => Promise<PasswordSetup>;
  readonly passwordVerify: (account: NewPasswordAccount) => Promise<CreatedAccount>;
}
