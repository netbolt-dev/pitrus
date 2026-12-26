# 0059. Update each agent from the interface

- Status: accepted
- Date: 2026-12-26

## Context

An agent keeps the image it was installed with. [ADR 0058](0058-update-pitrus-from-its-interface.md) updates the
interface, and left the agents for a decision of their own: updating one restarts what listens to the databases, and a
version that does not start stops their backups. Without it, a corrected fault of the agent stays on every server, and
installing the agent again needs its databases deactivated, then protected from a new chain.

What was verified in the code and on the test Dokploy:

- The databases hold their log for a stopped agent, up to 2 GB
  ([ADR 0013](0013-postgresql-engine.md)): the agent takes over where it stopped, and the window has no gap. Its
  volume, which holds what it has not sent yet, belongs to its service: it stays while the service is deployed again.
- The state an agent writes ([ADR 0008](0008-repository-format.md)) carries a number that grows across its restarts,
  and how much log each database holds for it, which the running agent reads from the database itself. It says nothing
  of the agent's version.
- Dokploy deploys an image it cannot pull as a failed deployment, and leaves the former container running. An image
  that is pulled and does not work replaces it.

## Decision

- **An agent is updated by a procedure, `update-agent`**, one agent at a time, at the click of a person, from the
  **Agents** page. It deploys the agent's own service again with the image this interface installs
  ([ADR 0038](0038-install-pitrus-from-a-catalog-template-of-one-image.md)) and the agent's current settings, then waits
  until the new version has taken over. The image is frozen when the procedure is planned: an interface updated
  meanwhile does not change it.
- **The proof is the agent's own state.** The step that waits is over once a state, written after the deployment, lists
  every database the former version followed, and says how much log each holds for the agent wherever the former one
  could say it. "After" is read from the number of the state, never from a clock: the procedure keeps the number it saw
  when it deployed. No database is asked for that the former version did not follow. Where no state can be read, every
  protected database of the agent is asked for, without its log.
- **Going back is a button, never automatic.** It is there as soon as the procedure waits, and put forward after five
  minutes. It is the clean-up of the procedure: the former image, deployed with the same settings, then the same wait.
  That wait asks for the databases without their log: one that died during the update would otherwise keep the way back
  from ending, and an agent whose procedure does not end is one nothing else can deploy.
- **The version of an agent is that of its image**, kept in the registry, and changed only when an update ends. Between
  two releases, only a later one is offered: an interface put back to an earlier version never takes its agents back.
  Any other image, built from sources, is offered as soon as it differs.
- **The interface says which agents are behind**: a line on the overview and on the page of the version of Pitrus, and
  the version available beside each agent. The confirmation says what stops, and warns, without refusing, of an agent
  that no longer gives any news, of a database that already holds much of its log, and of a first full backup not
  finished. An update may be what repairs a silent agent.
- **It destroys nothing**, so it asks for the light confirmation of
  [ADR 0054](0054-open-the-keys-at-the-sign-in-or-at-each-gesture.md). It needs the platform's key and the agent's signing
  key, as every procedure that writes the agent's settings. On a computer only
  ([ADR 0053](0053-keep-the-gestures-that-change-the-platform-to-a-computer.md)). The audit log keeps both versions.
- **In manual mode**, the step says to change the agent's service that is there, never to create another nor to delete
  it, and gives its whole compose file and environment.
- **Versions live together.** From now on:
  - an agent reads everything an earlier version wrote on its volume and in the bucket. What versions 1.0.0 to 1.2.0
    write is frozen in tests, and each change of format adds its own;
  - what an agent writes on its volume stays readable by the version before it, so that going back works. The record it
    keeps of a database carries a version: an agent that finds a version it does not know stops at it, and says so,
    rather than replace what it holds;
  - the interface sends a new setting only to an agent whose version reads it, since an agent refuses a setting it does
    not know.

## Consequences

- An agent installed by any published version is updated without a word to the databases: none restarts, and their log
  is received whole. A full backup under way starts again from its beginning.
- **While the agent is stopped, or does not take over, the databases hold their log**, and drop it past 2 GB: the
  window then has a gap until the next full backup. This is why the way back comes forward after five minutes.
- A database the former version already failed to follow does not keep the update from ending: the state lists it, and
  the alerts of the agent say what is wrong, as before.
- In manual mode, the platform is not read, and the state carries no version: that the image was changed is the person's
  word. The wait proves only that an agent started again and follows its databases.
- One procedure at a time on an agent: while its update waits, no database of that agent can be protected or
  deactivated, and Pitrus itself cannot be updated.
- The tool data restored from a backup made before an update names the former image: the next procedure that deploys that
  agent puts it back, which the formats allow, and the interface offers the update again.
- The jobs of a restore run on the image of the agent of their server: they change version with it.
- `pnpm --filter @pitrus/live update-agent` plays it on a test Dokploy, from the published agent of the catalog's
  version: an update given up, an update that ends, a restore to a minute through both, and, with a key, an image that
  does not exist. On 2026-12-26, from version 1.2.0 to the commit this record builds on, with a sealed key then by hand:
  each deployment and its wait took a little over a minute, the database never went two seconds without a row written
  every second, the window stayed in one range, and the restored database held every row. Both images held the same
  code of the agent: the trial proves the replacement, and the tests of the formats what one version reads of another.

## Alternatives considered

- **Updating the agents with the interface, at the same click**: one bad version would stop the backups of every server
  at once, and the interface has no key left once it is replaced. The person does the least important server first.
- **One click for all the agents**: the same risk, for a gesture repeated a few times a year. It can come later, one
  agent after another, once the procedure has proved itself.
- **Going back alone after a delay**: a long delay on a large database looks like a failure, and going back would then
  stop a new version that works. The interface may also be closed when the delay ends.
- **A new agent beside the former one**, which takes over the databases: two agents on one database would share its
  replication account and its slot, and each has chains of its own: every database would need a new full backup.
- **A version written in the agent's state**: the repository format would change for all the agents installed, which
  cannot write it, and the platform already tells which image runs.
- **Trusting the platform's word that the container runs**: a container that restarts in a loop runs too, and an agent
  that starts without reaching its databases backs nothing up.
