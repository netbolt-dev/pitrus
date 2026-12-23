// What the contract needs from the engine, for the official PostgreSQL image: settings it accepts at start-up, a file
// to mount, and the tasks that fill a data volume and check a copy started on it. Shared by the offline and the live
// tests; reads nothing and reaches nothing.

import type { DatabaseDetails, DatabaseFile, JobTask, RenderedSettings } from "@pitrus/core";

/** Settings PostgreSQL accepts at start-up, rendered as arguments, and a file to mount. */
export const CONTRACT_SETTINGS: RenderedSettings = { channel: "arguments", arguments: ["-c", "pitrus.contract=on"] };
export const CONTRACT_FILE: DatabaseFile = { path: "/etc/pitrus-contract/contract.conf", content: "pitrus contract" };

/**
 * The task that fills a data volume before the database's first start: a cluster made by `initdb` for the main user,
 * which accepts connections from the network without a password, and carries a mark in its settings.
 */
export function fillTask(dataPath: string, mainUser: string, mark: string): JobTask {
  return {
    name: "seed",
    image: "database",
    script: [
      "set -e",
      `D='${dataPath}'`,
      'chown postgres:postgres "$D"',
      'chmod 700 "$D"',
      `gosu postgres initdb -D "$D" --username='${mainUser}' --auth=trust > /dev/null`,
      `echo 'host all all all trust' >> "$D/pg_hba.conf"`,
      `echo "pitrus.contract_mark = '${mark}'" >> "$D/postgresql.auto.conf"`,
    ].join("\n"),
    variables: [],
    dataVolumePath: dataPath,
    network: false,
    after: [],
  };
}

/** The task that exits with 0 only if a started copy runs on what `fillTask` left. */
export function verifyTask(copy: DatabaseDetails, mark: string): JobTask {
  const target = `-h '${copy.host}' -p ${String(copy.port)}`;
  return {
    name: "check",
    image: "database",
    script: [
      `for i in $(seq 1 60); do pg_isready ${target} -q && break; sleep 2; done`,
      `test "$(psql ${target} -U '${copy.mainUser}' -d postgres -tAc 'SHOW pitrus.contract_mark')" = '${mark}'`,
    ].join("\n"),
    variables: [],
    network: true,
    after: [],
  };
}
