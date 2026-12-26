// Where the page sits, which the frame shows at the top of every page (a breadcrumb), and as the title of the page on
// a phone. The frame knows the section of each page from its route; a page below its section (a database to protect,
// a procedure) gives the rest by useTrail, which the frame shows after the section.
import { computed, getCurrentInstance, onBeforeUnmount, shallowRef, watchEffect } from "vue";

import type { MessageKey } from "./i18n/index.js";
import type { NavLink } from "./kit/index.js";

/** The sections of the menu, by the name of their route. */
export const SECTIONS = {
  overview: "nav.overview",
  databases: "nav.databases",
  agents: "nav.agents",
  "audit-log": "nav.auditLog",
  administrators: "nav.administrators",
  settings: "nav.settings",
} as const satisfies Record<string, MessageKey>;
export type SectionName = keyof typeof SECTIONS;

/** The section of each page below one, by the name of its route. */
const PARENTS: Record<string, SectionName> = {
  protect: "databases",
  "protect-manual": "databases",
  "restore-database": "databases",
  procedure: "databases",
  security: "settings",
  "security-ways": "settings",
  "security-add": "settings",
  "security-password": "settings",
  "security-totp": "settings",
  update: "settings",
};

function isSection(route: string): route is SectionName {
  return Object.hasOwn(SECTIONS, route);
}

/** The section a page belongs to, by the name of its route; none for a page outside the menu. */
export function sectionOf(route: string): SectionName | undefined {
  return isSection(route) ? route : Object.hasOwn(PARENTS, route) ? PARENTS[route] : undefined;
}

const below = shallowRef<NavLink[]>([]);
const phone = shallowRef<string | undefined>();
let owner: object | undefined;

/** The links after the section, the last the page itself, as the page itself names them. */
export const trailBelow = computed(() => below.value);
/** The title the page gives the bar of a phone, when the last link of its trail says too little alone. */
export const phoneTitleBelow = computed(() => phone.value);

/**
 * Gives the frame the place of this page below its section, while it is shown; and, with `phoneTitle`, its title on a
 * phone ("Restore boutique" where the trail ends with "Restore").
 */
export function useTrail(links: () => NavLink[], phoneTitle?: () => string): void {
  const me = getCurrentInstance() ?? {};
  owner = me;
  const stop = watchEffect(() => {
    if (owner === me) {
      below.value = links();
      phone.value = phoneTitle?.();
    }
  });
  onBeforeUnmount(() => {
    stop();
    if (owner === me) {
      owner = undefined;
      below.value = [];
      phone.value = undefined;
    }
  });
}
