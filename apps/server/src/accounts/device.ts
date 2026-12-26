// The kind of device a passkey was made on (docs/adr/0057), so that its owner tells their passkeys apart: a word among
// a few, read once from what the browser says of itself. Nothing else of it is kept.

/** The words, which the tool data keeps and the interface translates. */
export const DEVICES = ["iphone", "ipad", "android", "mac", "windows", "chromebook", "linux"] as const;
export type Device = (typeof DEVICES)[number];

/** In this order: Android says Linux too, and an iPhone says Mac OS X. An iPad may pass for a Mac. */
const MARKS: readonly (readonly [string, Device])[] = [
  ["iPhone", "iphone"],
  ["iPad", "ipad"],
  ["Android", "android"],
  ["CrOS", "chromebook"],
  ["Macintosh", "mac"],
  ["Windows", "windows"],
  ["Linux", "linux"],
];

/** The device named by the User-Agent header; undefined when it names none of those known. */
export function deviceOf(userAgent: string | undefined): Device | undefined {
  return MARKS.find(([mark]) => userAgent?.includes(mark) === true)?.[1];
}
