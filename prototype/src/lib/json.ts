// Dokploy's responses are untyped: these helpers narrow them where they are read.

export type Json = Record<string, unknown>;

export const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export const records = (value: unknown): Json[] => asArray(value).filter(isRecord);

export function field(value: unknown, name: string): string {
  if (!isRecord(value) || typeof value[name] !== "string") {
    throw new Error(`Expected a string field "${name}" in the Dokploy response`);
  }
  return value[name];
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
