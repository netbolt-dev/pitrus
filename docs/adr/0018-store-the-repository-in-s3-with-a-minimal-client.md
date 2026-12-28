# 0018. Store the repository in S3-compatible buckets with a minimal client of our own

- Status: accepted
- Date: 2026-12-19

## Context

The repository (ADR 0008) lives in an S3-compatible bucket that the person chooses (specification, sections 3.1 and
4.2): AWS, or one of the providers and servers that speak its API. The core defines the port, `ObjectStorage` (`put`,
`get` with the size before the content, `stat`, `list` by prefix in the order of the keys' bytes, `delete`), and its
contract, `objectStorageContract`; step S09 gives it an adapter, `packages/storage-s3`, which imports only the core.

What the adapter must do:

- send backups of several gigabytes as a stream, without holding them in memory, and without leaving parts at the
  provider when an upload fails: a part left behind is billed and hidden from the listing;
- stop the backup tool when an upload fails, so that no `pg_basebackup` runs for nothing (review of S03);
- work with the providers and servers that implement S3 more or less, whose differences are known: since 2025 the
  SDKs of AWS add CRC checksums to every upload by default (`x-amz-checksum-crc32`, `x-amz-sdk-checksum-algorithm`),
  which several S3-compatible storages refuse or mishandle; some require every part but the last to be of one size
  (Cloudflare R2); many expect the bucket in the path rather than in the host name;
- never delete a bucket, never change its versioning, and never put a key of access, a signature or a presigned
  address in a log or an error (specification, section 6);
- let the agent mark each object with its place, so that lifecycle rules can select backups and log without the
  indexes and the sealed keys (ADR 0010).

The two candidates:

- **The SDK of AWS for JavaScript, v3** (`@aws-sdk/client-s3` and `@aws-sdk/lib-storage` for uploads in parts):
  complete, maintained by AWS. The two packages pull in several dozen packages of `@aws-sdk/*` and `@smithy/*`,
  several megabytes, released every week, which the supply-chain rules of the repository (exact versions,
  three days of age, review of each update) would have to follow. It needs `requestChecksumCalculation` and
  `responseChecksumValidation` set to `WHEN_REQUIRED` for S3-compatible storages.
- **A minimal client**: the six requests the port needs (PUT, GET, HEAD, DELETE, ListObjectsV2, the four of an upload
  in parts), signed with Signature Version 4 (HMAC-SHA-256 of `node:crypto`), over the `fetch` of Node.js. About 500
  lines, no dependency.

What was run, on 2026-12-19: the unit tests of the package, against the example of the S3 documentation for SigV4
("GET Object", whose signature the client reproduces) and an S3 server faked in memory; the contract of the port and
the checks below against Garage 2.6.0 in Docker; the same against the test bucket of the project, under
`pitrus-v1/s09/`, emptied after.

## Decision

- **A minimal client of our own**, `S3ObjectStorage` in `packages/storage-s3`, without the SDK. The port needs few
  requests, and a backup tool should not depend on a hundred packages released every week. Nothing it sends depends
  on the provider's support of new features: it sends `x-amz-content-sha256`, the SHA-256 SigV4 signs, and on each
  write, an object or a part, `Content-MD5`, the MD5 of its body. AWS and StorageGRID refuse a write without an MD5 or
  another checksum to a bucket with S3 Object Lock, which the specification recommends; every S3-compatible storage
  understands `Content-MD5`. The repository checks its own SHA-256 digests (ADR 0008).
- **Settings**: the endpoint (scheme, host and port only), the region, the bucket, the installation's prefix (empty,
  or a folder ending with `/`), the key pair as `Secret`s, and the bucket in the path (the default) or in the host
  name.
- **Uploads**: an object up to the part size goes in one PUT; a larger one in parts, read from its stream one part at
  a time, at most two parts sent at a time, so that an upload holds at most three parts in memory. Parts are all of
  one size, as some storages require: 32 MiB by default, which allows 312 GiB in 10 000 parts; a caller that knows
  the size to expect (`expectedBytes`, an option beyond the port, which the agent takes from the latest full backup)
  gets parts sized so that 10 000 of them hold one and a half times as much. An upload that fails, by a part, by
  the end of the upload, or by its source, is aborted (`AbortMultipartUpload`) and its source stream cancelled:
  nothing waits at the provider, and a backup tool that writes into the stream stops. The answer of
  `CompleteMultipartUpload`, which can fail with a status 200, is read.
