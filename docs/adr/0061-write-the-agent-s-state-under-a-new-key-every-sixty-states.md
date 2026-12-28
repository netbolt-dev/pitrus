# 0061. Write the agent's state under a new key every sixty states

- Status: accepted
- Date: 2026-12-28

## Context

An agent writes its state every minute ([ADR 0008](0008-repository-format.md)), always over the same object,
`<agent>/state`. It is the only object the agent writes over: every other one is written once.

On 2026-12-28, the agent of an installation in production went silent for the interface, while its backups and its log
went on: from 02:35 UTC, the storage refused every write of its state with `HTTP 400`, code `BadRequest`. The bucket,
at Scaleway, keeps versions, and the object had about 5 000 of them after three and a half days, one a minute.
Scaleway documents 1 000 versions per object at most, with no guarantee past it. The agent kept only the code of the
refusal, not the message of the provider: the adapter of the storage repeats nothing else of the error document
(ADR 0018).

What made the object grow without end, as verified in the code:

- The rules Pitrus guides for the bucket ([ADR 0035](0035-protect-the-history-with-keys-checked-and-rules-guided.md))
  select objects by their place tag, and none selects the state: its versions no longer current are never deleted.
- With lifecycle rules, the keys only write: the agent cannot delete a version, and never counts on doing so.
- With object lock, which ADR 0035 recommends to keep what a stolen key writes over for longer, every version is kept
  for the lock's duration, whatever the rules: 43 200 versions of the state for a default lock of 30 days.
- A rule that deletes the versions no longer current after one day, the shortest S3 allows, still keeps up to about
  2 900 of them: a version becomes eligible a day after it is replaced, and the bucket deletes it at the first midnight
  in UTC after that.

So the number of versions of one object must stay bounded by the agent itself, whatever the bucket's rules, its lock and
the rights of the key. The readers of the state, for their part, read it often: the monitoring each minute, through the
verification, which lists the whole repository anyway; a procedure that waits on its agent, each time its page asks;
the agent itself, once at its start.

## Decision

**The agent writes its state under a new key every sixty states.** State number _s_ (its `sequence`) is stored under
`<agent>/states/<n>`, where _n_ is _s_ divided by 60, rounded down, written with ten digits, as the parts of an index:

```text
<agent>/states/<n>                                  states 60n to 60n + 59 of the agent, each over the one before
```

- **A key receives at most sixty writes**: at one state a minute, one key an hour. Each write takes a new sequence,
  even when the one before failed, so no key holds more than sixty versions, whatever the rules, the lock and the key.
- **A state is bound to its key.** The reader refuses, as `invalid-document`, a state whose sequence is not one of its
  key, as it refuses an index part whose number is not its key's: a state copied under a later key, to hide the newest
  one, is refused.
- **The newest state is the one of the highest key that verifies.** The reader lists the agent's folder from
  `<agent>/state`, which gives the keys of both layouts in one listing, reads the highest key, and goes down to the next
  one when it is refused, reporting each refusal; after three refusals, it gives up. The verification hands it the keys
  of the listing it already holds, and reads nothing more than before but the state. One function of the core,
  `findAgentState`, reads the state for every reader: the verification, the waits of the procedures, the agent at its
  start, the development tools.
- **The key of the first layout stays readable.** An agent of an earlier version wrote `<agent>/state`; the reader also
  reads that key when the listing holds it, and the state with the higher sequence wins. The agent of this version reads
  it at its start to continue the sequence, and never writes it again. So an agent updated to this version continues
  the numbers of the former one, and an agent taken back to the former version (ADR 0059) is seen again at once, since
  it continues the same numbers on its volume. `states` joins the names a database identifier cannot take; Pitrus
  gives them the form `db-…`, which never was one.
