# 0058. Update Pitrus from its interface

- Status: accepted
- Date: 2026-12-26

## Context

Pitrus is a compose service of the platform, whose image the catalog template pins by version and digest
([ADR 0038](0038-install-pitrus-from-a-catalog-template-of-one-image.md)). To update it, a person had to learn that a
version was out, find its digest, edit the compose file in Dokploy and deploy. Few would, and an old Pitrus is one
whose faults are known.

What was verified, in the code of Dokploy v0.31.13 and on a test Dokploy:

- A container's host name is the start of its identifier, and `docker.getContainersByAppNameMatch` lists the
  identifiers of a service's containers: a process can find the service it runs in without knowing its name.
- `compose.one`, `compose.update` and `compose.deploy` answer a member only for the services it was given.
- `compose.deploy` pulls the image before it replaces the container: when the image cannot be pulled, the former
  container is never stopped.
- The registry of the images answers without an account: the list of versions, and the digest of each. A release is
  published on the repository before its images are built, so a version is announced there before it can be installed.

## Decision

- **The server looks for a newer version** in the public registry of the interface's image, 15 seconds after it starts,
  then every six hours, and when a person asks. It sends nothing about the installation. Only `X.Y.Z` versions count.
  `PITRUS_CHECK_UPDATES=false` stops the look it takes by itself. The address is fixed, and called under the rules of
  [ADR 0028](0028-check-every-outbound-address-of-the-server.md). The version that runs is written in the image when it
  is built (`PITRUS_VERSION`); a server built from sources has none, and offers no update.
- **The interface tells of it, and waits**: a line at the foot of the menu, on every page, and a page, **Version of
  Pitrus**, under the settings. It links to the notes of the version and says what happens. Nothing is installed without
  a click.
- **One click updates.** The adapter finds the service by the container the server runs in, changes the image in its
  compose file, and that alone, reads the file back, and deploys. The file is edited as text, in the one line that names
  the image: comments, networks and limits a person added stay. No line or two of them, or a file Dokploy reads from a
  Git repository: Pitrus changes nothing, and says how to do it by hand.
- **The new image is pinned by its digest**, as the template pins it, and the server refuses any version but the one the
  page showed.
- **It is not a procedure.** The platform replaces the server that asks, so there is nothing to resume: the server that
  starts knows by its own version that the update is done. A deployment that fails leaves the former server, which puts
  the former compose file back and says so. It is refused while a procedure runs, and no procedure starts during an update.
- **It destroys nothing**, so it asks for the light confirmation of
  [ADR 0054](0054-open-the-keys-at-the-sign-in-or-at-each-gesture.md), as a rename does. The audit log keeps the start of
  each update, with both versions, and a failure.
- **On a computer only** ([ADR 0053](0053-keep-the-gestures-that-change-the-platform-to-a-computer.md)). By hand, or
  when the key does not see the service, the page gives the steps in the platform's words and the line to paste.
- **The dedicated member is given the service of Pitrus**, once, by the person: the template cannot do it. Until then the
  update is refused and the page says what to open.

## Consequences

- The first version with this decision is itself installed by hand.
- **The agents are not updated.** An agent keeps the image it was installed with, and so do the jobs of its server's
  procedures. The page says it. Updating them restarts what listens to the databases: it needs a decision of its own.
- A stolen platform key can now change Pitrus's own service, and read its environment, the setup token included, which
  opens nothing once an account exists. It opens no new way to the server: a member who creates services can already
  mount any folder of it in a container of its own.
- A new version that starts and then refuses to run leaves the interface out of reach, or on its refusal page
  ([ADR 0038](0038-install-pitrus-from-a-catalog-template-of-one-image.md)), and the former version no longer runs to put
  itself back. The backups go on. The way back is the one of
  [recover-the-tool](../guides/recover-the-tool.md#rolling-back-an-upgrade): the new version stores the former tool
  data before it changes them.
- The trust is that of the template: whoever publishes to the project's registry decides what runs. The digest proves
  that the image installed is the one the registry named, not who built it.
- The change of the image is played on a test Dokploy by `live`, a missing image included.

## Alternatives considered

- **Installing new versions without a click**: a version may ask for something first, and a bad one would reach every
  installation in a night. The person chooses the moment.
- **The releases of the repository as the source**: they come before their images, limit anonymous requests, and give no
  digest.
- **A moving tag such as `latest`**: nothing would say what runs, and any deployment could change the version.
- **A container that updates others**, as Watchtower does: it needs `docker.sock`, which Pitrus never uses.
- **A platform key kept in clear for the updates**: the server would hold at all times what it holds today for the time
  of a procedure.
- **Checking the signature of the image in the server**: the images are signed when they are published, and this would
  prove who built one. It needs a verifier of Sigstore and its trusted roots in the server. Worth doing apart.

## Amendment of 2026-12-26: the agents are updated too, each at a click

[ADR 0059](0059-update-each-agent-from-the-interface.md) adds the update of the agents, which this record left out. The
update of Pitrus still changes its own service alone: the agents keep their image, and the page of the version, the
overview and the **Agents** page then say which are behind.
