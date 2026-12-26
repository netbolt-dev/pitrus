# 0027. Install each agent from the interface, seal its signing key for the administrators, derive its passwords

- Status: accepted
- Date: 2026-12-20
- Amended: 2026-12-20, restores and discards run beside the agent's lock (see "Amendment" below)
- Amended: 2026-12-20, the advice on the platform key speaks the platform's words too (see the second amendment)
- Amended: 2026-12-20, a server is named as the platform shows it in manual mode, and matched across the modes (see
  the third amendment)
- Amended: 2026-12-21, the advice on the platform key says whose account it is and its rights (see the fourth
  amendment)
- Amended: 2026-12-24, the registry keeps the place of each protected database, written on a read too (ADR 0055)

## Context

Step S16 of the v1 plan installs agents and protects databases from the interface. Three questions came up while
preparing it.

**Who deploys the agent of the interface's own server.** Sections 3.1 and 4.2 of the specification had the catalog
template install the interface and the agent together on a single server, the agent certified at the first visit. An
agent needs its settings before it can run (ADR 0017): its identifier and signing key, the master public key, the
storage. None of them exists when Dokploy deploys the template: the master key is made at the first visit, the storage
is entered after it. Setting the agent afterwards means writing the environment of a service Pitrus did not create:
the dedicated member's key would need rights on the service of Pitrus itself, or the interface would have to be
redeployed. Such an agent also lacks Pitrus's mark (`Created by Pitrus.`, ADR 0014), so `deploy-agent` blocks on it
(`name-taken`).

**Where the agent's secrets live between two procedures.** Every procedure that changes what an agent tracks
(activate, deactivate, and later repoint, discard, copy back) redeploys it with its whole environment: the platform
keeps no part of it apart (ADR 0014, `deploy-agent`). That environment holds two kinds of secrets the interface does
not otherwise keep:

- the agent's signing key, which signs its indexes and its state; an agent keeps one for its whole life, a new key goes
  with a new agent identifier (specification, section 4.4);
- the password of the replication user of each database the agent tracks, which the activation job sets (ADR 0013:
  the job always sets it again, `ALTER ROLE ... PASSWORD`).

The tool data already holds the storage secret key and the webhook address in clear (ADR 0012), because the server
uses them unattended. The agent's secrets are needed only during a procedure, when an administrator is there.

**Two procedures on one agent at once.** Each plan carries the agent's next definition, computed when it is planned
(ADR 0016). Two activations planned at the same time each add their database to the definition they read: the second
to deploy drops the first's database from the agent's settings.

## Decision

### The interface installs every agent

- The catalog template installs the interface alone. The interface installs the agent of a server through the
  procedure "Install an agent" (ADR 0016, `installAgentPlan`), at the first protection of a database of that server,
  in the same way for the interface's own server and for a remote one. The agent is certified then, by the master key
  opened in the browser.
- One agent per server: the interface offers to install one only on a server that has none.

### The signing key is sealed for the administrators

- The browser creates the agent's signing key (`SigningKey.generate()`, the core runs there, ADR 0007), certifies its
  verifying key with the certification key derived from the master key (ADR 0009), and seals the signing key to the
  account key of each administrator whose key is confirmed, as it seals the platform API key (ADR 0011).
- A sealed secret of this kind carries the use `agent-signing-key` and the agent's identifier in its label:
  `pitrus sealed secret v1`, the installation identifier, `agent-signing-key`, the agent identifier, one per line. A
  key of one agent is never handed over as another's. The sealing functions move from `apps/web/src/keys` to the core
  (`packages/core/src/trust/sealed-secrets.ts`), so that the server and the browser share them.
- The tool data keeps one sealed copy per administrator and per agent, beside those of the master key and the platform
  key. It is shared with a new administrator, and given back to one whose account key was replaced, by the same
  sharing as the platform key (ADR 0011): a share carries every secret the sharer holds.
- For a procedure on the agent, the browser unlocks the account key (passkey or passphrase), opens the signing key and
  hands it to the server, which keeps it in memory only, for that session, for 15 minutes at most, with the platform
  API key (`PlatformKeyHolder`, ADR 0011). The unlock of a sealed platform key opens both with one prompt.
- A run reads both keys anew as each step of the platform starts, and opens its session of the platform with them: a
  key that expired or was forgotten during a step lets that step end, and stops the run before the next one, which is
  `interrupted` with the code of the missing key (`platform_key_needed`, `signing_key_needed`). Handed over again, the
  keys resume it there. A step of manual mode is shown only while the session holds the signing key.
