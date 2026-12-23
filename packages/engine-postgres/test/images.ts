// The PostgreSQL images the integration tests run, the official ones and four built on them that Pitrus reads as
// such, pinned by the digest of their multi-architecture index, so that the tests run the same images on an arm64
// laptop and on an amd64 runner. Renovate raises the digest of each tag (.github/renovate.json5); a tag changes by hand.

/** The Debian image of each supported major version: what Dokploy creates by default. */
export const POSTGRES_IMAGES: Readonly<Record<number, string>> = {
  15: "postgres:15@sha256:96ff9ba474742e23f4b77a12f53c346c2ccf63725b639f8d089ebea9a2cc8a8e",
  16: "postgres:16@sha256:46c592b0bb6e4fe0b4278f2263ce1fe1e82354d143ffb55469e17a07a0fe0a2f",
  17: "postgres:17@sha256:aeac2e34763ea1a47606d94ebee87f87da534d7d0620b29590d63b1754877101",
  18: "postgres:18@sha256:d1c808ec33bc29f4c3cc461e6fb551b6c3573efa740e807b65834d349df1959d",
  19: "postgres:19@sha256:20b384dbfbfa8097f8714aac02995252948d22b8592121637f3dac525d031752",
};

/** An Alpine image, whose shell and tools are BusyBox's: the scripts on the database image must run there too. */
export const ALPINE_IMAGE =
  "postgres:17-alpine@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325";

/**
 * The PostGIS image, built on the official Debian one, with PostGIS loaded by its own start into the database it
 * creates. It has no arm64 variant: it runs as amd64, emulated on an arm64 laptop.
 */
export const POSTGIS_IMAGE =
  "postgis/postgis:17-3.6@sha256:1ac10b2551ba84ae05db8e7da477afcd0a3fede99bcb7705da2ee157390cb095";
export const POSTGIS_PLATFORM = "linux/amd64";

/** The pgvector image, built on the official Debian one, which holds the extension without loading it anywhere. */
export const PGVECTOR_IMAGE =
  "pgvector/pgvector:pg17@sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061";

/**
 * The TimescaleDB image, built on the official Alpine one: its start writes `timescaledb` into
 * `shared_preload_libraries` and creates the extension in the databases it creates. Its tag follows TimescaleDB's
 * releases on 17 (2.32.3 when pinned).
 */
export const TIMESCALEDB_IMAGE =
  "timescale/timescaledb:latest-pg17@sha256:5e9d87b4a007faff6d15c1c9cef8dfecdb7a178a5dcc5cc01aac942504c97764";

/**
 * TimescaleDB 2.25.2 on PostgreSQL 17, the last whose loader refuses to create the extension again in a session that
 * loaded it (docs/adr/0029, second amendment of 2026-12-23): its tag stays there.
 */
export const TIMESCALEDB_OLD_LOADER_IMAGE =
  "timescale/timescaledb:2.25.2-pg17@sha256:ec9366355ee5a42282006095a8677a042f7d3b0567a31777d77a6e7c9d6e0fdf";

/** The image that stands for the agent image: the client tools of PostgreSQL 19, as S10's image will hold them. */
export const AGENT_IMAGE = "postgres:19@sha256:20b384dbfbfa8097f8714aac02995252948d22b8592121637f3dac525d031752";
