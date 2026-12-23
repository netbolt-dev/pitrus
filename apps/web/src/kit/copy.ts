// Copying a value to the clipboard, with the confirmation in place that the copy buttons of the kit show ("Copied")
// for two seconds. When the browser refuses the clipboard (a page without permission, an insecure origin), the
// value is selected on the screen and `refused` is set, for the component to say so next to its button.
import { nextTick, onBeforeUnmount, type Ref, ref } from "vue";

export interface Copy {
  copied: Ref<boolean>;
  refused: Ref<boolean>;
  copy: () => Promise<void>;
}

/** Copies `value()`; on a refusal, selects the text of `shown()`, the element that shows the value. */
export function useCopy(value: () => string, shown: () => Element | null | undefined, onCopied?: () => void): Copy {
  const copied = ref(false);
  const refused = ref(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function copy(): Promise<void> {
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(value());
    } catch {
      copied.value = false;
      refused.value = true;
      // A component may show the value only once the copy is refused (UiCopyValue, "button"): select it once drawn.
      await nextTick();
      const element = shown();
      if (element) {
        globalThis.getSelection()?.selectAllChildren(element);
      }
      return;
    }
    refused.value = false;
    copied.value = true;
    onCopied?.();
    timer = setTimeout(() => {
      copied.value = false;
    }, 2000);
  }

  onBeforeUnmount(() => {
    clearTimeout(timer);
  });
  return { copied, refused, copy };
}
