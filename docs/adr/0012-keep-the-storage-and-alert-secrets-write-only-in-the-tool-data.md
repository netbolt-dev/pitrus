# 0012. Keep the storage and alert secrets in the tool data, write-only through the API

- Status: accepted
- Date: 2026-12-19
- Amended: 2026-12-20, the addresses the server calls follow the rule of ADR 0028 (see "Amendment" below)

## Context

Step S15 of the v1 plan sets the storage (an S3-compatible bucket, with an access key) and the alert channel (a
webhook address) of an installation, beside the keys of ADR 0011. Both hold a secret: the secret access key gives the
backups to whoever has it, and possibly their deletion; a webhook address lets whoever has it post to the channel.

Unlike the master key and the platform API key, these secrets serve the server when nobody is there: the monitoring
reads the state of the agents on the storage, the tool backs itself up to it (specification, section 6), the retention
of S05 may delete old backups, and an alert goes out at night. So the server must be able to read them unattended.

The tool data is one SQLite file, readable by its owner only (ADR 0003); the tool backup, a later step, copies it
encrypted to the master public key.

## Decision

- The settings live in the table `settings` of the tool data, one JSON value per name (`platform_access`, `storage`,
  `alert_channel`), validated by zod on the way in and on the way out. The secret access key and the webhook address
  are stored as they are, not encrypted.
- **Write-only through the API.** `GET /api/settings` returns the storage without its secret key
  (`secretAccessKeySet: true`) and the alert channel without its address (`urlSet: true`). A change may leave the secret
  out to keep the one set, but only while the secret stays where it was set: a change of the endpoint, the region, the
  path style (which changes the host called), the bucket or the access key ID needs the secret key again (`storage_secret_missing`), so that a key set for one place never
  follows the settings to another. A first storage without a secret key is refused the same way. The interface
  reads the secret inputs when the form is sent, empties them, and never binds them to Vue's state.
- **A confirmation for each change.** Saving the platform access, the storage or the alert channel needs a fresh
  confirmation by a passkey of the account (ADR 0011): a stolen session cannot point a secret elsewhere.
- **Never in a log, an error or the audit log.** The audit log records `storage_changed` with the retention mode, the
  endpoint, the bucket, the prefix and the access key ID, never the secret key; `alert_channel_changed` with the
  format only; `platform_access_changed` with the mode and the panel address. The service that reaches the storage or the channel gets them as a
  `Secret` of the core (`storageAccess()`, `alertAddress()`), which prints as a placeholder.
- **Three retention modes**, as section 6 of the specification lists: `lifecycle_rules` (the bucket's lifecycle rules
  delete old backups, and the keys of Pitrus can only write: recommended), `pitrus_deletes` (Pitrus deletes with a key
  that can, and every page warns that the history is not protected against erasure), and `keep_everything`. S15 stores
  the mode; how long backups are kept, and the deletion itself, are computed by the core in S05. A change of mode
  deletes nothing.
- **Alert formats**: a Discord or Slack incoming webhook, or plain JSON posted to any address. Email, which section 3.1
  lists, waits for a need: it would bring an SMTP server, its password, and its own failures.
- **Access mode.** The setting `platform_access` holds the mode (`sealed`, `disposable`, `manual`) and the address of
  the platform's panel, required outside the manual mode (`panel_address_missing`). Leaving the sealed mode, or
  changing the panel address, deletes every sealed copy of the platform API key: a key sealed for one panel is never
  sent to another. Any change of mode or of address forgets the keys handed over. Whether a panel address may use
  `http:` or point to an internal address is left to steps S16 and S20.

## Consequences

- Whoever reads the tool data file, or a copy of it in clear, reads the storage secret key and the webhook address. The
  file is readable by its owner only, inside the service's volume; the tool backup will be encrypted to the master key.
- A leak through the API or the screens would need a code change: no route returns these secrets, and a test checks
  that the settings answer and the audit log hold none of them.
- The `pitrus_deletes` mode leaves the history exposed to a stolen key: the banner on every page keeps it visible.

## Alternatives considered

- **Encrypt the secrets in the tool data with a key of the server.** The key would sit next to the file, in the same
  volume or the same environment: it protects against nothing that reads both, and adds a key to manage and rotate.
- **Seal them like the platform API key.** The server would need an administrator at each use: no monitoring, no
  alert and no tool backup at night.
- **Take the storage settings of the platform.** A dedicated member cannot read them, and the manual mode has no key
  at all (section 5.5).

## Amendment of 2026-12-20: the outbound addresses

The question this record left to steps S16 and S20, whether an address may use `http:` or point inside, is settled by
[ADR 0028](0028-check-every-outbound-address-of-the-server.md): the panel address, the S3 endpoint and the alert
address are checked when they are saved and when the server connects to them. `https:` goes anywhere but loopback,
link-local and the other special addresses; `http:` only to a private address, such as the panel's address in
`dokploy-network` on a single server. A refused address is refused at saving with `outbound_address_refused` and the
rule it breaks.
