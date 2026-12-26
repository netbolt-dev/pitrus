<script setup lang="ts">
// "Compare the three" (docs/adr/0057): beside a choice between the ways to sign in, a window that helps to make it. Two
// questions lead to one of them; a table then says what each one stops. It opens over the form, which keeps what was
// typed.
import { computed, ref } from "vue";

import { useTexts } from "../../i18n/index.js";
import type { MessageKey } from "../../i18n/messages.js";
import { type TableColumn, UiButton, UiDialog, UiTable, UiTag } from "../../kit/index.js";
import { WAY_ORDER, type WayIn, WAYS } from "./ways.js";

const { t } = useTexts();
const open = ref(false);

interface Branch {
  readonly answer: MessageKey;
  /** Where the answer leads: a way in and what it is worth there, or the next question. */
  readonly way?: WayIn;
  readonly word: MessageKey;
}
const QUESTIONS: readonly { readonly question: MessageKey; readonly branches: readonly Branch[] }[] = [
  {
    question: "compare.reachable",
    branches: [
      { answer: "compare.no", way: "password", word: "compare.mayDo" },
      { answer: "compare.yes", word: "compare.nextQuestion" },
    ],
  },
  {
    question: "compare.device",
    branches: [
      { answer: "compare.no", way: "totp", word: "compare.strongEnough" },
      { answer: "compare.yes", way: "passkey", word: "compare.ourAdvice" },
    ],
  },
];

type Row = Readonly<Record<"event" | WayIn, MessageKey>>;
const ROWS: readonly Row[] = [
  {
    event: "compare.stolen",
    passkey: "compare.stolenPasskey",
    totp: "compare.stolenTotp",
    password: "compare.stolenPassword",
  },
  { event: "compare.fake", passkey: "compare.fakePasskey", totp: "compare.fakeTotp", password: "compare.fakePassword" },
  {
    event: "compare.disk",
    passkey: "compare.diskPasskey",
    totp: "compare.diskPassword",
    password: "compare.diskPassword",
  },
  {
    event: "compare.phone",
    passkey: "compare.phonePasskey",
    totp: "compare.phoneTotp",
    password: "compare.phonePassword",
  },
  {
    event: "compare.needs",
    passkey: "compare.needsPasskey",
    totp: "compare.needsTotp",
    password: "compare.needsPassword",
  },
];
const columns = computed<TableColumn[]>(() => [
  { key: "event", label: t("compare.event") },
  ...WAY_ORDER.map((way) => ({ key: way, label: t(WAYS[way].name) })),
]);
</script>

<template>
  <UiDialog v-model:open="open" wide :title="t('compare.title')" :description="t('compare.lead')">
    <template #trigger>
      <UiButton variant="ghost" size="sm">{{ t("compare.open") }}</UiButton>
    </template>
    <div class="compare" data-testid="compare-ways">
      <ol class="compare__questions">
        <li v-for="{ question, branches } in QUESTIONS" :key="question" class="compare__question">
          <h3 class="compare__ask">{{ t(question) }}</h3>
          <dl class="compare__branches">
            <div v-for="{ answer, way, word } in branches" :key="answer" class="compare__branch">
              <dt>{{ t(answer) }}</dt>
              <dd>
                <template v-if="way">
                  <strong>{{ t(WAYS[way].name) }}</strong>
                  <UiTag words>{{ t(word) }}</UiTag>
                </template>
                <span v-else class="muted">{{ t(word) }}</span>
              </dd>
            </div>
          </dl>
        </li>
      </ol>
      <h3 class="compare__title">{{ t("compare.stops") }}</h3>
      <UiTable stacked :caption="t('compare.stops')" :columns="columns" :rows="[...ROWS]" :row-key="(row) => row.event">
        <template #cell-event="{ row }">
          <strong>{{ t(row.event) }}</strong>
        </template>
        <template #cell-passkey="{ row }">{{ t(row.passkey) }}</template>
        <template #cell-totp="{ row }">{{ t(row.totp) }}</template>
        <template #cell-password="{ row }">{{ t(row.password) }}</template>
      </UiTable>
    </div>
  </UiDialog>
</template>

<style scoped>
.compare {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.compare__questions {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr));
  gap: 16px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.compare__question {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--raised);
}

.compare__ask,
.compare__title {
  font-size: 14px;
  line-height: 20px;
}

.compare__branches {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  font-size: 14px;
  line-height: 20px;
}

.compare__branch {
  display: flex;
  align-items: baseline;
  gap: 12px;
}

.compare__branch dt {
  flex: none;
  width: 36px;
  color: var(--muted);
}

.compare__branch dd {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  margin: 0;
}
</style>
