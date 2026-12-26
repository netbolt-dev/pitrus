<script setup lang="ts">
// The frame of every page. Signed in, on a computer, the menu at the left with the account at its foot, and a bar at
// the top with where the page sits, the command palette, the language and the theme. On a phone (760 px wide or less),
// a bar with the page's title and a button that opens the menu over the whole screen, with the account, the language
// and the theme. Before signing in, a narrow column with the language and the theme at the top right; the first visit
// (docs/adr/0057) takes the same frame, wide, for its form and its plan.
import { computed, ref, watch } from "vue";
import { type RouteLocationRaw, useRoute, useRouter } from "vue-router";

import logo from "../../../docs/logo/pitrus-horizontal.svg";
import slice from "../../../docs/logo/pitrus.svg";
import type { Installation } from "./api.js";
import LanguageSelect from "./components/LanguageSelect.vue";
import ConfirmWindow from "./components/ConfirmWindow.vue";
import PassphraseDialog from "./components/PassphraseDialog.vue";
import { useTexts } from "./i18n/index.js";
import {
  type Command,
  type IconName,
  type NavLink,
  setTheme,
  theme,
  UiAvatar,
  UiBanner,
  UiBreadcrumbs,
  UiButton,
  UiCommandPalette,
  UiIcon,
  UiIconButton,
  UiKbd,
  UiNavDrawer,
  UiProvider,
  UiSegmented,
  UiThemeToggle,
  UiTooltip,
  useCommandKeys,
} from "./kit/index.js";
import { signOut, state } from "./session.js";
import { phoneTitleBelow, type SectionName, SECTIONS, sectionOf, trailBelow } from "./trail.js";

const { t, dateTime, locale } = useTexts();
const router = useRouter();
const route = useRoute();
const signedIn = computed(() => state.session !== undefined);
const accountName = computed(() => state.session?.account.name ?? "");
/** The pages of the first visit, which the router keeps until they are done, have no menu: none leads away from them. */
const framed = computed(() => signedIn.value && route.meta.visit !== true);
const palette = ref(false);
const menu = ref(false);
const shortcut = useCommandKeys();

/** The warning of an administrator whose account key no one has vouched for yet, by what they lack. */
const UNCONFIRMED = {
  no_key: "app.unconfirmedNoKey",
  new_key: "app.unconfirmedNewKey",
  replaced_key: "app.unconfirmedReplacedKey",
} as const satisfies Record<Installation["unconfirmedKeys"][number]["state"], string>;

interface Section {
  name: SectionName;
  icon: IconName;
}
/** The menu: one list. The security of one's account opens from the name at its foot, and on a phone after the rest. */
const SECTION_LIST: Section[] = [
  { name: "overview", icon: "home" },
  { name: "databases", icon: "database" },
  { name: "agents", icon: "agent" },
  { name: "audit-log", icon: "list" },
  { name: "administrators", icon: "users" },
  { name: "settings", icon: "settings" },
];
const SECURITY = { name: "security", icon: "key" } as const;
type Place = Section | typeof SECURITY;
const placeName = ({ name }: Place) => (name === "security" ? t("nav.security") : t(SECTIONS[name]));
/** On a phone, the menu in two groups: what is watched, then what is administered, with the security. */
const PHONE_GROUPS: Place[][] = [SECTION_LIST.slice(0, 4), [...SECTION_LIST.slice(4), SECURITY]];

/** The section of the page shown, which the menu marks. */
const section = computed(() => sectionOf(String(route.name)));
/** Whether the page is one of the security of the account: the name at the foot of the menu leads there. */
const onSecurity = computed(() => String(route.name).startsWith("security"));
/** The place the menu of a phone marks, where the security has its own link. */
const place = computed(() => (onSecurity.value ? "security" : section.value));
/** Where the page sits: its section, then what the page gives below it; the page itself last, not a link. */
const trail = computed<NavLink[]>(() => {
  const current = section.value;
  if (current === undefined) {
    return route.name === "not-found" ? [{ label: t("notFound.title") }] : [...trailBelow.value];
  }
  const head = { label: t(SECTIONS[current]) };
  return trailBelow.value.length === 0 ? [head] : [{ ...head, to: { name: current } }, ...trailBelow.value];
});
/** The title of the page on a phone: the one the page gives, or the last place of the trail. */
const phoneTitle = computed(() => phoneTitleBelow.value ?? trail.value.at(-1)?.label ?? t("app.name"));
/** On a phone, the way back from a page below its section: the place before it in the trail. */
const phoneBack = computed(() => (trailBelow.value.length === 0 ? undefined : trail.value.at(-2)));

