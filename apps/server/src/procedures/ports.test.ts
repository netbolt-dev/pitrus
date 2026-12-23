import { OutboundAddressRefusedError, Secret, STRICT_OUTBOUND_RULE } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import type { StorageAccess } from "../settings/settings.service.js";
import { productionPorts } from "./ports.js";

// The adapters of production, which the other tests of the server replace with fakes: each one reached under the rule
// of the outbound addresses it is given (docs/adr/0028).

const METADATA = "http://169.254.169.254";

describe("the ports of production", () => {
  it("give the platform the rule of the outbound addresses", () => {
    const platform = productionPorts().platform(METADATA, STRICT_OUTBOUND_RULE);
    expect(() => platform.open(Secret.of("a key of the test"))).toThrow(OutboundAddressRefusedError);
  });

  it("give the storage the rule of the outbound addresses", () => {
    const access = {
      endpoint: METADATA,
      region: "eu-west-1",
      bucket: "pitrus-test",
      prefix: "pitrus",
      pathStyle: true,
      accessKeyId: "access-key-of-the-test",
      secretAccessKey: Secret.of("secret-key-of-the-test"),
    } as StorageAccess;
    expect(() => productionPorts().storage(access, STRICT_OUTBOUND_RULE)).toThrow(OutboundAddressRefusedError);
  });
});