- In manual mode, the step a run waits for, with the secrets of its instruction, is held in memory for the session
  that started the run only, for 15 minutes at most (`SessionSecrets`, with the platform API key's lifetime). It is
  forgotten when that session signs out, when its account is removed and when a new run starts. Another session, or
  the same one once the step expired, resumes the procedure: the run shows the step anew, to that session.
- An instruction speaks the words of its platform, under `platform.<name>.*` of the interface's texts, chosen by the
  name of its platform in the instruction's message (`dokploy.deploy-agent`): the person applies it on that platform,
  in its own terms. Every other word of the screens stays neutral.
- As the server starts, a procedure it left `running`, `cleaning-up` or `awaiting-person` becomes `interrupted`
  (`ServerStopped`), its phase kept: no run goes on in a process that stopped, and no step waits in a memory that is
  gone. The screen offers to resume it, or to clean it up; one that was being cleaned up can only be cleaned up.
- The tool data keeps the agent's verifying key in clear: the server reads the agent's state with it.

### The replication passwords derive from the signing key

- The password of the replication user of a database is derived, never stored:
  `HKDF-SHA-256(ikm = the signing key's 32-byte seed, salt = none, info = "pitrus replication password v1\n<agent>\n<database>\n<generation>")`,
  32 bytes written in base64url without padding (43 characters of letters, digits, `-` and `_`, which Dokploy passes
  unchanged, ADR 0014). `replicationPassword(signingKey, agent, database, generation)` of the core computes it.
- `generation` is a whole number kept in clear in the registry with the protected database, 1 at its first
  activation. Raising it and running the activation job again gives a database a new password without a new agent,
  for example after a leak of one database's password.
- Whoever holds the signing key holds the passwords: the agent does, which reads them in its settings anyway.

### The settings of an agent are written by the core

- `agentSettingsVariables` (`packages/core/src/agent-settings/`) writes the agent's environment from its settings, the
  schema of ADR 0017, version 1, in a fixed order, so that the same settings always give the same variables, and
  `deploy-agent` finds the agent up to date by the digest of its environment (ADR 0014). The agent's reader
  (`apps/agent/src/settings.ts`) is tested against it, both ways.
- It writes `PITRUS_ALERT_FORMAT` with the alert address (ADR 0023).

### The registry of agents and protected databases

- The tool data keeps the agents (identifier, resource name, server, place, verifying key, image, heartbeat address,
  state) and the protected databases (agent, identifier in the repository, reference and name on the platform, engine,
  version, host, port, replication user, password generation, state: activating, protected, deactivating, abandoned).
  No secret but the heartbeat address, which the API takes and never gives back, as the webhook address (ADR 0012): an
  agent per server, a heartbeat address per agent, so that one silent agent is not hidden by another that speaks.
- An agent's definition is computed again at each run of a procedure from the registry, the settings and the secrets
  handed over for the session: the same inputs give the same plan, which the shell's progress follows (ADR 0016).

### One procedure at a time on an agent

- A procedure that changes an agent's definition is not planned while another procedure on the same agent is not
  finished or cleaned up: the refusal names it and leads to its page, where it can be resumed or cleaned up. A
  database's procedures are serialized the same way.
- A database deactivated stays in the agent's settings, marked abandoned, until its chains are deleted (ADR 0016,
  second amendment). Protecting it again gives it a new identifier in the repository, once the agent's state says the
  old one is released: both would otherwise share the replication slot.

## Consequences

- An installation needs a passkey or passphrase unlock for each procedure on an agent, in every access mode: the
  sealed-key mode unlocks anyway for the platform key, the disposable and manual modes once more.
- A leak of the tool data, with the storage secret key it holds, does not let anyone sign a chain: no signing key is
  there. A leak of a session's memory during a procedure does.
- An administrator who leaves may have opened the signing keys: the remedy is a new agent (identifier and signing key)
  for each, and the abandonment of the old one. The screen that removes an administrator says so.
- If no administrator can open an agent's signing key any more (every account key replaced without a share), the agent
  can no longer be redeployed with its key: it keeps running as it is, and a new agent takes over.
- The specification changes: section 3.1 (the agent is certified when the interface installs it), 4.2 (the template),
  4.7 (the template with the interface alone). Step S22's template holds the interface only.
- The server must keep the registry and the agents' settings in step: a procedure that finishes updates the registry
  in the same transaction as its progress.
- Limit accepted for v1: the platform contract gives a server's reference, not its name, so the screens show an
  agent's server by its reference (`dokploy-panel` for the panel's own server, an identifier otherwise). Showing the
  name the platform displays is open, for step S24: it needs the contract to give it, or the person to name the
  server when the agent is installed.

