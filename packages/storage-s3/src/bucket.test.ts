import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { lifecycleGuide, reviewLifecycleRules, Secret } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import {
  accessPolicy,
  lifecycleConfiguration,
  readLifecycleRules,
  readObjectLockDays,
  readVersioning,
} from "./bucket-documents.js";
import { FakeS3, lifecycleXml } from "./fake-s3.test-support.js";
import { KEY_CHECK_KEY, neverChangeTheBucket, S3ObjectStorage } from "./s3-object-storage.js";

const DAY = 86_400_000;
const NOW = new Date("2026-12-20T12:00:00Z");

function storageOn(fake: FakeS3) {
  return new S3ObjectStorage({
    endpoint: "http://storage.test:9000",
    region: fake.region,
    bucket: fake.bucket,
    prefix: "pitrus/",
    accessKey: Secret.of(fake.accessKey),
    secretKey: Secret.of(fake.secretKey),
    fetch: fake.fetch,
    retries: 0,
  });
}

const LIFECYCLE = `<?xml version="1.0" encoding="UTF-8"?>
<LifecycleConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Rule><ID>pitrus-backup</ID><Filter><And><Prefix>pitrus/</Prefix><Tag><Key>pitrus-place</Key><Value>backup</Value></Tag></And></Filter><Status>Enabled</Status><Expiration><Days>38</Days></Expiration><NoncurrentVersionExpiration><NoncurrentDays>7</NoncurrentDays></NoncurrentVersionExpiration></Rule>
  <Rule><ID>everything</ID><Filter><Prefix></Prefix></Filter><Status>Disabled</Status><Expiration><Days>1</Days></Expiration></Rule>
  <Rule><ID>legacy</ID><Prefix>logs/</Prefix><Status>Enabled</Status><Expiration><Date>2027-01-01T00:00:00Z</Date></Expiration></Rule>
  <Rule><ID>tagged</ID><Filter><Tag><Key>pitrus-place</Key><Value>segment</Value></Tag></Filter><Status>Enabled</Status><Expiration><Days>40</Days></Expiration><Transition><Days>3</Days><StorageClass>GLACIER</StorageClass></Transition></Rule>
</LifecycleConfiguration>`;

describe("the settings of a bucket", () => {
  it("are read back in the terms of the core", () => {
    expect(readLifecycleRules(LIFECYCLE)).toEqual([
      {
        id: "pitrus-backup",
        enabled: true,
        prefix: "pitrus/",
        tags: { "pitrus-place": "backup" },
        expireAfterDays: 38,
        expireNoncurrentAfterDays: 7,
      },
      { id: "everything", enabled: false, prefix: "", tags: {}, expireAfterDays: 1 },
      { id: "legacy", enabled: true, prefix: "logs/", tags: {}, unread: true },
      {
        id: "tagged",
        enabled: true,
        prefix: "",
        tags: { "pitrus-place": "segment" },
        expireAfterDays: 40,
        unread: true,
      },
    ]);
    expect(readVersioning("<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>")).toBe(
      "enabled",
    );
    expect(readVersioning("<VersioningConfiguration><Status>Suspended</Status></VersioningConfiguration>")).toBe(
      "suspended",
    );
    expect(readVersioning("<VersioningConfiguration/>")).toBe("off");
    const lock = (retention: string) =>
      `<ObjectLockConfiguration><ObjectLockEnabled>Enabled</ObjectLockEnabled><Rule><DefaultRetention><Mode>COMPLIANCE</Mode>${retention}</DefaultRetention></Rule></ObjectLockConfiguration>`;
    expect(readObjectLockDays(lock("<Days>30</Days>"))).toBe(30);
    expect(readObjectLockDays(lock("<Years>1</Years>"))).toBe(365);
    expect(
      readObjectLockDays(
        "<ObjectLockConfiguration><ObjectLockEnabled>Enabled</ObjectLockEnabled></ObjectLockConfiguration>",
      ),
    ).toBeNull();
  });

  it("round-trip the rules Pitrus guides to, which the review then accepts", () => {
    const guide = { prefix: "pitrus/", keep: 30 * DAY, fullEvery: 7 * DAY };
    const rules = lifecycleGuide(guide);
    const json = JSON.parse(lifecycleConfiguration(rules)) as { Rules: Record<string, unknown>[] };
    expect(json.Rules[0]).toEqual({
      ID: "pitrus-backup",
      Status: "Enabled",
      Filter: { And: { Prefix: "pitrus/", Tags: [{ Key: "pitrus-place", Value: "backup" }] } },
      Expiration: { Days: 38 },
      NoncurrentVersionExpiration: { NoncurrentDays: 7 },
    });
    expect(json.Rules.at(-1)).toEqual({
      ID: "pitrus-incomplete-uploads",
      Status: "Enabled",
      Filter: { Prefix: "pitrus/" },
      AbortIncompleteMultipartUpload: { DaysAfterInitiation: 3 },
    });
    // The same rules, as the bucket gives them back.
    const xml = lifecycleXml(lifecycleConfiguration(rules));
    expect(readLifecycleRules(xml)).toEqual(rules);
    expect(reviewLifecycleRules({ ...guide, bucketRules: readLifecycleRules(xml), versioned: true }).problems).toEqual(
      [],
    );
  });
});

