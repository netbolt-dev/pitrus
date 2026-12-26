<script setup lang="ts">
// The examples of the actions and inputs of the kit.
import { computed, ref } from "vue";

import {
  type RadioOption,
  UiActionBar,
  UiButton,
  UiCheckbox,
  UiCodeBlock,
  UiCopyValue,
  UiCriteria,
  UiFileDrop,
  UiIconButton,
  UiNumberField,
  UiRadioGroup,
  UiSecretField,
  UiSegmented,
  UiSwitch,
  UiTextField,
} from "../kit/index.js";
import { useTexts } from "../i18n/index.js";
import type { PageId } from "./pages.js";
import { useGalleryTexts } from "./texts.js";

defineProps<{ page: PageId }>();
const { t } = useGalleryTexts();
const texts = useTexts();
// The minute of the bar, read back in UTC as a screen does.
const barUtc = computed(() => texts.t("kit.utc", { time: "16:22" }));

const CODES = ["ZW99-QF1E-6FCH-F6AE", "CD6C-5RVJ-HQPH-6PZP", "GVM9-JMBB-7H2N-VX12"].join("\n");
const endpoint = ref("https://s3.example.net");
const wrong = ref("s3.example.net");
const agreed = ref(false);
const notify = ref(true);
const target = ref<"next" | "replace">("next");
const region = ref("eu-west");
const view = ref("list");
const days = ref<number | undefined>(30);
const size = ref<number | undefined>(640);
// A configuration made up for the gallery: lines to paste elsewhere as they are.
const CONFIGURATION = [
  "name: orders-prod",
  "schedule: every day at 03:00",
  "retention: 30 days",
  "storage: s3://backups.example.net/pitrus/orders-prod/with-a-path-long-enough-to-scroll-past-the-edge-of-the-block",
].join("\n");

// A public key in the format of the master key, made up for the gallery.
const DATABASE = "orders-prod";
const PUBLIC_KEY = "age1lggyhqrw2nlhcxprm67z43rta597azn8gknawjehu9d9dl0jq3yqqvfafg";

const targets = computed<RadioOption<"next" | "replace">[]>(() => [
  {
    value: "next",
    label: t("demo.nextTo"),
    hint: t("demo.nextToHint"),
    note: t("demo.recommended"),
    aside: { text: t("demo.asideSafe") },
  },
  {
    value: "replace",
    label: t("demo.inPlace"),
    hint: t("demo.inPlaceHint"),
    aside: { text: t("demo.asideRisky"), tone: "err" },
  },
]);
const regions: RadioOption<string>[] = [
  { value: "eu-west", label: "eu-west" },
  { value: "eu-central", label: "eu-central" },
  { value: "us-east", label: "us-east" },
];
const views = computed(() => [
  { value: "list", label: t("demo.viewList") },
  { value: "timeline", label: t("demo.viewTimeline") },
]);
</script>