## Alternatives considered

- **The template deploys the agent, set later.** It cannot be set before the first visit, and setting it needs rights
  on Pitrus's own service, or a redeployment of the interface.
- **The signing key in clear in the tool data,** like the storage secret key. With the storage key beside it, a leak of
  the tool data would let anyone write chains that verify; the neutralization of a restore would stay the only
  barrier.
- **The signing key derived from the master key** (HKDF of the master private key and the agent identifier): nothing to
  store, but every activation would open the master key, which the specification keeps for installing agents and
  restoring.
- **The signing key read back from the agent's environment in Dokploy:** impossible in manual mode, and it puts a
  secret on the way back from the platform, which no other step needs.
- **Each replication password random and sealed like the signing key:** one sealed secret per database and per
  administrator, for no gain: the agent holds all of them with its signing key.
- **Merging the agent definitions of concurrent procedures:** each plan's progress follows the definition it was
  planned with; a merged one would no longer match a resumed plan.

## Amendment of 2026-12-20: restores and discards run beside the agent's lock

ADR 0033 (step S17) adds two kinds of procedure, restore and discard, that do not deploy the agent and need no signing
key. They are left out of "One procedure at a time on an agent": a restore or a discard never holds another procedure
back, and the refusal of a procedure names the unfinished procedure that changes the agent's definition, never one of
them. A discard that deploys the agent (a working database after a switchover, step S18) goes back under the lock.

## Amendment of 2026-12-20: the advice on the platform key speaks the platform's words too

A key of Dokploy created with a limit of requests stops a procedure midway: the platform refuses it after a few calls
(step S17). The person creates the key on the platform's own screen, whose settings bear the platform's names. The
hint of each access mode that takes a key (sealed and disposable), on the screen of the platform access, therefore
says how to create it on that platform, in the platform's words: a text under `platform.<name>.*` of the interface's
texts, chosen by the name of the platform the settings give, added to the neutral hint of the mode. A platform without
such a text adds nothing. Every other word of the screens stays neutral.

## Amendment of 2026-12-20: a server is named as the platform shows it, and matched across the modes

Step S13 found that manual mode asked for the server's identifier, and `dokploy-panel` for the panel's own server,
where Dokploy shows names only: its identifiers appear in its API, never on its screens. The database's reference had
the same flaw: the person typed what the platform gives, and nothing formed it as the listing does, so one database
could be protected twice, under two references. An installation that changes of mode met a third question: the modes
with a key know a server by the platform's reference, manual mode by what the person types, and the agent of a server
must be found under either.

- In manual mode, the person types the server's name as the platform shows it, empty for the platform's own server,
  and the database's identifier as the platform shows it, or the address of its page. The adapter forms both
  references (`Platform.serverRefShown`, `Platform.databaseRefShown`): a database's reference is the one its listing
  gives in the modes with a key, so both modes protect it once; a server named by hand gets a reference no platform
  reference looks like (`name:<name>` on Dokploy), read back by `Platform.serverNameIn`, and a step on it shows that
  name. The core never reads a reference. On Dokploy, an identifier is a `postgresId`, 21 characters long: the
  `appName` the database's page shows under its title is almost always refused, since it would give the database
  another reference; only an `appName` of 21 letters, digits, `-` and `_` passes.
