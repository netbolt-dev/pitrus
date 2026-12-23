// Dokploy's responses are untyped (its openapi.json describes no response): these helpers narrow them where they
// are read, and fail with the name of the field rather than with its value.

export type Json = Readonly<Record<string, unknown>>;

export function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The records of a list, or none if it is not a list. */
export function records(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/** A record, or an error naming what was expected. */
export function record(value: unknown, what: string): Json {
  if (!isRecord(value)) {
    throw new Error(`Dokploy returned no ${what}.`);
  }
  return value;
}

/** A string field that must be there. */
export function text(value: Json, name: string): string {
  const field = value[name];
  if (typeof field !== "string") {
    throw new Error(`Dokploy returned no text field "${name}".`);
  }
  return field;
}

/** A string field that may be missing or null. */
export function optionalText(value: Json, name: string): string | undefined {
  const field = value[name];
  return typeof field === "string" ? field : undefined;
}

/** A list of strings, or none. */
export function texts(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}
