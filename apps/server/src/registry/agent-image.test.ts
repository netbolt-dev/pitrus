import { describe, expect, it } from "vitest";

import { imageTag, offeredImage } from "./agent-image.js";

const DIGEST = `sha256:${"a".repeat(64)}`;
const release = (version: string) => `registry.test:5000/pitrus/agent:${version}@${DIGEST}`;

describe("the version of an agent", () => {
  it("is its image's tag, whatever the port of the registry and the digest", () => {
    expect(imageTag(release("1.2.0"))).toBe("1.2.0");
    expect(imageTag("registry.test:5000/pitrus/agent")).toBeUndefined();
    expect(imageTag(`pitrus-agent@${DIGEST}`)).toBeUndefined();
  });

  it("is behind the interface's only for a later release", () => {
    expect(offeredImage(release("1.2.0"), release("1.10.0"))).toBe(release("1.10.0"));
    expect(offeredImage(release("1.2.0"), release("1.2.0"))).toBeUndefined();
    // An interface put back to an earlier version leaves its agents where they are.
    expect(offeredImage(release("1.3.0"), release("1.2.0"))).toBeUndefined();
    // The same release, with and without its digest.
    expect(offeredImage("registry.test:5000/pitrus/agent:1.2.0", release("1.2.0"))).toBeUndefined();
  });

  it("is behind any other image when one of the two is no release, as one built from sources", () => {
    expect(offeredImage("pitrus-agent:abc", release("1.2.0"))).toBe(release("1.2.0"));
    expect(offeredImage(release("1.2.0"), "pitrus-agent:abc")).toBe("pitrus-agent:abc");
    expect(offeredImage(release("1.2.0"), undefined)).toBeUndefined();
  });
});