- **Reading**: `list` pages through ListObjectsV2 with `encoding-type=url`, so that no character of a key is lost in
  the XML; the order is the storage's, the order of the keys' bytes. `get` gives the size from `Content-Length`
  before the body is read, and asks for no compression.
- **Failures**: a request that fails for a reason that may pass (no answer within two minutes, 408, 429, 500, 502,
  503, 504) is sent again up to four times, after 0.2 to 1.6 seconds. Errors name the operation, the key, the HTTP
  status and the code of the error document (a word, never the rest of the body): no key of access, no
  `Authorization` header, no address.
- **Tags**: `put` takes tags (`x-amz-tagging`), which the agent sets when its settings ask for it (ADR 0017): the
  object's place, for the lifecycle rules of ADR 0010. Off by default, since some storages do not keep tags.
- **What it never does**: no request on the bucket itself but the listing, no change of versioning, no deletion
  other than an object of the repository or an upload it started.
- **Tests**: unit tests in `pnpm check`; `pnpm --filter @pitrus/storage-s3 test:integration` runs the contract and the
  checks of large objects, of a failed upload, and of listings over several pages against **Garage**, in Docker,
  pinned by the digest of its multi-architecture image. The same suite runs against a real bucket when
  `PITRUS_TEST_S3_ENV` names a file of variables, outside the repository, and writes under `pitrus-v1/s09/<run>/`
  only, emptied at the end.
- **Garage for the tests**: MinIO stopped publishing its community images in October 2025 and archived its
  repository in 2026. Garage (Deuxfleurs, AGPL-3.0, releases every few weeks: 2.6.0 on 2026-11-24) is an object
  storage of its own, not a gateway over a file system: a key and a folder may share a name, as in S3. Its licence
  binds what is distributed, not an image a test runs.

## Consequences

- No dependency to follow for the storage. In exchange, the signature, the XML and the uploads in parts are ours to
  maintain; the unit tests pin the signature to AWS's published example, and the integration tests run against a
  real provider and a server of another implementation.
- A provider that refuses unsigned checksums or SigV4 with `x-amz-content-sha256` is not supported; none is known.
- An upload holds up to three parts in memory: 96 MiB by default, more for a backup whose expected size asks for
  larger parts (158 MiB parts for a backup of 1 TiB).
- An upload that the process loses without aborting (a crash, a kill) leaves its parts at the provider. A lifecycle
  rule that removes incomplete uploads after a day, which most providers offer, cleans them up: the guide of the
  bucket's settings recommends it.
- The adapter does not check that the bucket keeps versions or locks objects: the guide of the rules does.

## Alternatives considered

- **The SDK of AWS, v3.** Complete and maintained, but several dozen packages released every week for a handful of requests, and
  its default checksums break S3-compatible storages unless turned off. Kept in reserve: the port lets it replace the
  client without touching anything else.
- **A small signing library** (`aws4fetch`, `aws4`). One dependency less to write, but the signature is the smallest
  part of the client: the uploads in parts and the listing would still be ours.
- **Parts that grow as the upload goes**, to need no expected size. S3 allows parts of different sizes, but some
  compatible storages require every part but the last to be of one size.
- **MinIO, SeaweedFS or a gateway over files (versitygw) for the tests.** MinIO no longer publishes images. A gateway
  over a file system cannot hold a key and a folder of the same name. SeaweedFS would do; Garage was chosen for its
  single binary and its plain set-up.

## Amendment of 2026-12-28: the provider's message, kept apart

An agent whose state the storage refused kept only `HTTP 400 BadRequest`, which did not say why ([ADR 0061](0061-write-the-agent-s-state-under-a-new-key-every-sixty-states.md)). The adapter
now also reads the `Message` of the error document, and keeps it beside the error (`providerMessage`), never in its
message: cut to 200 characters, without control characters, the identifier and the secret of its key replaced, and the
values of `X-Amz-Signature`, `X-Amz-Credential`, `X-Amz-Security-Token`, `Signature` and `AWSAccessKeyId` removed, before
it is cut. The agent's log adds it to the error; the screens and the alerts do not.