<template>
  <div class="demo">
    <template v-if="page === 'button'">
      <div class="demo-row">
        <UiButton variant="primary" icon="restore">{{ t("demo.restore") }}</UiButton>
        <UiButton>{{ t("demo.save") }}</UiButton>
        <UiButton variant="ghost" :to="{ name: 'gallery', params: { page: 'button' } }">{{ t("demo.docs") }}</UiButton>
        <UiButton variant="danger">{{ t("demo.discard") }}</UiButton>
      </div>
      <div class="demo-row">
        <UiButton variant="primary" loading>{{ t("demo.saving") }}</UiButton>
        <UiButton size="sm">{{ t("demo.test") }}</UiButton>
        <UiButton variant="primary" size="sm" icon="restore">{{ t("demo.restore") }}</UiButton>
        <UiButton variant="accent" size="sm" icon="refresh">{{ t("demo.test") }}</UiButton>
      </div>
      <div class="demo-row">
        <UiButton variant="primary" disabled>{{ t("demo.restore") }}</UiButton>
        <span class="subtle small">{{ t("demo.disabledReason") }}</span>
      </div>
    </template>

    <div v-else-if="page === 'iconButton'" class="demo-row">
      <UiIconButton :label="t('demo.copy')" icon="copy" />
      <UiIconButton :label="t('demo.close')" icon="x" />
      <UiIconButton :label="t('demo.more')" icon="more" bordered />
      <UiIconButton :label="t('demo.copy')" icon="copy" size="sm" />
    </div>

    <template v-else-if="page === 'textField'">
      <UiTextField v-model="endpoint" :label="t('demo.endpoint')" :hint="t('demo.endpointHint')" type="url" mono />
      <UiTextField v-model="wrong" :label="t('demo.endpoint')" :error="t('demo.endpointError')" type="url" mono />
      <UiTextField :label="t('demo.note')" multiline :rows="3" />
    </template>

    <template v-else-if="page === 'secretField'">
      <UiSecretField :label="t('demo.accessKey')" :hint="t('demo.accessKeyHint')" kept mono />
      <UiSecretField :label="t('demo.accessKey')" mono />
    </template>

    <div v-else-if="page === 'criteria'" class="stack-sm">
      <UiSecretField :label="t('demo.passphrase')" />
      <UiCriteria
        :items="[
          { label: t('demo.criterionLength'), met: true },
          { label: t('demo.criterionSame'), met: false },
        ]"
      />
    </div>

    <template v-else-if="page === 'numberField'">
      <UiNumberField
        v-model="days"
        :label="t('demo.retentionDays')"
        :unit="t('demo.days')"
        :hint="t('demo.retentionHint')"
        :min="1"
        :max="3650"
      />
      <p class="mono subtle small" data-testid="days-value">{{ days }}</p>
      <UiNumberField
        v-model="size"
        :label="t('demo.volumeSize')"
        :unit="t('demo.gib')"
        :error="t('demo.sizeError')"
        :min="1"
      />
    </template>

    <UiCodeBlock v-else-if="page === 'codeBlock'" :code="CONFIGURATION" :label="t('demo.configuration')" />

    <template v-else-if="page === 'copyValue'">
      <UiCopyValue :label="t('demo.publicKey')" :value="PUBLIC_KEY" />
      <p>
        {{ DATABASE }}
        <UiCopyValue :label="t('demo.database')" :value="DATABASE" variant="inline" />
      </p>
      <UiCopyValue :label="t('demo.copyCodes')" :value="CODES" variant="button" />
    </template>

    <UiFileDrop v-else-if="page === 'fileDrop'" :label="t('demo.file')" :hint="t('demo.fileHint')" accept=".txt" />

    <template v-else-if="page === 'checkbox'">
      <UiCheckbox v-model="agreed" :label="t('demo.terms')" :hint="t('demo.termsHint')" />
      <UiCheckbox :label="t('demo.terms')" disabled />
    </template>

    <UiSwitch
      v-else-if="page === 'switch'"
      v-model="notify"
      :label="t('demo.notify')"
      :hint="notify ? t('demo.notifyOn') : t('demo.notifyOff')"
    />

    <template v-else-if="page === 'radioGroup'">
      <UiRadioGroup v-model="target" :label="t('demo.target')" :options="targets" variant="cards" />
      <UiRadioGroup v-model="region" :label="t('demo.region')" :options="regions" orientation="horizontal" />
    </template>

    <div v-else-if="page === 'segmented'" class="demo-row">
      <UiSegmented v-model="view" :label="t('demo.view')" :options="views" />
    </div>
    <div v-else-if="page === 'actionBar'" class="demo-phone">
      <UiActionBar>
        <template #summary>
          <strong>{{ t("demo.barSummary") }}</strong>
          <span class="mono subtle small">{{ barUtc }}</span>
        </template>
        <UiButton variant="primary" icon="restore">{{ t("demo.restore") }}</UiButton>
      </UiActionBar>
    </div>
  </div>
</template>
