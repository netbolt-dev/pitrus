// The place of the backups as its form holds it: the storage without what its sections apart decide (who deletes old
// backups) and without its secret, which no form keeps.
import type { StorageSettings } from "../../api.js";

export type StoragePlace = Omit<StorageSettings, "retention" | "keepDays">;

/** The place saved, or the usual values of a self-hosted service. */
export function storagePlace(saved: StorageSettings | null): StoragePlace {
  return {
    endpoint: saved?.endpoint ?? "",
    region: saved?.region ?? "us-east-1",
    bucket: saved?.bucket ?? "",
    prefix: saved?.prefix ?? "pitrus",
    pathStyle: saved?.pathStyle ?? true,
    accessKeyId: saved?.accessKeyId ?? "",
  };
}
