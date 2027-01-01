<script setup lang="ts">
// The protection of the history (architecture, section 6; docs/adr/0035): what the last check of the storage's key
// found, what stops or stopped the deletions, what the bucket's rules break, and the documents to set at the provider:
// the lifecycle rules, and the access policy of the interface's key. Pitrus sets none of them itself.
import { computed, onMounted, ref } from "vue";

import { api, type ErrorCode, type Retention } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import type { MessageKey } from "../../i18n/messages.js";
import {
  UiButton,
  UiCodeBlock,
  UiDisclosure,
  UiProperties,
  UiProperty,
  UiSection,
  UiSkeleton,
  UiStatus,
} from "../../kit/index.js";
import { errorCode } from "../../passkeys.js";
import ErrorMessage from "../ErrorMessage.vue";
import { folderNames, problemText } from "../retention.js";

const { t, dateTime } = useTexts();
const retention = ref<Retention>();
const error = ref<ErrorCode>();
const checking = ref(false);

const VERSIONING: Readonly<Record<string, MessageKey>> = {
  enabled: "retention.versioningEnabled",
  suspended: "retention.versioningSuspended",
  off: "retention.versioningOff",
};

const check = computed(() => retention.value?.inspection ?? null);
const versioningKey = computed<MessageKey>(() => {
  const versioning = check.value?.versioning;
  return versioning === null || versioning === undefined
    ? "retention.unknown"
    : (VERSIONING[versioning] ?? "retention.unknown");
});
const problems = computed(() => {
  const read = retention.value;
  if (read === undefined) return [];
  const nameOf = folderNames(read);
  return (read.problems ?? []).map((problem) => problemText(problem, t, nameOf));
});
/** With Pitrus deleting, a bucket that keeps versions needs a rule too: what Pitrus deletes stays there otherwise. */
const rulesHint = computed<MessageKey | undefined>(() => {
  if (retention.value?.mode === "lifecycle_rules") return "retention.rulesHint";
  return retention.value?.mode === "pitrus_deletes" && check.value?.versioning !== "off"
    ? "retention.versionRulesHint"
    : undefined;
});

async function load(): Promise<void> {
  try {
    retention.value = await api.retention();
    error.value = undefined;
  } catch (failure) {
    error.value = errorCode(failure);
  }
}

async function checkNow(): Promise<void> {
  checking.value = true;
  error.value = undefined;
  try {
    retention.value = await api.checkKey();
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    checking.value = false;
  }
}

onMounted(load);
defineExpose({ load });
</script>

<template>
  <UiSection id="retention" :title="t('retention.title')" :description="t('retention.intro')">
    <UiSkeleton v-if="!retention && !error" :lines="4" />
    <div v-else class="stack" data-testid="retention">
      <template v-if="retention">
        <UiProperties v-if="check && !check.failed">
          <template v-if="check && !check.failed">
            <UiProperty :label="t('retention.deletes')">
              <UiStatus v-if="check.deletes === null" tone="none">{{ t("retention.unknown") }}</UiStatus>
              <UiStatus v-else-if="check.deletes" :tone="retention.mode === 'pitrus_deletes' ? 'ok' : 'warn'">
                {{ t("retention.deletesYes") }}
              </UiStatus>
              <UiStatus v-else :tone="retention.mode === 'pitrus_deletes' ? 'err' : 'ok'">
                {{ t("retention.deletesNo") }}
              </UiStatus>
            </UiProperty>
            <UiProperty v-if="check.deletes" :label="t('retention.erases')">
              <UiStatus v-if="check.erases === null" tone="warn">{{ t("retention.unknown") }}</UiStatus>
              <UiStatus v-else-if="check.erases" tone="err">{{ t("retention.erasesYes") }}</UiStatus>
              <UiStatus v-else tone="ok">{{ t("retention.erasesNo") }}</UiStatus>
            </UiProperty>
            <UiProperty :label="t('retention.versioning')">{{ t(versioningKey) }}</UiProperty>
            <UiProperty :label="t('retention.objectLock')">
              {{
                check.objectLockDays === null
                  ? t("retention.objectLockNone")
                  : t("retention.objectLockDays", { days: check.objectLockDays })
              }}
            </UiProperty>
            <UiProperty :label="t('retention.lifecycle')">
              {{
                check.lifecycleRead
                  ? t("retention.lifecycleRead", { count: check.lifecycleRules })
                  : t("retention.lifecycleUnread")
              }}
            </UiProperty>
          </template>
        </UiProperties>
        <div class="checked">
          <span class="small muted">
            <template v-if="check">{{ t("retention.checkedAtTime", { time: dateTime(check.checkedAt) }) }}</template>
            <template v-else>{{ t("retention.never") }}</template>
          </span>
          <UiButton variant="ghost" size="sm" :loading="checking" data-testid="check-key" @click="checkNow">
            {{ t("retention.checkNow") }}
          </UiButton>
        </div>
        <UiStatus v-if="check?.failed" tone="err">{{ t("retention.checkFailed") }}</UiStatus>
        <p v-if="retention.deletingFrom" class="subtle small">
          {{ t("retention.deletingFrom", { date: dateTime(retention.deletingFrom) }) }}
        </p>
        <p v-if="retention.lastRunAt" class="subtle small">
          {{ t("retention.lastRun", { date: dateTime(retention.lastRunAt) }) }}
        </p>
        <UiStatus v-if="retention.failure === 'refused'" tone="err">{{ t("retention.failureRefused") }}</UiStatus>
        <UiStatus v-else-if="retention.failure === 'storage'" tone="err">{{ t("retention.failureStorage") }}</UiStatus>
        <UiStatus v-for="block in retention.blocked" :key="`${block.agent}/${block.database}`" tone="warn">
          {{ t("retention.blocked", { database: block.database }) }}
        </UiStatus>
        <div v-if="problems.length > 0" class="stack-sm" data-testid="rule-problems">
          <strong>{{ t("retention.problemsTitle") }}</strong>
          <UiStatus v-for="(problem, index) in problems" :key="index" tone="warn">
            {{ t(problem.key, problem.values) }}
          </UiStatus>
        </div>
        <template v-if="retention.guide">
          <!-- Both documents fold away: they are long, and set once, or when what is wrong above asks for it. -->
          <UiDisclosure v-if="rulesHint" :label="t('retention.rulesTitle')" data-testid="rules-to-set">
            <div class="stack-sm">
              <p class="subtle small">{{ t(rulesHint) }}</p>
              <UiCodeBlock :label="t('retention.rulesTitle')" :code="retention.guide.lifecycleConfiguration" />
            </div>
          </UiDisclosure>
          <UiDisclosure :label="t('retention.policyTitle')">
            <div class="stack-sm">
              <p class="subtle small">{{ t("retention.policyHint") }}</p>
              <UiCodeBlock :label="t('retention.policyTitle')" :code="retention.guide.interfacePolicy" />
            </div>
          </UiDisclosure>
        </template>
      </template>
      <ErrorMessage :code="error" />
    </div>
  </UiSection>
</template>

<style scoped>
.checked {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
</style>
