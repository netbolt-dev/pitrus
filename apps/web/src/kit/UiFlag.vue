<script setup lang="ts">
// The flag of a language. Rule: always next to the name of its language, written in that language, or inside a
// button whose label names the language; never alone to mean a country. Drawn here, so that no image is fetched.
// Patterns: Stripe, Vercel (language menus).
defineProps<{ lang: string }>();
</script>

<template>
  <span class="ui-flag" aria-hidden="true">
    <svg v-if="lang === 'en'" viewBox="0 0 60 30" preserveAspectRatio="none">
      <rect width="60" height="30" fill="#012169" />
      <path d="M0 0L60 30M60 0L0 30" stroke="#fff" stroke-width="6" />
      <path d="M0 0L60 30M60 0L0 30" stroke="#C8102E" stroke-width="2" />
      <path d="M30 0V30M0 15H60" stroke="#fff" stroke-width="10" />
      <path d="M30 0V30M0 15H60" stroke="#C8102E" stroke-width="6" />
    </svg>
    <svg v-else-if="lang === 'fr'" viewBox="0 0 3 2" preserveAspectRatio="none">
      <rect width="1" height="2" fill="#0055A4" />
      <rect x="1" width="1" height="2" fill="#fff" />
      <rect x="2" width="1" height="2" fill="#EF4135" />
    </svg>
    <svg v-else-if="lang === 'es'" viewBox="0 0 4 4" preserveAspectRatio="none">
      <rect width="4" height="4" fill="#AA151B" />
      <rect y="1" width="4" height="2" fill="#F1BF00" />
    </svg>
  </span>
</template>

<style>
.ui-flag {
  display: inline-flex;
  flex: none;
  width: 20px;
  height: 14px;
  border-radius: 2px;
  overflow: hidden;
  box-shadow: 0 0 0 1px var(--line);
}

.ui-flag svg {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
