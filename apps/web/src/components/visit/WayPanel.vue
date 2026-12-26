<script setup lang="ts">
// What the chosen way to sign in is worth (docs/adr/0057), beside the choice: how strong it is, what each sign-in asks,
// what it does against someone who goes after the account, and what losing a phone changes.
import { useTexts } from "../../i18n/index.js";
import { UiLevel } from "../../kit/index.js";
import { type WayIn, WAYS } from "./ways.js";

defineProps<{ way: WayIn; guest?: boolean }>();
const { t } = useTexts();
</script>

<template>
  <div class="way" data-testid="way-panel">
    <h2 class="way__title">{{ t("visit.account.with", { way: t(WAYS[way].name) }) }}</h2>
    <UiLevel :label="t('visit.account.protection')" :word="t(WAYS[way].strength)" :level="WAYS[way].level" />
    <dl class="way__facts">
      <div>
        <dt>{{ t("visit.account.each") }}</dt>
        <dd>{{ t(WAYS[way].each) }}</dd>
      </div>
      <div>
        <dt>{{ t("visit.account.attacked") }}</dt>
        <dd>{{ t(WAYS[way].attacked) }}</dd>
      </div>
      <div>
        <dt>{{ t("visit.account.lost") }}</dt>
        <dd>{{ t(WAYS[way].lost[guest ? 1 : 0]) }}</dd>
      </div>
    </dl>
  </div>
</template>

<style scoped>
.way {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px;
  border-radius: 8px;
  background: var(--raised);
}

.way__title {
  font-size: 15px;
  line-height: 22px;
}

.way__facts {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 0;
  font-size: 14px;
  line-height: 21px;
}

.way__facts dt {
  font-weight: 500;
}

.way__facts dd {
  margin: 0;
  color: var(--muted);
}
</style>
