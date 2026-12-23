import type { AuthenticationResponseJSON } from "@simplewebauthn/browser";
import { describe, expect, it } from "vitest";

import { PRF_INPUT } from "./sealing.js";
import { takePrfOutput, withoutPrfOutput, withPrfInput } from "./prf.js";

function answerWith(outputs: AuthenticationExtensionsClientOutputs): AuthenticationResponseJSON {
  return {
    id: "credential",
    rawId: "credential",
    type: "public-key",
    response: { clientDataJSON: "", authenticatorData: "", signature: "" },
    clientExtensionResults: outputs,
  };
}

describe("the PRF extension", () => {
  it("asks for an output with the input of Pitrus, keeping the other options", () => {
    const challenge = new Uint8Array(32);
    const options = withPrfInput({ publicKey: { challenge, extensions: { credProps: true } } });
    expect(options.publicKey.challenge).toBe(challenge);
    expect(options.publicKey.extensions).toEqual({ credProps: true, prf: { eval: { first: PRF_INPUT } } });
  });

  it("takes the output out of an answer, and wipes it there", () => {
    const first = new Uint8Array(32).fill(7);
    const second = new Uint8Array(32).fill(9);
    const answer = answerWith({
      prf: { enabled: true, results: { first: first.buffer, second } },
      credProps: { rk: true },
    });
    const { answer: stripped, prfOutput } = takePrfOutput(answer);
    expect(prfOutput).toEqual(new Uint8Array(32).fill(7));
    expect(first.every((byte) => byte === 0)).toBe(true);
    expect(second.every((byte) => byte === 0)).toBe(true);
    expect(stripped.clientExtensionResults).toEqual({ credProps: { rk: true } });
    expect(JSON.stringify(stripped)).not.toContain("prf");
  });

  it("leaves nothing of the extension in what reaches the server", () => {
    const answer = answerWith({ prf: { results: { first: new Uint8Array(32).fill(1) } } });
    expect(withoutPrfOutput(answer).clientExtensionResults).toEqual({});
    expect(takePrfOutput(answerWith({})).prfOutput).toBeUndefined();
  });
});
