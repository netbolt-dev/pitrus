import { Secret } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { accessMasks, maskDeep } from "./masking.js";

// The failures the tools print never name the test Dokploy, the bucket or the key's identifier.

const ACCESS = {
  url: "http://198.51.100.20:3000",
  owner: Secret.of("owner-key-0123456789"),
  member: Secret.of("member-key-0123456789"),
  bucket: {
    endpoint: "https://s3.example.net",
    region: "us-east-1",
    bucket: "a-test-bucket",
    accessKey: Secret.of("AKEXAMPLE0123"),
    secretKey: Secret.of("secret-0123456789"),
  },
};

describe("the masking of a failure", () => {
  it("replaces the address, the endpoint, the bucket and the keys, wherever the error holds them", () => {
    const error = {
      message: "Timeout at http://198.51.100.20:3000/api",
      stack: "at 198.51.100.20",
      matcherResult: {
        log: ["- textbox: https://s3.example.net", "- textbox: a-test-bucket", "- textbox: AKEXAMPLE0123"],
        snapshot: { page: "198.51.100.20 member-key-0123456789 secret-0123456789 owner-key-0123456789" },
      },
    };
    const text = JSON.stringify(maskDeep(error, accessMasks(ACCESS)));
    for (const value of ["198.51.100.20", "s3.example.net", "a-test-bucket", "AKEXAMPLE0123", "key-0123", "secret-0"]) {
      expect(text).not.toContain(value);
    }
    expect(error.message).toBe("Timeout at [dokploy-url]/api");
    expect(error.matcherResult.log).toEqual([
      "- textbox: [s3-endpoint]",
      "- textbox: [bucket]",
      "- textbox: [access-key-id]",
    ]);
  });

  it("goes through a value that refers to itself", () => {
    const looped: Record<string, unknown> = { message: "a-test-bucket" };
    looped.self = looped;
    expect(maskDeep(looped, accessMasks(ACCESS))).toMatchObject({ message: "[bucket]" });
  });
});
