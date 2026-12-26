import { describe, expect, it } from "vitest";

import { deviceOf } from "./device.js";

describe("the device of a passkey", () => {
  it.each([
    ["Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 Chrome/143.0 Mobile Safari/537.36", "android"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Version/26.1 Safari/604.1", "iphone"],
    ["Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Safari/604.1", "ipad"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/143.0 Safari/537.36", "mac"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0", "windows"],
    ["Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/143.0 Safari/537.36", "chromebook"],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0", "linux"],
  ])("is read from what the browser says of itself: %s", (userAgent, device) => {
    expect(deviceOf(userAgent)).toBe(device);
  });

  it("is unknown for anything else", () => {
    expect(deviceOf(undefined)).toBeUndefined();
    expect(deviceOf("curl/8.17.0")).toBeUndefined();
  });
});
