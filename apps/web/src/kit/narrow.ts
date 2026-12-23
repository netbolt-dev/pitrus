// Whether the screen is a phone's: 760 px wide or less, the width at which the frame (App.vue) and UiSection change
// their layout. A screen that has a layout of its own for a phone (the list of the databases, the choice of a minute)
// chooses it by this, rather than hiding one of two layouts with a style, which would leave both to assistive
// technologies and to the tests.
import { onScopeDispose, readonly, ref, type Ref } from "vue";

const QUERY = "(width <= 760px)";

/** Whether the screen is 760 px wide or less, kept up to date as the window changes. */
export function useNarrow(): Readonly<Ref<boolean>> {
  const query = matchMedia(QUERY);
  const narrow = ref(query.matches);
  const follow = (event: MediaQueryListEvent) => {
    narrow.value = event.matches;
  };
  query.addEventListener("change", follow);
  onScopeDispose(() => {
    query.removeEventListener("change", follow);
  });
  return readonly(narrow);
}