describe("the check of a key", () => {
  it("finds a key that only writes", async () => {
    const fake = new FakeS3();
    fake.deletes = false;
    fake.settings.set("versioning", { status: 200, body: "<VersioningConfiguration/>" });
    expect(await storageOn(fake).inspect(NOW)).toEqual({
      checkedAt: NOW,
      deletes: false,
      erases: false,
      versioning: "off",
      objectLockDays: null,
      lifecycle: [],
    });
  });

  it("finds a key that erases, in a bucket that keeps no versions", async () => {
    const fake = new FakeS3();
    fake.settings.set("versioning", { status: 200, body: "<VersioningConfiguration/>" });
    expect(await storageOn(fake).inspect(NOW)).toMatchObject({ deletes: true, erases: true, versioning: "off" });
    expect(fake.requests).toContain(`DELETE /test-bucket/pitrus/${KEY_CHECK_KEY}`);
  });

  it("finds a key whose deletions the bucket keeps as versions it cannot delete, and leaves the marker", async () => {
    const fake = new FakeS3();
    fake.versioned = true;
    fake.erasesVersions = false;
    fake.settings.set("versioning", {
      status: 200,
      body: "<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>",
    });
    expect(await storageOn(fake).inspect(NOW)).toMatchObject({ deletes: true, erases: false, versioning: "enabled" });
    expect(fake.markers.size).toBe(1);
  });

  it("finds a key that erases versions too, and removes the marker it made", async () => {
    const fake = new FakeS3();
    fake.versioned = true;
    expect(await storageOn(fake).checkDeletion()).toEqual({ deletes: true, erases: true });
    expect(fake.markers.size).toBe(0);
  });

  it("leaves undefined what the key may not read", async () => {
    const fake = new FakeS3();
    fake.deletes = false;
    for (const name of ["versioning", "lifecycle", "object-lock"]) {
      fake.settings.set(name, { status: 403, body: "<Error><Code>AccessDenied</Code></Error>" });
    }
    expect(await storageOn(fake).inspect(NOW)).toEqual({ checkedAt: NOW, deletes: false, erases: false });
  });

  it("tells nothing of a key whose deletion the storage does not answer: never that it does not delete", async () => {
    for (const status of [405, 501]) {
      const fake = new FakeS3();
      fake.failures.push({ match: (method) => method === "DELETE", status, code: "NotImplemented", times: 2 });
      expect(await storageOn(fake).checkDeletion()).toEqual({});
      const found = await storageOn(fake).inspect(NOW);
      expect(found.deletes).toBeUndefined();
    }
  });

  it("tells nothing of whether a key erases versions when the deletion of the marker is not answered", async () => {
    for (const status of [405, 501]) {
      const fake = new FakeS3();
      fake.versioned = true;
      fake.failures.push({
        match: (method, url) => method === "DELETE" && url.searchParams.has("versionId"),
        status,
        code: "NotImplemented",
        times: 1,
      });
      expect(await storageOn(fake).checkDeletion()).toEqual({ deletes: true });
    }
  });

  it("fails on a refusal that is not a refusal of access, and on a bucket that does not exist", async () => {
    for (const code of ["RequestTimeTooSkewed", "SignatureDoesNotMatch", "InvalidAccessKeyId"]) {
      const fake = new FakeS3();
      fake.failures.push({ match: (method) => method === "DELETE", status: 403, code, times: 1 });
      await expect(storageOn(fake).checkDeletion()).rejects.toThrow(code);
    }
    const versioned = new FakeS3();
    versioned.versioned = true;
    versioned.failures.push({
      match: (method, url) => method === "DELETE" && url.searchParams.has("versionId"),
      status: 403,
      code: "RequestTimeTooSkewed",
      times: 1,
    });
    await expect(storageOn(versioned).checkDeletion()).rejects.toThrow("RequestTimeTooSkewed");
    const gone = new FakeS3();
    gone.settings.set("versioning", { status: 404, body: "<Error><Code>NoSuchBucket</Code></Error>" });
    await expect(storageOn(gone).versioning()).rejects.toThrow("NoSuchBucket");
    const skewed = new FakeS3();
    skewed.settings.set("lifecycle", { status: 403, body: "<Error><Code>RequestTimeTooSkewed</Code></Error>" });
    await expect(storageOn(skewed).lifecycleRules()).rejects.toThrow("RequestTimeTooSkewed");
  });

  it("writes nothing to the bucket", async () => {
    const fake = new FakeS3();
    await storageOn(fake).inspect(NOW);
    expect(fake.objects.size).toBe(0);
    expect(fake.requests.filter((request) => !request.startsWith("GET ") && !request.startsWith("DELETE "))).toEqual(
      [],
    );
  });
});