- The words of Dokploy say where to read them: the server in a badge at the top of the database's page, across from
  its name ("Dokploy Server" for the panel's own), the identifier at the end of that page's address, and the dialogs'
  "Select a Server" list, where the panel's own is "Dokploy", marked "Default", and which appears only when Dokploy has
  remote servers. Only labels Dokploy shows.
- `PlatformSession.listServers` gives the servers the platform lists, by name, empty when it does not tell.
- The core finds the agent of a server (`serverAgent`). With a key, by its reference first. By hand, by the reference
  the name formed and by the name its server last showed: two agents found so are two servers of one name. With a key,
  an agent installed by hand is matched with the server its name points at, when one server and one agent carry that
  name. A name two servers, or two agents, carry matches nothing: no agent goes on that server (`server_ambiguous`)
  until the names differ. With a key, an agent follows the name the platform now shows its server under.
- A read (`GET`) shows what it finds and writes nothing: an agent the name matches is shown as the server's. The
  request that prepares or runs a procedure writes the registry: the match, written to the audit log
  (`agent_server_matched`, `automatic`), and the new name of an agent's server (`agent_server_renamed`), each under
  the person whose request found it. Running and cleaning up a procedure ask no confirmation: they carry out what was
  confirmed as it was planned, the match included.
- As the installation leaves the modes with a key for manual mode, while the session holds the platform key, every
  agent follows the name the platform shows its server under (`agent_server_renamed`): manual mode finds an agent by
  that name and reads nothing of the platform. Reading them never stops the change of mode, often made because the
  key no longer works: if the platform does not answer or refuses the key, the mode changes all the same, every name
  kept, and the audit log says the names were not read (`agent_server_names_unread`, with the kind of failure only).
  Limit: a server renamed while the installation is in manual mode, or before it leaves a mode with a key without the
  key held or with a platform that fails, keeps its old name in Pitrus until the next procedure with a key; by hand,
  the person who types the new name is asked which server it is.
- Every procedure finds its agent's server through one function, as it is planned and as each run starts: by hand, the
  server the name forms; with a key, an agent installed by hand is matched first with the server its name points at.
  If the name points at no server the platform lists, at several, or at one that already has another agent, the
  procedure is refused before any step (`agent_server_unmatched`), and the screen says what to do: give that server a
  name of its own on the platform; or, if the agent runs on a server now shown under another name, protect a database
  of that server and pick the agent in the question, which asks about an agent whose name points at a server that has
  another; then try again. The platform's own server is never
  listed: an agent installed by hand on it under a name, such as "Dokploy Server" typed rather than an empty name, is
  matched by the person's answer.
- When no agent is found on a server but agents remain that may run on it under another name, the screen asks whether
  the server is one of theirs: with a key, the agents installed by hand that the platform lists on no server, or on
  several; by hand, any other server's agent, or for the platform's own server the agents installed by hand under a
  name. The person picks an agent, which then follows that server (`agent_server_matched`, by the person, after a
  confirmation), or "another server", which lets a new agent be installed. An installation is refused while the
  question waits (`server_question`), and the transaction that adds the agent finds the server's agent again, so that
  no match or installation made meanwhile lets a second agent in: never a second agent on a server unasked, never a
  dead end. The choice is a list of radio buttons up to six answers, a select up to a dozen, a searchable list beyond.
- The limit above, that the screens show an agent's server by its reference, is partly lifted: an agent's server is
  shown by the name the platform shows, or the person typed, empty for the platform's own server.
- Limit, for later: nothing in the engine, the agent or the server refuses to protect a database already protected
  under another reference, by another installation of Pitrus for instance; the registry's index on the reference is
  the only guard. Since the slot and the replication account have fixed names (`pitrus`), a second protection does not
  add a slot: it sets the account's password again and shares the slot. The password set again does not cut the
  connection already open, and a physical slot takes one connection at a time: the second agent's capture is often
  the first to fail, the slot being active, and the first agent's only when it connects again. The file of the
  connection rules and the start-up settings are shared too: a deactivation that removes them, or drops the slot, cuts
  the other agent off. The slot holds at most `max_slot_wal_keep_size` of log (2 GB by default).

## Amendment of 2026-12-21: the advice on the platform key says whose account it is, and its rights

The specification (section 3.1) has the screen of the platform access explain how to create the dedicated member and
which rights to give it; the hints said only how to create its key. A person who installs Pitrus without the guide
learnt neither (step S24). The hint of each access mode that takes a key now says, before how to create the key, how
to create the account the key belongs to on the platform and which rights to give it, in the platform's words, under
`platform.<name>.*` as the second amendment allows. Only those rights: a key that can create services is as good as
control of the server (specification, section 6), and its rights keep it away from the person's applications.

## Amendment of 2026-12-24: the name and the place of a database

The registry also keeps where the platform shows each protected database, which tells two of the same name apart
([ADR 0055](0055-tell-databases-of-the-same-name-apart-by-their-place.md)). Any read of the platform follows it, and the
database's name with it, the one exception to the rule that a read writes nothing: they are labels, no procedure relies
on them, and following them leaves no line in the audit log. Pitrus can also change that name on the platform
([ADR 0056](0056-rename-a-database-on-the-platform.md)).

## Amendment of 2026-12-26: a copy of each signing key for the master key

The signing key of an agent is also sealed to the public key of the master key, with the same label
([ADR 0057](0057-let-each-person-choose-how-they-sign-in.md)). That copy is written once, when the agent is installed,
or, for an agent installed before, the next time an administrator who holds the key opens the keys. It serves only to
recover an account with the rescue file: a procedure still opens the administrator's own copy, and never the master key.
"If no administrator can open an agent's signing key any more" now has a remedy before the new agent: the rescue file.
Whoever holds the master key could already certify an agent of their own.
