<script setup lang="ts">
// How Pitrus reaches the platform for its procedures (architecture, section 6): a sealed key, a disposable key, or
// by hand. The keys typed here are read from their inputs and never kept in Vue's state.
import { computed, onMounted, ref, useTemplateRef } from "vue";

import { api, type ErrorCode, type PlatformAccessMode, type Settings } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import type { MessageKey } from "../../i18n/messages.js";
import {
  type FieldApi,
  type RadioOption,
  UiButton,
  UiRadioGroup,
  UiSecretField,
  UiSection,
  UiStatus,
  UiTextField,
} from "../../kit/index.js";
import { checkPlatformKey, handOverSealedPlatformKey, sealPlatformKey } from "../../keys/flows.js";
import { confirmation } from "../../keys/unlock.js";
import { errorCode } from "../../passkeys.js";
import ErrorMessage from "../ErrorMessage.vue";

const props = defineProps<{ settings: Settings; keySealed: boolean }>();
const emit = defineEmits<{ changed: [] }>();
const { t, dateTime } = useTexts();
const mode = ref<PlatformAccessMode>(props.settings.platformAccess?.mode ?? "sealed");
const panelUrl = ref(props.settings.platformAccess?.panelUrl ?? "");
const busy = ref(false);
const error = ref<ErrorCode>();
const done = ref<"saved" | "sealed">();
const held = ref<string | null>(null);
const keyInput = useTemplateRef<FieldApi>("key");
const disposableInput = useTemplateRef<FieldApi>("disposable");
const MODES = ["sealed", "disposable", "manual"] as const;
const sealedMode = computed(() => props.settings.platformAccess?.mode === "sealed");
/** The saved mode takes a key: its section follows the access. */
const keyed = computed(() => props.settings.platformAccess !== null && props.settings.platformAccess.mode !== "manual");
const handOverLabel = computed(() =>
  props.settings.platformAccess?.mode === "sealed" ? "settings.unlockAndHandOver" : "settings.handOver",
);
const LABELS = {
  sealed: ["settings.modeSealed", "settings.modeSealedHint"],
  disposable: ["settings.modeDisposable", "settings.modeDisposableHint"],
  manual: ["settings.modeManual", "settings.modeManualHint"],
} as const;
/**
 * Whose key it is and what it must be, on each platform, in its own words (docs/adr/0027): added to the hint of the
 * modes that take a key. On Dokploy, the key of a member created for Pitrus with limited rights, and a key limited in
 * requests stops a procedure midway.
 */
const KEY_ON_PLATFORM: Record<string, readonly MessageKey[]> = {
  dokploy: ["platform.dokploy.dedicatedMember", "platform.dokploy.keyWithoutLimit"],
};
const modes = computed<RadioOption<PlatformAccessMode>[]>(() =>
  MODES.map((choice) => {
    const hint = t(LABELS[choice][1], { platform: props.settings.platform });
    const onPlatform = choice === "manual" ? [] : (KEY_ON_PLATFORM[props.settings.platform.toLowerCase()] ?? []);
    return {
      value: choice,
      label: t(LABELS[choice][0]),
      hint: [hint, ...onPlatform.map((key) => t(key))].join(" "),
    };
  }),
);

async function loadHeld(): Promise<void> {
  held.value = (await api.platformKeyStatus()).expiresAt;
}

onMounted(loadHeld);

