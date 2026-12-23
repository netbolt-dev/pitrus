<script setup lang="ts">
// An address that leads to no page: said plainly, with the way back, and, signed in, the search that finds a database.
import { computed } from "vue";
import { useRouter } from "vue-router";

import { useTexts } from "../i18n/index.js";
import { UiButton, UiKbd, UiText, useCommandKeys } from "../kit/index.js";
import { state } from "../session.js";

const { t } = useTexts();
const router = useRouter();
const shortcut = useCommandKeys();
const signedIn = computed(() => state.session !== undefined);
</script>

<template>
  <section class="not-found" aria-labelledby="not-found-title">
    <p class="mono subtle small" aria-hidden="true">{{ 404 }}</p>
    <h1 id="not-found-title">{{ t("notFound.title") }}</h1>
    <p class="muted">{{ t("notFound.intro") }}</p>
    <UiButton class="not-found__back" @click="router.push({ name: 'overview' })">{{ t("notFound.back") }}</UiButton>
    <UiText v-if="signedIn" text="notFound.search" tag="p" class="small subtle">
      <template #shortcut><UiKbd :keys="shortcut" /></template>
    </UiText>
  </section>
</template>

<style scoped>
.not-found {
  display: flex;
  min-height: 60vh;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  text-align: center;
}

.not-found__back {
  margin: 12px 0 4px;
}
</style>