describe("the policies of the keys", () => {
  interface Policy {
    Statement: { Sid: string; Effect: string; Action: string[]; Resource: string[] }[];
  }
  const read = (text: string) => JSON.parse(text) as Policy;
  const allowed = (policy: Policy) =>
    policy.Statement.filter((statement) => statement.Effect === "Allow").flatMap((statement) => statement.Action);

  it("deny every deletion to a key that only writes, and limit an agent's key to its folder", () => {
    const policy = read(
      accessPolicy({
        bucket: "b",
        prefix: "pitrus/",
        holder: { kind: "agent", agent: "a1" },
        deletes: false,
        tags: true,
      }),
    );
    expect(allowed(policy)).not.toContain("s3:DeleteObject");
    expect(allowed(policy)).toContain("s3:PutObjectTagging");
    expect(policy.Statement.find((statement) => statement.Sid === "NeverDelete")?.Action).toContain("s3:DeleteObject");
    expect(policy.Statement.find((statement) => statement.Sid === "ReadWrite")?.Resource).toEqual([
      "arn:aws:s3:::b/pitrus/a1/*",
    ]);
  });

  it("let the interface's key delete only when Pitrus deletes, and read the bucket's settings", () => {
    const policy = read(
      accessPolicy({ bucket: "b", prefix: "pitrus/", holder: { kind: "interface" }, deletes: true, tags: false }),
    );
    expect(allowed(policy)).toContain("s3:DeleteObject");
    expect(allowed(policy)).toContain("s3:GetLifecycleConfiguration");
    expect(policy.Statement.some((statement) => statement.Sid === "NeverDelete")).toBe(false);
    expect(policy.Statement.find((statement) => statement.Sid === "NeverChangeTheBucket")?.Action).toContain(
      "s3:PutBucketVersioning",
    );
  });
});

describe("what never happens to a bucket", () => {
  it("is refused where every request goes: a request on the bucket itself but a reading, or one that sets", () => {
    for (const [method, key, query] of [
      ["DELETE", "", []],
      ["PUT", "", [["versioning", ""]]],
      ["PUT", "", [["lifecycle", ""]]],
      ["PUT", "", [["object-lock", ""]]],
      ["PUT", "", [["policy", ""]]],
      ["PUT", "pitrus/a", [["retention", ""]]],
      ["PUT", "pitrus/a", [["tagging", ""]]],
      ["POST", "", [["delete", ""]]],
    ] as const) {
      expect(() => {
        neverChangeTheBucket(method, key, query);
      }).toThrow("never changes");
    }
    for (const [method, key, query] of [
      ["GET", "", [["versioning", ""]]],
      ["PUT", "pitrus/a", []],
      [
        "PUT",
        "pitrus/a",
        [
          ["partNumber", "1"],
          ["uploadId", "u"],
        ],
      ],
      ["POST", "pitrus/a", [["uploads", ""]]],
      ["DELETE", "pitrus/a", [["versionId", "v"]]],
    ] as const) {
      neverChangeTheBucket(method, key, query);
    }
  });

  it("is written nowhere in the code: no deletion of a bucket, no change of its versioning or settings", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
    const found: string[] = [];
    const forbidden = [
      /DeleteBucket(?!Policy\b)/u,
      /PutBucketVersioning/u,
      /PutBucketLifecycle/u,
      /PutLifecycleConfiguration/u,
      /PutObjectLockConfiguration/u,
      /PutBucketObjectLockConfiguration/u,
      /<Status>Suspended<\/Status>/u,
      /VersioningConfiguration>.*Suspended/u,
    ];
    const allowed = new Set([
      // The policy Pitrus shows denies them by name; this test names them to look for them.
      "packages/storage-s3/src/bucket-documents.ts",
      "packages/storage-s3/src/bucket.test.ts",
    ]);
    const walk = (folder: string) => {
      for (const name of readdirSync(folder)) {
        if (["node_modules", "dist", ".turbo", "prototype", ".git", "generated"].includes(name)) continue;
        const path = join(folder, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|vue|js|mjs)$/u.test(name) && !allowed.has(relative(root, path))) {
          const text = readFileSync(path, "utf8");
          if (forbidden.some((pattern) => pattern.test(text))) found.push(relative(root, path));
        }
      }
    };
    for (const folder of ["apps", "packages"]) walk(join(root, folder));
    expect(found).toEqual([]);
  });
});