const themeChoice = computed({
  get: () => theme.value,
  set: (value: string) => {
    setTheme(value === "light" ? "light" : "dark");
  },
});
const themes = computed(() => [
  { value: "dark", label: t("kit.themeDark") },
  { value: "light", label: t("kit.themeLight") },
]);

watch(
  () => route.fullPath,
  () => {
    menu.value = false;
  },
);

/** The warning of a development server that calls public hosts in clear (docs/adr/0034), on every page. */
const clearOutbound = computed(() => {
  const hosts = state.installation?.clearOutboundHosts ?? [];
  return hosts.length === 0
    ? undefined
    : t("app.clearOutbound", { hosts: new Intl.ListFormat(locale.value, { type: "conjunction" }).format(hosts) });
});

/** The newer version of Pitrus, told at the foot of the menu (docs/adr/0058): it waits, and stops nothing. */
const newer = computed(() => state.installation?.updateAvailable ?? undefined);

const go = (to: RouteLocationRaw) => () => {
  void router.push(to);
};
const commands = computed<Command[]>(() =>
  [...SECTION_LIST, SECURITY].map((entry) => ({
    id: entry.name,
    label: placeName(entry),
    group: t("nav.goTo"),
    run: go({ name: entry.name }),
  })),
);

/** Signing out also closes the keys a browser remembers (docs/adr/0054): at the simple level, the button says so. */
const leaveLabel = computed(() =>
  state.installation?.keyOpening.level === "simple" ? t("nav.lockAndSignOut") : t("nav.signOut"),
);

async function leave(): Promise<void> {
  menu.value = false;
  await signOut();
  await router.push({ name: "sign-in" });
}
</script>

<template>
  <UiProvider>
    <RouterView v-if="route.meta.gallery" />
    <template v-else>
      <a class="skip" href="#content">{{ t("app.skipToContent") }}</a>
      <div v-if="framed" class="shell">
        <aside class="shell__sidebar">
          <RouterLink class="shell__brand" :to="{ name: 'overview' }">
            <img :src="logo" :alt="t('app.name')" width="121" height="28" />
          </RouterLink>
          <nav :aria-label="t('nav.label')">
            <ul class="shell__links">
              <li v-for="entry in SECTION_LIST" :key="entry.name">
                <RouterLink
                  :class="['shell__link', { 'shell__link--current': section === entry.name }]"
                  :to="{ name: entry.name }"
                  :aria-current="section === entry.name ? 'page' : undefined"
                >
                  <UiIcon :name="entry.icon" />
                  {{ t(SECTIONS[entry.name]) }}
                </RouterLink>
              </li>
            </ul>
          </nav>
          <div class="shell__foot">
            <RouterLink v-if="newer" class="shell__update" :to="{ name: 'update' }" data-testid="update-notice">
              <UiIcon name="download" />
              <span class="shell__update-words">
                {{ t("update.available") }}
                <span class="shell__update-version">{{ newer }}</span>
              </span>
            </RouterLink>
            <div class="shell__who">
              <UiTooltip :text="t('nav.security')">
                <RouterLink
                  :class="['shell__me', { 'shell__me--current': onSecurity }]"
                  :to="{ name: 'security' }"
                  :aria-current="onSecurity ? 'page' : undefined"
                  data-testid="account-link"
                >
                  <UiAvatar :name="accountName" />
                  <span class="shell__name">{{ accountName }}</span>
                </RouterLink>
              </UiTooltip>
              <UiIconButton :label="leaveLabel" icon="signOut" size="sm" @click="leave" />
            </div>
          </div>
        </aside>
        <div class="shell__body">
          <header class="shell__top">
            <UiBreadcrumbs :links="trail" class="shell__trail" />
            <UiButton variant="ghost" size="sm" icon="search" class="shell__search" @click="palette = true">
              <span class="shell__search-label">{{ t("kit.search") }}</span>
              <UiKbd :keys="shortcut" />
            </UiButton>
            <LanguageSelect />
            <UiThemeToggle />
          </header>
          <header class="shell__phone">
            <RouterLink
              v-if="phoneBack?.to"
              :to="phoneBack.to"
              class="shell__phone-back"
              :aria-label="phoneBack.label"
              data-testid="phone-back"
            >
              <UiIcon name="chevronLeft" :size="20" />
            </RouterLink>
            <img v-else :src="slice" alt="" width="24" height="24" class="shell__slice" />
            <p class="shell__phone-title" aria-hidden="true">{{ phoneTitle }}</p>
            <UiNavDrawer v-model:open="menu" :label="t('nav.menu')" :close-label="t('nav.closeMenu')">
              <template #brand>
                <img :src="logo" :alt="t('app.name')" width="121" height="28" />
              </template>
              <nav class="drawer__nav" :aria-label="t('nav.label')">
                <ul v-for="(group, index) in PHONE_GROUPS" :key="index" class="drawer__links">
                  <li v-for="entry in group" :key="entry.name">
                    <RouterLink
                      :class="['drawer__link', { 'drawer__link--current': place === entry.name }]"
                      :to="{ name: entry.name }"
                      :aria-current="place === entry.name ? 'page' : undefined"
                    >
                      <UiIcon :name="entry.icon" :size="20" />
                      {{ placeName(entry) }}
                    </RouterLink>
                  </li>
                </ul>
              </nav>
              <div class="drawer__foot">
                <RouterLink v-if="newer" class="drawer__update" :to="{ name: 'update' }" data-testid="update-notice">
                  <UiIcon name="download" :size="20" />
                  {{ t("update.available") }}
                  <span class="shell__update-version">{{ newer }}</span>
                </RouterLink>
                <div class="drawer__who">
                  <UiAvatar :name="accountName" size="md" />
                  <span class="drawer__name">{{ accountName }}</span>
                  <UiButton icon="signOut" class="drawer__sign-out" @click="leave">{{ leaveLabel }}</UiButton>
                </div>
                <div class="drawer__tools">
                  <LanguageSelect wide />
                  <UiSegmented v-model="themeChoice" :label="t('kit.theme')" :options="themes" class="drawer__theme" />
                </div>
              </div>
            </UiNavDrawer>
          </header>
          <main id="content" class="shell__content">
            <div class="banners">
              <UiBanner v-if="clearOutbound" tone="err" data-testid="clear-outbound">{{ clearOutbound }}</UiBanner>
              <UiBanner v-if="state.installation?.historyUnprotected" data-testid="history-unprotected">
                {{ t("app.historyUnprotected") }}
                <template #action>
                  <RouterLink :to="{ name: 'settings', hash: '#retention' }">{{ t("app.historyAction") }}</RouterLink>
                </template>
              </UiBanner>
              <UiBanner
                v-for="unconfirmed in state.installation?.unconfirmedKeys ?? []"
                :key="unconfirmed.id"
                tone="err"
                data-testid="unconfirmed-key"
              >
                {{ t(UNCONFIRMED[unconfirmed.state], { name: unconfirmed.name, date: dateTime(unconfirmed.since) }) }}
                <template #action>
                  <RouterLink :to="{ name: 'administrators' }">{{ t("app.unconfirmedAction") }}</RouterLink>
                </template>
              </UiBanner>
            </div>
            <RouterView />
          </main>
        </div>
        <UiCommandPalette v-model:open="palette" :commands="commands" />
      </div>
      <div v-else class="column">
        <header class="column__top">
          <span class="column__brand">
            <img :src="logo" :alt="t('app.name')" width="121" height="28" />
          </span>
          <template v-if="signedIn">
            <span class="small subtle column__who">{{ t("nav.signedInAs", { name: accountName }) }}</span>
            <UiIconButton :label="leaveLabel" icon="signOut" size="sm" @click="leave" />
          </template>
          <LanguageSelect />
          <UiThemeToggle />
        </header>
        <main id="content" :class="['column__content', { 'column__content--wide': route.meta.visit }]">
          <RouterView />
        </main>
      </div>
      <ConfirmWindow />
      <PassphraseDialog />
    </template>
  </UiProvider>
