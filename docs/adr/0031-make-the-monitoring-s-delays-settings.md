# 0031. Make the monitoring's delays settings, bounded, at production's values by default

- Status: accepted
- Date: 2026-12-20

## Context

The trial of the monitoring on the test Dokploy (step S20, `pnpm --filter @pitrus/live monitoring`) waits for each
delay of ADR 0023 at its production value: twenty minutes of quiet, longer than the fifteen minutes before an agent
is silent, then five minutes before a failure alerts, ten of grace at start-up, fifteen before uploads count as late,
and the agent's state and the interface's rounds once a minute. It took more than an hour, and a failure late in it
made it start over. Step S27 asks for trials of 25 minutes at most, several at once, without weakening what they prove.

The restore trial (step S11, `restore`) waits too, at each minute it restores to, for the uploads of the current
segment and the parts of the indexes, once a minute each: it took 50 minutes beside another trial.

The delays are constants of the core, the agent and the server. The agent already takes shorter rhythms in its tests,
through an argument of `main` that only the tests pass (ADR 0017); a deployed agent, and the server, cannot.

## Decision

The delays a trial waits become settings, each with its production value when the setting is absent, and bounds that
no setting leaves. The core holds them (`packages/core/src/monitoring/delays.ts`): their variables, values and bounds,
the reading of an environment, which names a variable out of its bounds with the bounds and never its value, and the
writing of the variables, only where a value differs from production's.

| Variable                       | Read by | Production | Bounds         | What it is                                   |
| ------------------------------ | ------- | ---------- | -------------- | -------------------------------------------- |
| `PITRUS_DELAY_STATE_EVERY`     | agent   | 1 minute   | 5 s to 1 min   | its state and heartbeat                      |
| `PITRUS_DELAY_CURRENT_SEGMENT` | agent   | 1 minute   | 5 s to 1 min   | the uploads of the current segment           |
| `PITRUS_DELAY_INDEX_PART`      | agent   | 1 minute   | 5 s to 1 min   | the parts of an index (ADR 0008)             |
| `PITRUS_DELAY_FAILURE_ALERT`   | agent   | 5 minutes  | 30 s to 1 h    | how long a failure lasts before it alerts    |
| `PITRUS_DELAY_STARTUP_GRACE`   | agent   | 10 minutes | 30 s to 1 h    | the wait for a database at start-up          |
| `PITRUS_DELAY_UPLOAD_LAG`      | agent   | 15 minutes | 1 min to 1 day | the age of log not yet listed (`upload-lag`) |
| `PITRUS_DELAY_MONITOR_ROUND`   | server  | 1 minute   | 10 s to 1 min  | the interface's rounds                       |
| `PITRUS_DELAY_AGENT_SILENT`    | server  | 15 minutes | 2 min to 1 h   | an agent's state unchanged (`agent-silent`)  |
| `PITRUS_DELAY_UPLOAD_LAG`      | server  | 15 minutes | 1 min to 1 day | the lag its screens warn of (`upload-lag`)   |

- The bounds keep every alert: no delay is zero or unbounded, and the agent's state and the interface's rounds never
  come less often than production's minute, so that the shortest silence, two minutes, is longer than a state and a
  round together. Nor do the uploads of the current segment and the parts of the indexes, which the end of the
  restore window follows: a restore trial waits for them at each minute it restores to. Shorter, they cost more
  requests to the storage, which a trial of minutes can afford. A failure alerts after thirty seconds at the shortest,
  past a database's restart.
- The agent reads its delays with its settings, in a block of their own after the others (`delays` of its settings):
  a wrong one is one more of the settings' problems, and the agent exits with the code 2. They are optional variables
  of version 1 of the schema: an agent that does not know them ignores them, and an agent's settings, and its
  redeployments, stay as they were while the values are production's. The agents the product installs run with
  production's delays: the writer of their settings (step S16) writes none. The trials set those of the agents they
  deploy themselves, with the core's `delayVariables`, which writes only the values that differ from production's.
- The server reads its own from its environment; one out of its bounds stops it with the bounds named, as its other
  settings do. The lag past which its screens warn of log late is the agent's setting, the same variable, value and
  bounds (`INTERFACE_DELAYS.uploadLagWarning` is `AGENT_DELAYS.uploadLagWarning`): the screen and the agent's alert
  agree when the server and the agent are given the same value, and say the same at production's.
- What already follows a setting stays as it is: a full backup overdue after the shorter of a day and half the
  schedule (`PITRUS_FULL_BACKUP_EVERY`); the threshold of retained log stays 1 GiB (ADR 0017), and an alert repeats
  after six hours. A trial does not need them shorter.
- The production values stay proven by the unit tests of the core, the agent and the server, which keep them. The
  trials take the delays short: the monitoring trial sets them in the agent's settings and in its own rounds of the
  interface, and the integration tests of the agent pass theirs through the same variables.

## Consequences

- The monitoring trial lasts minutes per failure instead of a quarter of an hour, and the failures of the agent that
  need no platform are proven in Docker in a few minutes (`pnpm --filter @pitrus/agent test:integration`).
- A person can change a delay, within its bounds, by an environment variable; nothing in the interface shows them.
  A delay set short alerts sooner, and on failures that would have passed; one set long alerts later, an hour at
  most (a day for log not yet listed): the bounds keep both from silencing an alert.
- Each new delay a trial waits for needs its row in the table, its bounds, and a test of its production value.
- Only the tools of the trials write an agent's delays; the interface shows none and writes none. A delay changed by
  hand on an agent's service must be given to the server too for the lag of log, or its screens and the agent's alert
  differ.

## Alternatives considered

- Shorter delays for a build of the trials only, through a variable that unlocks any value: an agent built for the
  trials would not be the one released, and a forgotten variable in production would turn the alerts off.
- Delays without bounds: a zero or an hour too long silences an alert, without a word.
- Waiting for the production delays, with several trials at once to win back the time: a trial would still take more
  than an hour, and a late failure would still make it start over.
