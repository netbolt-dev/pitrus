import { expect, it } from "vitest";

import { imageVersion } from "./agent-version.js";

it("shows an agent's version by its image's tag, else by its digest", () => {
  const digest = `sha256:${"0123456789abcdef".repeat(4)}`;
  expect(imageVersion(`registry.test:5000/pitrus/agent:1.3.0@${digest}`)).toBe("1.3.0");
  expect(imageVersion("pitrus-agent:abc")).toBe("abc");
  expect(imageVersion(`registry.test:5000/pitrus/agent@${digest}`)).toBe("sha256:0123456789ab");
  expect(imageVersion("pitrus-agent")).toBe("pitrus-agent");
});
