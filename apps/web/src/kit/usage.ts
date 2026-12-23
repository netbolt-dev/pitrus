// The rules of use that a component can check by itself: in development only, a warning in the console when a screen
// gives it more options than its rule allows. A message for the developer, never shown on a screen.
import { watchEffect } from "vue";

/** Warns, in development, while `count()` is above `limit`, naming the component to use instead. */
export function warnOverLimit(component: string, count: () => number, limit: number, instead: string): void {
  if (!import.meta.env.DEV) {
    return;
  }
  watchEffect(() => {
    if (count() > limit) {
      console.warn(`${component}: ${String(count())} options, above ${String(limit)}. Use ${instead} (src/kit).`);
    }
  });
}
