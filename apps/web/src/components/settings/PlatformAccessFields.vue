<script setup lang="ts">
// How Pitrus reaches the platform: the mode, then the address of its panel. In the settings, and in the last page of
// the first visit, where the advised mode is chosen and the others wait under a disclosure (`folded`).
import { computed } from "vue";

import type { PlatformAccessMode, Settings } from "../../api.js";
import { useTexts } from "../../i18n/index.js";
import type { MessageKey } from "../../i18n/messages.js";
import { type RadioOption, UiDisclosure, UiRadioGroup, UiTextField } from "../../kit/index.js";

const props = withDefaults(defineProps<{ settings: Settings; folded?: boolean }>(), { folded: false });
const mode = defineModel<PlatformAccessMode>("mode", { required: true });
const panelUrl = defineModel<string>("panelUrl", { required: true });
const { t } = useTexts();
const MODES = ["sealed", "disposable", "manual"] as const;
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
const onPlatform = computed(() => KEY_ON_PLATFORM[props.settings.platform.toLowerCase()] ?? []);
const modes = computed<RadioOption<PlatformAccessMode>[]>(() =>
  MODES.map((choice) => {
    const hint = t(LABELS[choice][1], { platform: props.settings.platform });
    return {
      value: choice,
      label: t(LABELS[choice][0]),
      hint: [hint, ...(choice === "manual" ? [] : onPlatform.value).map((key) => t(key))].join(" "),
    };
  }),
);
/** The advice on the key, in sight while the modes that carry it are folded away. */
const advice = computed(() => onPlatform.value.map((key) => t(key)).join(" "));
</script>

<template>
  <template v-if="props.folded">
    <p v-if="mode !== 'manual' && advice !== ''" class="small muted">{{ advice }}</p>
  </template>
  <UiRadioGroup
    v-else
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
    :hint="t('settings.panelHint', { platform: props.settings.platform, address: props.settings.internalPanelAddress })"
    type="url"
    inputmode="url"
    autocomplete="url"
    mono
  />
  <slot />
  <UiDisclosure v-if="props.folded" :label="t('firstSettings.otherAccess')">
    <UiRadioGroup
      v-model="mode"
      :label="t('settings.accessTitle', { platform: props.settings.platform })"
      :options="modes"
      variant="cards"
      hide-label
    />
  </UiDisclosure>
</template>
