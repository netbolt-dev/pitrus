<script setup lang="ts">
// The examples of the choice lists of the kit.
import { computed, ref } from "vue";

import {
  useCommandKeys,
  type AppliedFilter,
  type ChoiceOption,
  type Command,
  confirmWithToast,
  type MenuAction,
  UiButton,
  UiCombobox,
  UiCommandPalette,
  UiFilters,
  UiKbd,
  UiLanguageMenu,
  UiMenu,
  UiSelect,
} from "../kit/index.js";
import { LOCALES, useTexts } from "../i18n/index.js";
import type { PageId } from "./pages.js";
import { useGalleryTexts } from "./texts.js";

defineProps<{ page: PageId }>();
const { t } = useGalleryTexts();
const interfaceTexts = useTexts();
const languages = computed<ChoiceOption[]>(() =>
  LOCALES.map((locale) => ({ value: locale, label: interfaceTexts.t(`language.${locale}`), lang: locale })),
);
const shownLanguage = ref<string>("fr");

const REGIONS = [
  "af-south",
  "ap-east",
  "ap-northeast",
  "ap-south",
  "ap-southeast",
  "ca-central",
  "eu-central",
  "eu-north",
  "eu-south",
  "eu-west",
  "sa-east",
  "us-east",
  "us-west",
];
const DATABASES = [
  "analytics",
  "auth",
  "billing",
  "catalog",
  "events",
  "inventory",
  "invoices",
  "ledger",
  "notifications",
  "orders-prod",
  "orders-staging",
  "payments",
  "reports",
  "search",
  "sessions",
];
const shortcut = useCommandKeys();
const DATABASE = "orders-prod";

const regions: ChoiceOption[] = REGIONS.map((region) => ({ value: region, label: region }));
const databases: ChoiceOption[] = DATABASES.map((database) => ({ value: database, label: database }));

const region = ref<string | undefined>("eu-west");
// As a filter: the first option, "All", filters nothing. Its value is never empty: Reka UI keeps "" for no choice.
const filterRegions = computed<ChoiceOption[]>(() => [{ value: "all", label: t("demo.all") }, ...regions]);
const filtered = ref<string | undefined>("all");
const database = ref<string | string[] | undefined>(undefined);
const chosen = ref<string | string[] | undefined>(["billing", "orders-prod"]);
const palette = ref(false);

const said = (label: string) => () => {
  confirmWithToast(label);
};
const actions = computed<MenuAction[]>(() => [
  { label: t("demo.rename"), select: said(t("demo.rename")) },
  { label: t("demo.edit"), select: said(t("demo.edit")), icon: "settings" },
  { label: t("demo.restoreAction"), select: said(t("demo.restoreAction")), icon: "restore", confirms: true },
  { label: t("demo.deactivate"), select: said(t("demo.deactivate")), confirms: true },
  { label: t("demo.delete"), select: said(t("demo.delete")), danger: true, confirms: true },
]);

const gestures = computed<MenuAction[]>(() => [
  {
    label: t("demo.copyBackAction", { name: DATABASE }),
    description: t("demo.copyBackText"),
    select: said(t("demo.copyBackAction", { name: DATABASE })),
    confirms: true,
  },
  {
    label: t("demo.repointAction"),
    description: t("demo.repointText"),
    select: said(t("demo.repointAction")),
    confirms: true,
  },
]);

const filters = ref<AppliedFilter[]>([]);
function resetFilters(): void {
  filters.value = [
    { key: "who", label: t("demo.who"), value: "Ada, Grace" },
    { key: "what", label: t("demo.what"), value: t("demo.restoreAction") },
  ];
}
resetFilters();
const addFilter = computed<MenuAction[]>(() => [
  { label: t("demo.who"), select: resetFilters },
  { label: t("demo.what"), select: resetFilters },
]);

const commands = computed<Command[]>(() => [
  ...DATABASES.slice(0, 6).map((name) => ({
    id: `database-${name}`,
    label: name,
    group: t("demo.databases"),
    run: said(name),
  })),
  { id: "overview", label: t("demo.overview"), group: t("demo.pages"), run: said(t("demo.overview")) },
  { id: "settings", label: t("demo.settings"), group: t("demo.pages"), run: said(t("demo.settings")) },
  { id: "audit-log", label: t("demo.auditLog"), group: t("demo.pages"), run: said(t("demo.auditLog")) },
]);
</script>

<template>
  <div class="demo">
    <template v-if="page === 'select'">
      <UiSelect v-model="region" :label="t('demo.region')" :hint="t('demo.regionHint')" :options="regions" />
      <UiSelect v-model="region" :label="t('demo.region')" :options="regions" hide-label size="sm" />
      <div class="demo-row">
        <UiSelect v-model="filtered" :label="t('demo.region')" :options="filterRegions" filter filter-default="all" />
        <UiSelect v-model="region" :label="t('demo.region')" :options="filterRegions" filter filter-default="all" />
      </div>
    </template>

    <template v-else-if="page === 'combobox'">
      <UiCombobox
        v-model="database"
        :label="t('demo.database')"
        :options="databases"
        :placeholder="t('demo.chooseDatabase')"
      />
      <UiCombobox
        v-model="chosen"
        :label="t('demo.databases')"
        :options="databases"
        :none-label="t('demo.allDatabases')"
        multiple
      />
    </template>

    <div v-else-if="page === 'menu'" class="demo-row">
      <UiMenu :label="t('demo.actions', { name: DATABASE })" :items="actions" />
      <UiMenu :label="t('demo.actions', { name: DATABASE })" :items="actions" align="start">
        <UiButton size="sm" icon="chevronDown">{{ t("demo.more") }}</UiButton>
      </UiMenu>
      <UiMenu :label="t('demo.actions', { name: DATABASE })" :items="gestures" align="start">
        <UiButton size="sm" icon="chevronDown">{{ t("demo.useRestored") }}</UiButton>
      </UiMenu>
    </div>

    <div v-else-if="page === 'languageMenu'" class="demo-row">
      <UiLanguageMenu v-model="shownLanguage" :label="t('language')" :options="languages" />
      <UiLanguageMenu v-model="shownLanguage" :label="t('language')" :options="languages" wide />
    </div>

    <UiFilters
      v-else-if="page === 'filters'"
      :label="t('demo.filter')"
      :filters="filters"
      @remove="(key) => (filters = filters.filter((filter) => filter.key !== key))"
    >
      <UiMenu :label="t('demo.addFilter')" :items="addFilter" align="start">
        <UiButton size="sm" variant="ghost" icon="plus">{{ t("demo.addFilter") }}</UiButton>
      </UiMenu>
    </UiFilters>

    <div v-else-if="page === 'commandPalette'" class="demo-row">
      <UiButton icon="search" @click="palette = true">{{ t("demo.openPalette") }}</UiButton>
      <UiKbd :keys="shortcut" />
      <UiCommandPalette v-model:open="palette" :commands="commands" :recent="['settings', 'database-billing']" />
    </div>
  </div>
</template>