- **What becomes of the keys superseded**, by the choice of deletion:
  - **Lifecycle rules**: the guide adds a rule, `pitrus-state`, on the place tag `state`, which expires the current
    versions after the same days as the backups, and those no longer current after seven days, as the other rules. The
    newest key of an agent that writes is less than a minute old: the rule only ever takes keys superseded, or the last
    state of an agent silent for as long as its backups are kept. The review no longer refuses a rule on the states,
    and reports them among the places no rule expires when none does. The state of the first layout, tagged too,
    expires by the same rule once the agent no longer writes it.
  - **Pitrus deletes**: the agent deletes the keys of its states before the one before the current one, and the key
    of the first layout, once it has written a state under a new key, as it deletes the stale uploads of the current
    segment ([ADR 0017](0017-run-the-agent-as-one-worker-per-database.md)). A key that cannot delete makes it stop
    trying until it starts again.
  - **Nothing is deleted**: the folder gains a key an hour, about 8 800 a year, which a reader lists in nine requests.
- **The agent keeps the provider's message in its log.** The adapter of the storage reads the `Message` of an error
  document, cut to 200 characters, without control characters, the identifier and the secret of its own key replaced,
  and the values of the signature parameters of S3 removed (`X-Amz-Signature`, `X-Amz-Credential`, `Signature`,
  `AWSAccessKeyId`). It keeps it beside the error (`providerMessage`), never in the error's message, which other
  programs show; the agent's log adds it to the error of each line, which the log also scrubs of every secret the agent
  knows, as before. No alert carries it.

## Consequences

- The writes of the state never stop on a limit of versions per object, without a rule or a right from the person.
- The format of the documents does not change, nor its version: the state is the same document, under another key. An
  interface of an earlier version does not find the states of an agent of this version, and shows it silent. The
  interface is updated before its agents (ADR 0059), so this happens only when Pitrus is taken back to an earlier
  version after its agents were updated: they stay silent for it until they are taken back too.
- A wait of a procedure lists the agent's folder of states instead of reading one key: one request while that folder
  holds fewer than 1 000 keys, which the rule `pitrus-state` keeps it to with the default kept duration (38 days, 912
  keys).
- The bucket holds sixty times fewer versions of the state than objects of a key written once each would be, and no
  more versions than before: about 1 400 a day, deleted by the rule after seven days.
- An installation that set the rules of an earlier guide sees the states among the places no rule expires, until it
  adds `pitrus-state`. Nothing fails meanwhile: the folder grows by a key an hour, and its versions stay.
- The older keys of the states are left out of the verification: they are not reported as unlisted, nor read. A state
  that does not verify is reported only when the reader reaches it, the newest first.
- The unblocking done by hand on the installation of 2026-12-28, the old versions of `<agent>/state` deleted and a
  rule on its versions, is no longer needed once its agent runs this version.

## Alternatives considered

- **A rule of the bucket that deletes the versions no longer current of the state.** It keeps the old key, but it
  depends on a setting outside Pitrus, which a person may not make, and whose absence the agent sees only by failing;
  it keeps up to 2 900 versions at the shortest delay S3 allows, above the limit Scaleway documents; it needs the
  place tags, which only the lifecycle rules ask for; and with object lock, no rule deletes a version before its lock
  ends.
- **Writing the state less often when nothing changes.** The state changes each minute with the uploads of an active
  database, and a state that stops changing is how the interface sees a silent agent: the versions would grow more
  slowly, never stop growing.
- **A new key at each state, never written over**, as every other object. Versions would never exceed one, but the
  folder would gain 1 440 keys a day: 55 000 under the default rule, listed in 55 requests at each wait of a
  procedure, unless the port of the storage learned to list from a key, which some providers may not do. Sixty states
  per key keep the versions far from any limit with sixty times fewer keys.
- **A key per hour of the agent's clock**, which a reader would find from its own clock without a listing. The key
  would follow the agent's clock, which the format never trusts (ADR 0008): a clock ahead by an hour would hide the
  newest state, and a clock once set years ahead would leave a key above every other for as long as it is kept. The
  sequence only grows, and survives a restart.
- **Rotating among a fixed set of keys.** Each key would still gain versions without end, more slowly, and the newest
  state would no longer be the highest key.
- **The agent deleting the old versions of its state.** A key that only writes cannot, and with object lock nothing
  can before the lock ends.
- **More states per key**, 600 for instance, ten hours each. Ten times fewer keys, but 600 versions per key, near the
  limit that failed; sixty leaves a margin for a provider that sets one lower.
