# Security policy

Pitrus can read every database it protects and replace it: its security matters more than its features.

## Reporting a vulnerability

Report it privately, through GitHub's private vulnerability reporting: the **Report a vulnerability** button in the
**Security** tab of the repository. Do not open a public issue, pull request or discussion about it.

Please include what an attacker can do, the affected versions and components (interface, agent, images, release
artifacts), and the steps to reproduce. You will get an acknowledgment, then news as the fix progresses. Once a fix is
released, a security advisory describes the vulnerability and credits you, unless you prefer otherwise.

Vulnerabilities in Dokploy or PostgreSQL themselves are reported to those projects.

## Supported versions

Pitrus has no release yet. From the first one on, fixes go into the latest release.

## Verifying a release

The images are built by the release workflow only, from the main branch, signed with cosign under the identity of
that workflow, and come with an SBOM for each platform and a build provenance attestation. To check an image before
running it:

```sh
cosign verify ghcr.io/netbolt-dev/pitrus-agent:<version> \
  --certificate-identity https://github.com/netbolt-dev/pitrus/.github/workflows/release.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
gh attestation verify oci://ghcr.io/netbolt-dev/pitrus-agent:<version> --repo netbolt-dev/pitrus \
  --signer-workflow netbolt-dev/pitrus/.github/workflows/release.yml --source-ref refs/heads/main
```

The signature and the build provenance are on the index of the version, which `<version>` names: both commands check
the index. With `--predicate-type https://spdx.dev/Document/v2.3`, the last command checks the SBOMs instead of the
provenance. The SBOM of each platform is attested on the index and on the image of that platform: given the digest of
the image of one platform, the last command with `--predicate-type https://spdx.dev/Document/v2.3` finds the SBOM of
that platform. That digest holds neither the signature nor the provenance:

```sh
gh attestation verify oci://ghcr.io/netbolt-dev/pitrus-agent@sha256:<digest> --repo netbolt-dev/pitrus \
  --signer-workflow netbolt-dev/pitrus/.github/workflows/release.yml --source-ref refs/heads/main \
  --predicate-type https://spdx.dev/Document/v2.3
```