</template>

<style scoped>
.shell {
  display: grid;
  grid-template-columns: 232px minmax(0, 1fr);
  min-height: 100vh;
}

.shell__sidebar {
  position: sticky;
  top: 0;
  display: flex;
  flex-direction: column;
  gap: 20px;
  height: 100vh;
  padding: 14px 10px 12px;
  border-right: 1px solid var(--line);
  background: var(--bg);
}

/* The horizontal logo of docs/logo, at 28 px high: 121 px wide, above the 120 px of its smallest size (ADR 0052). */
.shell__brand {
  display: flex;
  align-items: center;
  padding: 4px 10px;
  text-decoration: none;
}

.shell__links {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.shell__link {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 32px;
  padding: 0 10px;
  border-radius: var(--radius);
  color: var(--muted);
  font-size: 14px;
  text-decoration: none;
}

.shell__link:hover,
.shell__link--current {
  background: var(--hover);
  color: var(--text);
}

.shell__link--current {
  font-weight: 500;
}

.shell__link--current .ui-icon {
  color: var(--accent);
}

.shell__foot {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: auto;
}

.shell__update {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  color: var(--text);
  font-size: 13px;
  line-height: 18px;
  text-decoration: none;
}

.shell__update:hover {
  border-color: var(--line-strong);
  background: var(--hover);
  color: var(--text);
}

.shell__update .ui-icon,
.drawer__update .ui-icon {
  color: var(--accent);
}

.shell__update-words {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0 8px;
  min-width: 0;
}

.shell__update-version {
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.drawer__update {
  display: flex;
  align-items: center;
  gap: 14px;
  min-height: 48px;
  padding: 0 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  color: var(--text);
  font-size: 15px;
  text-decoration: none;
}

.drawer__update .shell__update-version {
  margin-left: auto;
}

.shell__who {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 10px 4px 0 2px;
  border-top: 1px solid var(--line);
}

.shell__me {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 10px;
  min-width: 0;
  height: 36px;
  padding: 0 8px;
  border-radius: var(--radius);
  color: var(--text);
  text-decoration: none;
}

.shell__me:hover,
.shell__me--current {
  background: var(--hover);
  color: var(--text);
}

.shell__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.shell__body {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.shell__top {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 52px;
  padding: 0 20px 0 40px;
  border-bottom: 1px solid var(--line);
}

.shell__trail {
  flex: 1;
  min-width: 0;
}

.shell__search {
  justify-content: flex-start;
  width: 220px;
  height: 30px;
  padding: 0 6px 0 10px;
  border: 1px solid var(--line);
  color: var(--subtle);
  font-weight: 400;
}

.shell__search:hover {
  border-color: var(--line-strong);
  background: transparent;
  color: var(--muted);
}

.shell__search-label {
  flex: 1;
  text-align: left;
}

.shell__phone {
  display: none;
}

.shell__content {
  width: 100%;
  max-width: 1120px;
  padding: 32px 40px 64px;
}

.drawer__nav {
  display: flex;
  flex-direction: column;
}

.drawer__links {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.drawer__links + .drawer__links {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

.drawer__link {
  display: flex;
  align-items: center;
  gap: 14px;
  height: 52px;
  padding: 0 12px;
  border-radius: 10px;
  color: var(--text);
  font-size: 17px;
  font-weight: 500;
  text-decoration: none;
}

.drawer__link .ui-icon {
  color: var(--muted);
}

.drawer__link:hover,
.drawer__link--current {
  background: var(--hover);
  color: var(--text);
}

.drawer__link--current {
  font-weight: 600;
}

.drawer__link--current .ui-icon {
  color: var(--accent);
}

.drawer__foot {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: auto;
  padding: 16px 8px 8px;
}

/* The words that sign out go under the name where they leave it no room, as in French at the simple level. */
.drawer__who {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}

.drawer__name {
  flex: 1 1 min-content;
  font-size: 15px;
  font-weight: 500;
}

.drawer__sign-out {
  min-height: 44px;
}

.drawer__theme :deep(.ui-segmented__item) {
  height: 38px;
  padding: 0 14px;
  font-size: 14px;
}

.drawer__tools {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

/*
 * 60 px high, as on the canvas: the logo's 28 px with the clear space ADR 0052 asks for; the tools at the right.
 */
.column__top {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 60px;
  padding: 0 24px;
}

.column__brand {
  display: flex;
  margin-right: auto;
}

.column__content {
  width: 100%;
  max-width: 488px;
  margin: 0 auto;
  padding: 72px 24px 96px;
}

.column__content--wide {
  max-width: 1240px;
  padding: 32px clamp(20px, 4vw, 48px) 80px;
}

.banners {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.banners:not(:empty) {
  margin-bottom: 24px;
}

/* A phone: no menu at the left, a bar with the title of the page and the button of the menu. */
@media (width <= 760px) {
  .shell {
    grid-template-columns: minmax(0, 1fr);
  }

  .shell__sidebar,
  .shell__top {
    display: none;
  }

  .shell__phone {
    position: sticky;
    top: 0;
    z-index: 20;
    display: flex;
    align-items: center;
    gap: 2px;
    height: 52px;
    padding: 0 6px 0 16px;
    border-bottom: 1px solid var(--line);
    background: var(--bg);
  }

  .shell__slice {
    flex: none;
    margin-right: 10px;
  }

  .shell__phone-back {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 44px;
    margin: 0 4px 0 -10px;
    border-radius: var(--radius);
    color: var(--text);
  }

  .shell__phone-back:hover {
    background: var(--hover);
  }

  /* The bar of the phone holds the way back: the head of a subject leaves out its own. */
  .shell__content :deep(.ui-subject-header__back) {
    display: none;
  }

  .shell__phone-title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    font-size: 17px;
    line-height: 22px;
    font-weight: 600;
    letter-spacing: -0.01em;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .shell__content {
    padding: 16px 16px 48px;
  }

  /* The bar of the phone shows the title of the page; its heading stays for assistive technologies. */
  .shell__content :deep(.ui-page-header__title) {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .column__top {
    padding: 0 12px 0 16px;
  }

  .column__who {
    display: none;
  }

  .column__content {
    padding: 32px 16px 64px;
  }

  .column__content--wide {
    padding: 20px 16px 64px;
  }
}
</style>
