<script setup lang="ts">
// A screenshot of the interface, taken by `pnpm screenshots` on a scene of its own: in the theme of the visitor, and in
// the language of the page when the interface speaks it, in English otherwise. Taken at twice its size, for sharp
// screens; its size in CSS pixels comes from screens.json, which the same command writes. The picture links to its own
// file, which opens at its full size, to read it or zoom into it on a phone: a mark in its corner says so, and the
// link's name.
import { computed } from "vue";

import SIZES from "../../screens.json";
import { SCREEN_LANGUAGES, type ScreenName } from "../../site.ts";
import { useLanguage, useTexts } from "../texts.ts";
import SiteIcon from "./SiteIcon.vue";

const props = defineProps<{ name: ScreenName }>();

const language = useLanguage();
const t = useTexts();
const screenLanguage = computed(() => SCREEN_LANGUAGES.find((code) => code === language.value) ?? "en");
const size = computed(() => SIZES[props.name]);
const source = (theme: string): string => `/screens/${props.name}-${screenLanguage.value}-${theme}.webp`;
</script>

<template>
  <figure class="screen">
    <a class="screen-light" :href="source('light')">
      <img
        :src="source('light')"
        :alt="t.screens[name]"
        :lang="screenLanguage"
        :width="size.width"
        :height="size.height"
        loading="lazy"
      />
      <span class="expand" aria-hidden="true"><SiteIcon name="expand" :size="16" /></span>
      <span class="visually-hidden">{{ t.screenFullSize }}</span>
    </a>
    <a class="screen-dark" :href="source('dark')">
      <img
        :src="source('dark')"
        :alt="t.screens[name]"
        :lang="screenLanguage"
        :width="size.width"
        :height="size.height"
        loading="lazy"
      />
      <span class="expand" aria-hidden="true"><SiteIcon name="expand" :size="16" /></span>
      <span class="visually-hidden">{{ t.screenFullSize }}</span>
    </a>
  </figure>
</template>
