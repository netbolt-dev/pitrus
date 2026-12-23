import { describe, expect, it } from "vitest";

import {
  checkTemplateGives,
  type GeneratedDomain,
  refusesHttpOrigin,
  sslipAddress,
  unexpectedBeforeHttps,
  variableOf,
  withHttpsOrigin,
} from "./installation.js";

const DOMAIN: GeneratedDomain = {
  domainId: "d1",
  host: "s23-pitrus-0a1b2c-203-0-113-5.sslip.io",
  port: 3000,
  serviceName: "pitrus",
  https: false,
  certificateType: "none",
};
const TOKEN = "ab".repeat(32);
const ENV = `PITRUS_ORIGIN=http://${DOMAIN.host}\nPITRUS_SETUP_TOKEN=${TOKEN}`;

describe("the installation from the template", () => {
  it("reads the server's address from the domain Dokploy generates", () => {
    expect(sslipAddress("s22-pitrus-0a1b2c-203-0-113-5.sslip.io")).toBe("203.0.113.5");
    expect(() => sslipAddress("s22-pitrus-0a1b2c-127-0-0-1.sslip.io")).toThrow(/server's IP/u);
    expect(() => sslipAddress("pitrus.example.com")).toThrow(/no address/u);
  });

  it("reads a variable of the environment", () => {
    const env = "PITRUS_ORIGIN=http://a.sslip.io\nPITRUS_SETUP_TOKEN=0123abcd";
    expect(variableOf(env, "PITRUS_SETUP_TOKEN")).toBe("0123abcd");
    expect(variableOf(env, "PITRUS_PORT")).toBeUndefined();
  });

  it("sets the origin over HTTPS and leaves every other line as it was", () => {
    const env = "PITRUS_ORIGIN=http://a.sslip.io\nPITRUS_SETUP_TOKEN=0123abcd";
    expect(withHttpsOrigin(env, "a.sslip.io")).toBe("PITRUS_ORIGIN=https://a.sslip.io\nPITRUS_SETUP_TOKEN=0123abcd");
    expect(() => withHttpsOrigin("PITRUS_SETUP_TOKEN=0123abcd", "a.sslip.io")).toThrow(/no PITRUS_ORIGIN/u);
  });

  it("checks what the template gives: one domain over HTTP on sslip.io, the origin at it, a setup token", () => {
    expect(checkTemplateGives([DOMAIN], ENV)).toEqual({ domain: DOMAIN, setupToken: TOKEN });
    expect(() => checkTemplateGives([], ENV)).toThrow("no domain");
    expect(() => checkTemplateGives([DOMAIN, DOMAIN], ENV)).toThrow("1 domain(s) besides");
    expect(() => checkTemplateGives([{ ...DOMAIN, https: true }], ENV)).toThrow("The template's domain is");
    expect(() => checkTemplateGives([{ ...DOMAIN, host: "pitrus.example.com" }], ENV)).toThrow("not on sslip.io");
    expect(() => checkTemplateGives([DOMAIN], ENV.replace("http://", "https://"))).toThrow("PITRUS_ORIGIN");
    expect(() => checkTemplateGives([DOMAIN], ENV.replace(TOKEN, "short"))).toThrow("no setup token");
  });

  it("knows the refusal of an origin served over HTTP, at the generated domain", () => {
    const refused = { problem: "origin_http", setting: "PITRUS_ORIGIN", origin: `http://${DOMAIN.host}` };
    expect(refusesHttpOrigin({ refused }, DOMAIN.host)).toBe(true);
    expect(refusesHttpOrigin({ refused: { ...refused, origin: "http://other.sslip.io" } }, DOMAIN.host)).toBe(false);
    expect(refusesHttpOrigin({ refused: { ...refused, extra: 1 } }, DOMAIN.host)).toBe(false);
    expect(refusesHttpOrigin({ setupRequired: true }, DOMAIN.host)).toBe(false);
  });

  it("leaves out the errors expected before Pitrus serves HTTPS, and only those", () => {
    expect(
      unexpectedBeforeHttps([
        "Failed to load resource: the server responded with a status of 502 (Bad Gateway)",
        "Failed to load resource: the server responded with a status of 404 ()",
        "The Cross-Origin-Opener-Policy header has been ignored, because the URL's origin was untrustworthy.",
        "Failed to load resource: the server responded with a status of 404 (Not Found)",
        "TypeError: x is undefined",
      ]),
    ).toEqual([
      "Failed to load resource: the server responded with a status of 404 (Not Found)",
      "TypeError: x is undefined",
    ]);
  });
});
