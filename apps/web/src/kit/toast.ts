// Toast. Rule: only to confirm a gesture just made, when nothing on the page shows it. Never for an error, never as
// the only way to an action. One at a time, at the bottom right. Patterns: Primer, Red Hat, Elastic EUI.
import { createToastManager } from "reka-ui";

export const toastManager = createToastManager();

/** Confirms a gesture just made: the toast before it, if any, goes away. */
export function confirmWithToast(message: string): void {
  toastManager.close();
  toastManager.add({ title: message, duration: 5000 });
}
