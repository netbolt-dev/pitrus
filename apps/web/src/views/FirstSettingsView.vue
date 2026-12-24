<script setup lang="ts">
// The first settings (docs/adr/0054), last step of the first visit: the platform and its key, the storage, the alert
// channel if there is one, and how often Pitrus asks for the keys, saved all at once with one passkey. It can wait:
// the overview offers it again as long as nothing of it is saved; after that, each setting has its section.
import { computed, onMounted, ref, useTemplateRef } from "vue";
import { useRouter } from "vue-router";

import {
  type AlertFormat,
  api,
  type ErrorCode,
  type KeyOpening,
  type PlatformAccessMode,
  type Settings,
} from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import FirstVisitJourney from "../components/FirstVisitJourney.vue";
import AlertFields from "../components/settings/AlertFields.vue";
import KeyOpeningFields from "../components/settings/KeyOpeningFields.vue";
import { storageLabels } from "../components/settings/labels.js";
import { type StoragePlace, storagePlace } from "../components/settings/places.js";
import PlatformAccessFields from "../components/settings/PlatformAccessFields.vue";
import StorageFields from "../components/settings/StorageFields.vue";
import { endVisit, visitAccountKey } from "../first-visit.js";
import { useTexts } from "../i18n/index.js";
import { type FieldApi, UiButton, UiSecretField, UiSpinner } from "../kit/index.js";
import { saveFirstSettings } from "../keys/flows.js";
import { errorCode } from "../passkeys.js";
import { refresh } from "../session.js";

const { t } = useTexts();
const router = useRouter();
const settings = ref<Settings>();
const mode = ref<PlatformAccessMode>("sealed");
const panelUrl = ref("");
const place = ref<StoragePlace>(storagePlace(null));
const format = ref<AlertFormat>("discord");
const keyOpening = ref<KeyOpening>({ level: "simple", duration: "until_sign_out" });
const key = useTemplateRef<FieldApi>("key");
const secret = useTemplateRef<FieldApi>("secret");
const url = useTemplateRef<FieldApi>("url");
const busy = ref(false);
const error = ref<ErrorCode>();
/** The parts of the page and their fields, by their names in the request: a refusal names one. */
const fields = computed(() => ({
  ...storageLabels(t),
  platformAccess: t("settings.panelLabel", { platform: settings.value?.platform ?? "" }),
  panelUrl: t("settings.panelLabel", { platform: settings.value?.platform ?? "" }),
  storage: t("settings.storageTitle"),
  alertChannel: t("settings.url"),
}));

/** What the access chosen instead of a sealed key means. */
const modeHint = computed(() =>
  mode.value === "manual"
    ? t("settings.modeManualHint", { platform: settings.value?.platform ?? "" })
    : t("settings.modeDisposableHint"),
);

onMounted(async () => {
  try {
    const read = await api.settings();
    if (read.platformAccess !== null || read.storage !== null) {
      await router.replace({ name: "overview" });
      return;
    }
    // Installed from the platform's catalog, Pitrus runs next to it: the address inside its network is the usual one.
    panelUrl.value = read.internalPanelAddress;
    settings.value = read;
  } catch (failure) {
    error.value = errorCode(failure);
  }
});

async function save(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    const address = url.value?.read() ?? "";
    await saveFirstSettings(
      {
        platformAccess: {
          mode: mode.value,
          panelUrl: mode.value === "manual" ? null : panelUrl.value.trim(),
          ...(mode.value === "sealed" ? { key: key.value?.read().trim() ?? "" } : {}),
        },
        // Who deletes old backups has its section in the settings: the advised choice until then.
        storage: {
          ...place.value,
          retention: "lifecycle_rules",
          keepDays: 30,
          secretAccessKey: secret.value?.read() ?? "",
        },
        alertChannel: address === "" ? null : { format: format.value, url: address },
        keyOpening: keyOpening.value,
      },
      visitAccountKey(),
    );
    for (const field of [key, secret, url]) field.value?.clear();
    await leave();
  } catch (failure) {
    error.value = errorCode(failure);
    if (error.value === "settings_done") await leave();
  } finally {
    busy.value = false;
  }
}

async function leave(): Promise<void> {
  endVisit();
  await refresh();
  await router.push({ name: "overview" });
}
</script>

<template>
  <section class="stack" aria-labelledby="first-settings-title">
    <FirstVisitJourney :current="2" />
    <div class="stack-sm">
      <h1 id="first-settings-title">{{ t("firstSettings.title") }}</h1>
      <p class="lead">{{ t("firstSettings.intro") }}</p>
    </div>
    <template v-if="!settings">
      <ErrorMessage v-if="error" :code="error" />
      <UiSpinner v-else :label="t('app.loading')" />
    </template>
    <form v-else class="form parts" @submit.prevent="save">
      <section class="part" aria-labelledby="first-access">
        <h2 id="first-access" class="part__title">
          {{ t("settings.accessTitle", { platform: settings.platform }) }}
        </h2>
        <PlatformAccessFields v-model:mode="mode" v-model:panel-url="panelUrl" :settings="settings" folded>
          <UiSecretField
            v-if="mode === 'sealed'"
            ref="key"
            :label="t('settings.keyTitle')"
            :hint="t('firstSettings.keyHint')"
            required
            mono
          />
          <p v-else class="small muted">
            {{ modeHint }}
          </p>
        </PlatformAccessFields>
      </section>
      <section class="part" aria-labelledby="first-storage">
        <h2 id="first-storage" class="part__title">{{ t("settings.storageTitle") }}</h2>
        <p class="small muted">{{ t("settings.storageIntro") }}</p>
        <StorageFields ref="secret" v-model="place" folded />
      </section>
      <section class="part" aria-labelledby="first-alerts">
        <h2 id="first-alerts" class="part__title">{{ t("firstSettings.alertTitle") }}</h2>
        <p class="small muted">{{ t("settings.alertIntro") }}</p>
        <AlertFields ref="url" v-model="format" optional />
      </section>
      <section class="part" aria-labelledby="first-opening">
        <h2 id="first-opening" class="part__title">{{ t("keyOpening.title") }}</h2>
        <KeyOpeningFields v-model="keyOpening" />
        <p class="small muted">{{ t("firstSettings.changeLater") }}</p>
      </section>
      <ErrorMessage :code="error" :fields="fields" />
      <div class="stack-sm">
        <UiButton type="submit" variant="primary" :loading="busy" class="wide">
          {{ t("firstSettings.submit") }}
        </UiButton>
        <p class="subtle small centered">{{ t("firstSettings.passkeyHint") }}</p>
        <UiButton variant="ghost" :disabled="busy" class="wide" @click="leave">
          {{ t("firstSettings.later") }}
        </UiButton>
      </div>
    </form>
  </section>
</template>

<style scoped>
.parts {
  gap: 32px;
}

.part {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding-top: 24px;
  border-top: 1px solid var(--line);
}

.part__title {
  font-size: 15px;
  font-weight: 600;
}

.wide {
  width: 100%;
  justify-content: center;
}

.centered {
  text-align: center;
}
</style>
