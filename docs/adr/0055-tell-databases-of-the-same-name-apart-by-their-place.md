# 0055. Tell databases of the same name apart by their place

- Status: accepted
- Date: 2026-12-24

## Context

A platform lets two databases of two projects have the same name, and offers the same default name to each: on Dokploy,
`database`. On the first installation outside the test servers, two protected databases were both named `database`.
The list of the databases to protect shows where each one is, its project and its environment. Nothing did once they
were protected: neither the list, nor the restore and its confirmation, nor the typed confirmations, nor the alerts. A
person could restore, deactivate or copy back the wrong one, and nothing on the screen would have told them.

The place was read from the platform at each gesture, and kept nowhere. The registry
([ADR 0027](0027-install-each-agent-from-the-interface-and-seal-its-signing-key.md)) kept the name, and the host name
the agent reaches the database by.

## Decision

- **The registry keeps the place of each protected database**, as the platform shows it, from the widest group to the
  narrowest, in a column that may be empty. The protection of a database writes it, and a repoint writes the original's
  for the restored database, which is next to it.
- **Each read of the platform follows it.** Whenever a session reads the platform (the list of its databases, the
  details a gesture reads, the check after a run), the places read replace those kept: a database protected before this
  decision gets its place, and one whose project was renamed, or that was moved, takes the new one. So does its name,
  which was kept as it was at the protection. A place the platform no longer gives stays as last read. No migration reads the platform: the interface holds no key when it starts.
- **It is a label, and no procedure relies on it.** This is the exception to the rule that a read writes nothing
  (architecture, section 6): a wrong place could mislead a person, not a plan, and following it leaves no line in the
  audit log. A database is still known to the platform by its reference alone.
- **Until the place is known, the host name stands in for it**: no other database has it, the platform shows it, and it
  is all manual mode knows. The list says so, and that opening the platform's key reads the places.
- **The screens show the place wherever a database is chosen or confirmed by its name**: the lists, the overview, the
  head of the restore and of each procedure, and every confirmation. In a sentence, the name is followed by the place
  only when another protected database has the same name.
- **The alerts of the interface say it too**: in the text of a chat message, cleaned as the name is, and in the JSON
  document, under `databasePlace`.

The name to type to confirm a destructive gesture stays the name alone: the place beside it is what tells which
database it is.

## Consequences

- The typed name does not tell two databases of the same name apart; the place, shown above the field, does.
- **An agent's own alerts still give the name and the identifier only.** An agent refuses to start on a setting it does
  not know, and an agent installed by an earlier version of Pitrus keeps its image: giving it the place would stop it.
  Its alerts carry the identifier of the database, which the screens do not show. An agent that accepts the place has to
  be released, and an installed agent updated, before the interface can send it.
- The place is written in the tool data, and in its backups, in clear, as the name is.

## Alternatives considered

- **Reading the place each time a screen opens**: it needs the platform's key, which the interface does not hold at the
  strict level, and on no phone without a gesture.
- **Showing the host name alone**: it is unique and always known, but a person knows their projects, not the names the
  platform generates.
- **Asking the person to name each database in Pitrus**: one more thing to type in a tool made to need few gestures, and
  a name nobody else uses. Changing its name on the platform, for whoever wants to, is
  [ADR 0056](0056-rename-a-database-on-the-platform.md).
- **Putting the place in the name kept by the registry**: the name is written in the index of each chain and typed to
  confirm; it would change with each project renamed.
