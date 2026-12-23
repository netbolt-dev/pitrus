// The props of an object whose value is set: what a Reka UI primitive is given, since the types of the interface
// refuse an optional prop passed as undefined (exactOptionalPropertyTypes).
export function defined<T extends Record<string, unknown>>(values: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}
