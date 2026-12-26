import { expect, it } from "vitest";

import { regionOf } from "./region.js";

it.each([
  ["https://s3.fr-par.scw.cloud", "fr-par"],
  ["https://s3.eu-west-3.amazonaws.com", "eu-west-3"],
  ["https://s3-eu-west-1.amazonaws.com/", "eu-west-1"],
  ["https://s3.us-west-004.backblazeb2.com", "us-west-004"],
  ["https://s3.gra.io.cloud.ovh.net", "gra"],
  ["https://fsn1.your-objectstorage.com", "fsn1"],
  ["https://ams3.digitaloceanspaces.com", "ams3"],
  [" https://s3.eu-central-1.wasabisys.com ", "eu-central-1"],
  // Cloudflare R2 has one region, by this name.
  ["https://0123456789abcdef.r2.cloudflarestorage.com", "auto"],
  // One's own server: most take any region, and expect this one.
  ["https://s3.example.com", "us-east-1"],
  ["http://garage:3900", "us-east-1"],
  // The address of Amazon without a region is that one's.
  ["https://s3.amazonaws.com", "us-east-1"],
  ["not an address", "us-east-1"],
])("reads the region of %s as %s", (endpoint, region) => {
  expect(regionOf(endpoint)).toBe(region);
});