async function run(action: () => Promise<void>): Promise<void> {
  busy.value = true;
  error.value = undefined;
  done.value = undefined;
  try {
    await action();
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

/** The text of a field, which is emptied at once. */
function take(input: FieldApi | null): string {
  const value = input?.read().trim() ?? "";
  input?.clear();
  return value;
}

function save(): Promise<void> {
  return run(async () => {
    await api.setPlatformAccess(
      {
        mode: mode.value,
        panelUrl: mode.value === "manual" || panelUrl.value.trim() === "" ? null : panelUrl.value.trim(),
      },
      await confirmation(),
    );
    done.value = "saved";
    await loadHeld();
    emit("changed");
  });
}

function seal(): Promise<void> {
  return run(async () => {
    await sealPlatformKey(keyInput.value?.read().trim() ?? "");
    // Emptied once sealed: a refusal leaves the key there, to try again.
    take(keyInput.value);
    done.value = "sealed";
    emit("changed");
  });
}

function handOver(): Promise<void> {
  return run(async () => {
    const current = props.settings.platformAccess?.mode;
    held.value = (
      current === "sealed"
        ? await handOverSealedPlatformKey()
        : await api.handOverPlatformKey(checkPlatformKey(take(disposableInput.value)))
    ).expiresAt;
  });
}

function release(): Promise<void> {
  return run(async () => {
    await api.releasePlatformKey();
    await loadHeld();
  });
}
</script>

<template>
  <!-- One anchor for the access and its key: the trials of apps/live find both under #access. -->
  <div id="access" class="access">
    <UiSection
      :title="t('settings.accessTitle', { platform: props.settings.platform })"
      :description="t('settings.accessIntro', { platform: props.settings.platform })"
    >
      <form class="form" @submit.prevent="save">
        <UiRadioGroup
          v-model="mode"
          :label="t('settings.accessTitle', { platform: props.settings.platform })"
          :options="modes"
          variant="cards"
          hide-label
        />
        <UiTextField
          v-if="mode !== 'manual'"
          v-model="panelUrl"
          :label="t('settings.panelLabel', { platform: props.settings.platform })"
          :hint="
            t('settings.panelHint', { platform: props.settings.platform, address: props.settings.internalPanelAddress })
          "
          type="url"
          inputmode="url"
          autocomplete="url"
          mono
        />
        <div class="actions">
          <UiButton type="submit" :loading="busy && !done">{{ t("settings.saveAccess") }}</UiButton>
          <span v-if="done === 'saved'" class="subtle small" role="status">{{ t("settings.saved") }}</span>
        </div>
      </form>
      <ErrorMessage v-if="!keyed" :code="error" />
    </UiSection>

    <UiSection
      v-if="keyed && props.settings.platformAccess"
      :title="sealedMode ? t('settings.keyTitle') : t('settings.disposableTitle')"
      :description="
        sealedMode
          ? t('settings.keySectionIntro', { platform: props.settings.platform })
          : t('settings.disposableIntro', { platform: props.settings.platform })
      "
    >
      <form v-if="sealedMode" class="form" @submit.prevent="seal">
        <UiStatus data-testid="platform-key-state" :tone="props.keySealed ? 'ok' : 'warn'">
          {{ props.keySealed ? t("settings.keySealedState") : t("settings.keyMissingState") }}
        </UiStatus>
        <UiSecretField ref="key" :label="t('settings.keyLabel')" :hint="t('settings.keyHint')" required mono />
        <div class="actions">
          <UiButton type="submit" :disabled="busy">{{ t("settings.sealKey") }}</UiButton>
          <span v-if="done === 'sealed'" class="subtle small" role="status">{{ t("settings.keySealedDone") }}</span>
        </div>
      </form>
      <form :class="['form', { part: sealedMode }]" @submit.prevent="handOver">
        <UiSecretField
          v-if="!sealedMode"
          ref="disposable"
          :label="t('settings.disposableLabel')"
          :hint="t('settings.disposableHint')"
          required
          mono
        />
        <div class="stack-sm">
          <h3 class="part__title">{{ t("settings.handOverTitle") }}</h3>
          <p class="small muted">{{ t("settings.handOverHint") }}</p>
        </div>
        <div class="held">
          <UiStatus :tone="held ? 'ok' : 'none'" data-testid="platform-key-held" role="status">
            {{ held ? t("settings.held", { time: dateTime(held) }) : t("settings.notHeld") }}
          </UiStatus>
          <!-- Handed over again while one is held: a disposable key serves one procedure, the next needs a new one. -->
          <span class="actions">
            <UiButton v-if="held" variant="ghost" size="sm" :disabled="busy" @click="release">
              {{ t("settings.release") }}
            </UiButton>
            <UiButton type="submit" size="sm" :disabled="busy">{{ t(handOverLabel) }}</UiButton>
          </span>
        </div>
      </form>
      <ErrorMessage :code="error" />
    </UiSection>
  </div>
</template>

<style scoped>
.part {
  padding-top: 20px;
  border-top: 1px solid var(--line);
}

.part__title {
  font-size: 14px;
}

.held {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
</style>
