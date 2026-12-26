// How the person of a trial signs in (docs/adr/0057): with the passkey of the virtual authenticator, which answers by
// itself, or with a password and its TOTP, typed in the window that asks for them. The window opens at any moment of a
// gesture, so it is answered beside the trial, as a person does, each code of the TOTP given once.
import { createHmac, randomBytes } from "node:crypto";

import { Secret } from "@pitrus/core";
import type { Page } from "@playwright/test";

import { sleep } from "./dokploy.js";

export type SignIn = "passkey" | "totp";

const SIGN_INS: readonly SignIn[] = ["passkey", "totp"];

/** The way in the first visit of a run chooses: PITRUS_LIVE_SIGN_IN, or a passkey, the one Pitrus advises. */
export function chosenSignIn(environment: Readonly<Record<string, string | undefined>> = process.env): SignIn {
  const asked = environment.PITRUS_LIVE_SIGN_IN?.trim() ?? "";
  if (asked === "") return "passkey";
  const found = SIGN_INS.find((way) => way === asked);
  if (found === undefined) {
    throw new Error(`PITRUS_LIVE_SIGN_IN is ${SIGN_INS.join(" or ")}, not ${asked}.`);
  }
  return found;
}

/**
 * How long a trial waits after a gesture that may ask for the sign-in: a code of a TOTP serves once, and the next one
 * may be half a minute away, at each of the confirmations that follow one another.
 */
export const ONCE_CONFIRMED = { timeout: 90_000 };

/** How long a code of a TOTP is shown (RFC 6238). */
const STEP_MS = 30_000;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** The six digits of a TOTP at one of its steps (RFC 6238: SHA-1, the key in base 32). */
export function totpAt(key: string, step: number): string {
  const bits = Array.from(key.replace(/[\s=]/gu, ""))
    .map((letter) => BASE32.indexOf(letter).toString(2).padStart(5, "0"))
    .join("");
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", Buffer.from((bits.match(/.{8}/gu) ?? []).map((byte) => Number.parseInt(byte, 2))))
    .update(counter)
    .digest();
  const offset = (digest.at(-1) ?? 0) & 0xf;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/**
 * The step of the next code to give: the current one, or a later one if it served already, since none serves twice.
 * Undefined while that one comes too early for the server, which takes the next step ahead of time, and no other.
 */
export function nextStep(last: number, now: number): number | undefined {
  const current = Math.floor(now / STEP_MS);
  const next = Math.max(current, last + 1);
  return next <= current + 1 ? next : undefined;
}

/** What a person who signs in with a password knows, and the codes their phone shows. */
export class PasswordHolder {
  readonly password = Secret.of(`trial ${randomBytes(12).toString("hex")}`);
  #key: Secret | undefined;
  #last = 0;
  #answering = true;

  /** The key the phone was given. */
  takeKey(key: string): void {
    this.#key = Secret.of(key.trim());
  }

  /** What no log of Pitrus may show. */
  secrets(): string[] {
    return [this.password.reveal(), ...(this.#key === undefined ? [] : [this.#key.reveal()])];
  }

  /** The next code, waited for when the ones the server takes now have all served. */
  async code(): Promise<string> {
    if (this.#key === undefined) throw new Error("The phone was given no key.");
    for (;;) {
      const step = nextStep(this.#last, Date.now());
      if (step !== undefined) {
        this.#last = step;
        return totpAt(this.#key.reveal(), step);
      }
      await sleep(1000);
    }
  }

  /** Answers the window that asks for the sign-in each time it opens on a page, until the page closes or `lose`. */
  answerOn(page: Page, texts: { readonly password: string; readonly code: string; readonly submit: string }): void {
    const window = page.getByTestId("confirm-window");
    const answer = async (): Promise<void> => {
      while (this.#answering && !page.isClosed()) {
        try {
          await window.waitFor({ state: "visible", timeout: 5000 });
        } catch {
          continue;
        }
        // The window may close, or the page change, while it is being filled: whatever fails here is asked again.
        try {
          const code = await this.code();
          await window.getByLabel(texts.password, { exact: true }).fill(this.password.reveal(), { timeout: 5000 });
          await window.getByLabel(texts.code, { exact: true }).fill(code, { timeout: 5000 });
          await window.getByRole("button", { name: texts.submit, exact: true }).click({ timeout: 5000 });
          await window.waitFor({ state: "hidden", timeout: 15_000 });
        } catch {
          await sleep(500);
        }
      }
    };
    void answer();
  }

  /** The password is forgotten and the phone lost: nothing is answered any more. */
  lose(): void {
    this.#answering = false;
  }
}
