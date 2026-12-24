import { z } from "zod";

const HOUR = 60 * 60 * 1000;

/** How long a browser remembers the keys at the simple level, from the sign-in, whatever its activity. */
export const KEY_OPENING_LIFETIMES = {
  one_hour: HOUR,
  eight_hours: 8 * HOUR,
  one_day: 24 * HOUR,
  /** Until the person signs out, and thirty days at most. */
  until_sign_out: 30 * 24 * HOUR,
} as const;

export type KeyOpeningDuration = keyof typeof KEY_OPENING_LIFETIMES;

/**
 * How often Pitrus asks for the keys (docs/adr/0054). `strict`: at each gesture. `simple`: at the sign-in, which opens
 * them in the browser; the browser then remembers them for the duration chosen.
 */
export const keyOpening = z.discriminatedUnion("level", [
  z.strictObject({ level: z.literal("strict") }),
  z.strictObject({
    level: z.literal("simple"),
    duration: z.enum(Object.keys(KEY_OPENING_LIFETIMES) as [KeyOpeningDuration, ...KeyOpeningDuration[]]),
  }),
]);
export type KeyOpening = z.infer<typeof keyOpening>;
