// What the summary of a restored database says of the settings it runs with (docs/adr/0033).

/** A setting the restore keeps off, as the restored database reads it. */
export interface KeptOff {
  readonly setting: string;
  readonly value: string;
}

/** The setting of the libraries a database loads at start-up, which the restore takes from the original. */
const LIBRARIES = "shared_preload_libraries";

/** The settings every restored database runs with, whatever the original sets: all but the libraries. */
export function settingsOfEveryCopy(keptOff: readonly KeptOff[]): KeptOff[] {
  return keptOff.filter((item) => item.setting !== LIBRARIES);
}

/**
 * The libraries the restored database loads: those of the original, less those the restore leaves out. None when it
 * loads none, the common case, which the summary does not mention: an original without any loses nothing.
 */
export function loadedLibraries(keptOff: readonly KeptOff[]): string[] {
  const item = keptOff.find((candidate) => candidate.setting === LIBRARIES);
  return (item?.value ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
}
