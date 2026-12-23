// The images the agent's integration tests run, pinned by the digest of their multi-architecture index, the same as
// those of the PostgreSQL engine's tests (packages/engine-postgres/test/images.ts). Renovate raises the digests.

/** The official Debian image of each supported major version: what Dokploy creates by default. */
export const POSTGRES_IMAGES: Readonly<Record<number, string>> = {
  15: "postgres:15@sha256:96ff9ba474742e23f4b77a12f53c346c2ccf63725b639f8d089ebea9a2cc8a8e",
  16: "postgres:16@sha256:46c592b0bb6e4fe0b4278f2263ce1fe1e82354d143ffb55469e17a07a0fe0a2f",
  17: "postgres:17@sha256:aeac2e34763ea1a47606d94ebee87f87da534d7d0620b29590d63b1754877101",
  18: "postgres:18@sha256:d1c808ec33bc29f4c3cc461e6fb551b6c3573efa740e807b65834d349df1959d",
  19: "postgres:19@sha256:20b384dbfbfa8097f8714aac02995252948d22b8592121637f3dac525d031752",
};

/**
 * An earlier release of a major version, on the same Debian as its image above, for a minor upgrade on the same data
 * volume: from 17.11 to the 17 above (17.12 when pinned).
 */
export const EARLIER_RELEASES: Readonly<Record<number, string>> = {
  17: "postgres:17.11-trixie@sha256:ff87138949ad9a46f32ff23bd6852b52ce024a13dffe9b4087be98292cdd3b4f",
};

/** The image that stands for the agent's tools: the client tools of PostgreSQL 19, as the agent image holds them. */
export const TOOLS_IMAGE = "postgres:19@sha256:20b384dbfbfa8097f8714aac02995252948d22b8592121637f3dac525d031752";

/** An S3-compatible server: Garage, under the AGPL-3.0, which binds what is distributed, not an image a test runs. */
export const GARAGE_IMAGE =
  "dxflrs/garage:v2.6.0@sha256:4b5a318fc9fe2fbec5d3af590eeafe05d83492e6411266fa0b9e215c20264013";
